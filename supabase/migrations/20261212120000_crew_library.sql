-- Clowder Crew library: a shelf of agents a paid crew shares.
--
--   crew_library   one row per agent on a crew's shelf; version = the current
--                  (finished) version, 0 = never finished; pending_* = an
--                  upload in progress
--   crew-library   private storage bucket: <crew_id>/<entry_id>/v<version>.json.gz
--
-- Access model
--   * Everything requires a signed-in user in a crew on the Crew plan (seats >= 2).
--   * Crewmates read the shelf with a plain select (RLS). A version-0 entry is
--     seen only by its publisher, so a failed first upload never shows a card
--     that can't be added.
--   * No insert/update/delete grants: every change goes through the security
--     definer RPCs below, which take identity only from auth.uid().
--   * Publishing is begin (a new pending version number) -> upload -> finish
--     (the package must be in storage). Version numbers only go up, so a retry
--     always gets a fresh path and nothing is ever overwritten.
--   * At most 100 finished entries per crew, checked when a new entry begins
--     and again when it is first finished. At most 5 unfinished (version 0)
--     entries per publisher.
--   * When a crewmate leaves, their entries stay; the captain can remove them.
--     Deleting the crew removes the rows (cascade).

-- ------------------------------------------------------------------ table

create table public.crew_library (
  id uuid primary key default gen_random_uuid(),
  crew_id uuid not null references public.crews (id) on delete cascade,
  publisher_id uuid not null references auth.users (id) on delete cascade,
  publisher_email text not null,
  publisher_name text,
  agent_name text not null check (char_length(agent_name) between 1 and 80),
  summary jsonb not null default '{}'::jsonb
    check (jsonb_typeof(summary) = 'object' and pg_column_size(summary) < 8192),
  size_bytes bigint not null default 0 check (size_bytes between 0 and 52428800),
  version int not null default 0 check (version >= 0),
  pending_version int check (pending_version is null or pending_version > version),
  pending_agent_name text check (pending_agent_name is null or char_length(pending_agent_name) between 1 and 80),
  pending_summary jsonb
    check (pending_summary is null or (jsonb_typeof(pending_summary) = 'object' and pg_column_size(pending_summary) < 8192)),
  pending_size_bytes bigint check (pending_size_bytes is null or pending_size_bytes between 0 and 52428800),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index crew_library_crew_updated_idx on public.crew_library (crew_id, updated_at desc);

alter table public.crew_library enable row level security;
revoke all on table public.crew_library from public, anon, authenticated;
grant select on table public.crew_library to authenticated;

-- ------------------------------------------------------------------ helpers

-- The caller's crew while it's on the Crew plan, or null. Wraps my_crew_id()
-- and is_paid_crew() (which stay private) for use in policies.
create or replace function private.my_paid_crew_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c from private.my_crew_id() c where private.is_paid_crew(c)
$$;
revoke all on function private.my_paid_crew_id() from public, anon;
grant execute on function private.my_paid_crew_id() to authenticated;

create policy "crew library: crewmates read"
  on public.crew_library for select
  to authenticated
  using (
    crew_id = (select private.my_paid_crew_id())
    and (version > 0 or publisher_id = (select auth.uid()))
  );

-- ------------------------------------------------------------------ RPCs

-- Start publishing: a new entry (entry null) or a new version of the caller's
-- own entry. Returns {"id", "version"}; the app uploads to
-- <crew>/<id>/v<version>.json.gz and then calls library_finish_publish.
create or replace function public.library_begin_publish(entry uuid, agent_name text, summary jsonb, size_bytes bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid := (select private.my_paid_crew_id());
  clean_name text := btrim(coalesce(library_begin_publish.agent_name, ''));
  clean_summary jsonb := coalesce(library_begin_publish.summary, '{}'::jsonb);
  rec public.crew_library%rowtype;
  next_version int;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if crew is null then
    raise exception 'The crew library is only for crews on the Crew plan.' using errcode = '42501';
  end if;
  if char_length(clean_name) not between 1 and 80 then
    raise exception 'Give the agent a name of 1 to 80 characters.' using errcode = '22023';
  end if;
  if jsonb_typeof(clean_summary) <> 'object' or pg_column_size(clean_summary) >= 8192 then
    raise exception 'The agent''s summary is too big.' using errcode = '22023';
  end if;
  if library_begin_publish.size_bytes is null or library_begin_publish.size_bytes not between 0 and 52428800 then
    raise exception 'This agent is too big for the crew library (50 MB at most).' using errcode = '22023';
  end if;

  if library_begin_publish.entry is null then
    -- Same per-crew lock as finishing, so the counts below are right.
    perform pg_advisory_xact_lock(hashtext('library:' || crew));
    -- Refuse early when full (finishing checks again).
    if (select count(*) from public.crew_library l where l.crew_id = crew and l.version > 0) >= 100 then
      raise exception 'The crew library is full (100 agents).' using errcode = '54000';
    end if;
    -- Failed first uploads can't pile up.
    if (select count(*) from public.crew_library l
        where l.crew_id = crew and l.publisher_id = me and l.version = 0) >= 5 then
      raise exception 'Finish or remove your unfinished library uploads first.' using errcode = '54000';
    end if;
    insert into public.crew_library (
      crew_id, publisher_id, publisher_email, publisher_name,
      agent_name, summary, size_bytes, version,
      pending_version, pending_agent_name, pending_summary, pending_size_bytes)
    select crew, me, lower(u.email), coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
      clean_name, clean_summary, library_begin_publish.size_bytes, 0,
      1, clean_name, clean_summary, library_begin_publish.size_bytes
    from auth.users u where u.id = me
    returning * into rec;
    if rec.id is null then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    return jsonb_build_object('id', rec.id, 'version', 1);
  end if;

  select l.* into rec from public.crew_library l
    where l.id = library_begin_publish.entry and l.crew_id = crew
    for update;
  if not found then
    raise exception 'This agent isn''t in the crew library any more.' using errcode = 'P0002';
  end if;
  if rec.publisher_id <> me then
    raise exception 'Only the crewmate who published this agent can update it.' using errcode = '42501';
  end if;

  next_version := greatest(rec.version, coalesce(rec.pending_version, 0)) + 1;
  update public.crew_library l set
    pending_version = next_version,
    pending_agent_name = clean_name,
    pending_summary = clean_summary,
    pending_size_bytes = library_begin_publish.size_bytes,
    -- a never-finished entry shows (to its publisher) what is being published
    agent_name = case when l.version = 0 then clean_name else l.agent_name end,
    summary = case when l.version = 0 then clean_summary else l.summary end,
    size_bytes = case when l.version = 0 then library_begin_publish.size_bytes else l.size_bytes end
  where l.id = rec.id;
  return jsonb_build_object('id', rec.id, 'version', next_version);
end;
$$;

-- Make the uploaded pending version current.
create or replace function public.library_finish_publish(entry uuid, version int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid := (select private.my_paid_crew_id());
  rec public.crew_library%rowtype;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if crew is null then
    raise exception 'The crew library is only for crews on the Crew plan.' using errcode = '42501';
  end if;
  -- One finish at a time per crew, so the 100-entry count is right.
  perform pg_advisory_xact_lock(hashtext('library:' || crew));
  select l.* into rec from public.crew_library l
    where l.id = library_finish_publish.entry and l.crew_id = crew
    for update;
  if not found then
    raise exception 'This agent isn''t in the crew library any more.' using errcode = 'P0002';
  end if;
  if rec.publisher_id <> me then
    raise exception 'Only the crewmate who published this agent can update it.' using errcode = '42501';
  end if;
  if rec.pending_version is null or rec.pending_version <> library_finish_publish.version then
    raise exception 'This version isn''t the one being published. Publish again.' using errcode = '55000';
  end if;
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'crew-library'
      and o.name = rec.crew_id::text || '/' || rec.id::text || '/v' || rec.pending_version || '.json.gz'
  ) then
    raise exception 'The upload hasn''t finished. Publish again.' using errcode = '55000';
  end if;
  if rec.version = 0
     and (select count(*) from public.crew_library l where l.crew_id = crew and l.version > 0) >= 100 then
    raise exception 'The crew library is full (100 agents).' using errcode = '54000';
  end if;

  update public.crew_library l set
    version = rec.pending_version,
    agent_name = rec.pending_agent_name,
    summary = rec.pending_summary,
    size_bytes = rec.pending_size_bytes,
    updated_at = now(),
    pending_version = null,
    pending_agent_name = null,
    pending_summary = null,
    pending_size_bytes = null
  where l.id = rec.id;
end;
$$;

-- Take an agent off the shelf: its publisher or the captain. The app then
-- deletes its files (any crewmate may, once the row is gone).
create or replace function public.library_remove(entry uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid := (select private.my_paid_crew_id());
  rec public.crew_library%rowtype;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if crew is null then
    raise exception 'The crew library is only for crews on the Crew plan.' using errcode = '42501';
  end if;
  select l.* into rec from public.crew_library l
    where l.id = library_remove.entry and l.crew_id = crew
    for update;
  if not found then
    raise exception 'This agent isn''t in the crew library any more.' using errcode = 'P0002';
  end if;
  if rec.publisher_id <> me
     and not exists (select 1 from public.crews c where c.id = crew and c.owner_id = me) then
    raise exception 'Only the crewmate who published this agent or the captain can remove it.' using errcode = '42501';
  end if;
  delete from public.crew_library l where l.id = rec.id;
end;
$$;

revoke all on function public.library_begin_publish(uuid, text, jsonb, bigint) from public, anon;
revoke all on function public.library_finish_publish(uuid, int) from public, anon;
revoke all on function public.library_remove(uuid) from public, anon;
grant execute on function public.library_begin_publish(uuid, text, jsonb, bigint) to authenticated;
grant execute on function public.library_finish_publish(uuid, int) to authenticated;
grant execute on function public.library_remove(uuid) to authenticated;

-- ------------------------------------------------------------------ storage

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('crew-library', 'crew-library', false, 52428800, array['application/gzip'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Upload: the entry's publisher, in the paid crew, only to v<pending_version>.
-- There is no update policy, so a file can't be overwritten (no upsert).
create or replace function private.library_can_upload(crew text, entry text, file text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.crew_library l
    where l.id::text = library_can_upload.entry
      and l.crew_id::text = library_can_upload.crew
      and l.crew_id = private.my_paid_crew_id()
      and l.publisher_id = (select auth.uid())
      and l.pending_version is not null
      and library_can_upload.file = 'v' || l.pending_version || '.json.gz'
  )
$$;
revoke all on function private.library_can_upload(text, text, text) from public, anon;
grant execute on function private.library_can_upload(text, text, text) to authenticated;

-- Download: members of the paid crew, current version only.
create or replace function private.library_can_read(crew text, entry text, file text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.crew_library l
    where l.id::text = library_can_read.entry
      and l.crew_id::text = library_can_read.crew
      and l.crew_id = private.my_paid_crew_id()
      and l.version > 0
      and library_can_read.file = 'v' || l.version || '.json.gz'
  )
$$;
revoke all on function private.library_can_read(text, text, text) from public, anon;
grant execute on function private.library_can_read(text, text, text) to authenticated;

-- Delete: a member of that crew while it's on the Crew plan (this also backs a
-- select policy, so an unpaid crew must see nothing), and either the entry's
-- row is gone, or the caller is its publisher or the captain and the file
-- isn't the current version.
create or replace function private.library_can_delete(crew text, entry text, file text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select library_can_delete.crew = (select private.my_paid_crew_id())::text
    and coalesce((
      select l.crew_id::text = library_can_delete.crew
        and library_can_delete.file <> 'v' || l.version || '.json.gz'
        and (l.publisher_id = (select auth.uid())
             or exists (select 1 from public.crews c where c.id = l.crew_id and c.owner_id = (select auth.uid())))
      from public.crew_library l
      where l.id::text = library_can_delete.entry
    ), true)
$$;
revoke all on function private.library_can_delete(text, text, text) from public, anon;
grant execute on function private.library_can_delete(text, text, text) to authenticated;

-- Paths are exactly <crew>/<entry>/<file>.
create policy "crew-library: publisher uploads"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'crew-library'
    and array_length(storage.foldername(name), 1) = 2
    and (select private.library_can_upload((storage.foldername(name))[1], (storage.foldername(name))[2], storage.filename(name)))
  );

create policy "crew-library: crewmates download"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'crew-library'
    and array_length(storage.foldername(name), 1) = 2
    and (select private.library_can_read((storage.foldername(name))[1], (storage.foldername(name))[2], storage.filename(name)))
  );

-- A delete reads the row first (its WHERE clause), so a file the caller may
-- delete must also be visible to them. This adds only files they may delete
-- anyway: old versions for the publisher and captain, and files of removed
-- entries for the crew.
-- Don't remove it: the publisher's upload depends on it (storage reads the
-- new row back on insert, and v<pending_version> isn't readable through
-- "crewmates download" until it's finished), and so do the app's tidy after
-- publish and remove (list, then delete).
create policy "crew-library: deleters see what they may delete"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'crew-library'
    and array_length(storage.foldername(name), 1) = 2
    and (select private.library_can_delete((storage.foldername(name))[1], (storage.foldername(name))[2], storage.filename(name)))
  );

create policy "crew-library: publisher or captain deletes"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'crew-library'
    and array_length(storage.foldername(name), 1) = 2
    and (select private.library_can_delete((storage.foldername(name))[1], (storage.foldername(name))[2], storage.filename(name)))
  );
