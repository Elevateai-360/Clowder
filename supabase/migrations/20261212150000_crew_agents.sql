-- Clowder crew agents: agents a paid crew shares, whose setup and lessons stay in sync.
--
--   crew_agents          one row per shared agent; setup = flat jsonb keyed by shared path
--   crew_agent_learned   the agent's lessons and playbooks, one row each
--
-- Access model
--   * Everything requires a signed-in user in a crew on the Crew plan (seats >= 2).
--   * Crewmates read with a plain select (RLS). No insert/update/delete grants:
--     every change goes through the security definer RPCs below, which take
--     identity only from auth.uid().
--   * One version counter per crew (private.crew_agent_counter). Every write
--     stamps the row's `version`, and each written setup path gets
--     field_edits[path] = {v, at, by_name}. crew_changes(since) returns what
--     has version > since, tombstones (deleted_at) included.
--   * Shared setup paths: name, from, to, role, instructions, thinking,
--     checkBeforeDone, learning, skills.<id>, commands.<id>, disabledTools.<id>.
--     A path set to null is removed.
--   * crew_agent_edit takes base[path] = the path's version the editor last saw.
--     A path whose current v is greater than its base is skipped and reported.
--     No base entry (or a null one): a path with no value yet is a fresh add;
--     a path that has a value is treated as base 0 (skipped if anyone ever
--     wrote it). A base that isn't a whole number is refused (22023).
--   * Limits: 50 live crew agents per crew, 150 lessons and 60 playbooks per
--     crew agent, setup under 200 KB.

-- ------------------------------------------------------------------ tables

create table public.crew_agents (
  id uuid primary key default gen_random_uuid(),
  crew_id uuid not null references public.crews (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  setup jsonb not null default '{}'::jsonb
    check (jsonb_typeof(setup) = 'object' and pg_column_size(setup) < 204800),
  field_edits jsonb not null default '{}'::jsonb check (jsonb_typeof(field_edits) = 'object'),
  version bigint not null,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index crew_agents_crew_version_idx on public.crew_agents (crew_id, version);

create table public.crew_agent_learned (
  id uuid primary key default gen_random_uuid(),
  crew_agent_id uuid not null references public.crew_agents (id) on delete cascade,
  kind text not null check (kind in ('lesson', 'playbook')),
  body jsonb not null check (jsonb_typeof(body) = 'object' and pg_column_size(body) < 16384),
  norm text not null,
  added_by_name text,
  version bigint not null,
  deleted_at timestamptz,
  updated_at timestamptz not null default now()
);

create unique index crew_agent_learned_norm_idx
  on public.crew_agent_learned (crew_agent_id, kind, norm) where deleted_at is null;
create index crew_agent_learned_agent_version_idx on public.crew_agent_learned (crew_agent_id, version);

create table private.crew_agent_counter (
  crew_id uuid primary key references public.crews (id) on delete cascade,
  version bigint not null default 0
);
revoke all on table private.crew_agent_counter from public, anon, authenticated;

alter table public.crew_agents enable row level security;
alter table public.crew_agent_learned enable row level security;
revoke all on table public.crew_agents from public, anon, authenticated;
revoke all on table public.crew_agent_learned from public, anon, authenticated;
grant select on table public.crew_agents to authenticated;
grant select on table public.crew_agent_learned to authenticated;

create policy "crew agents: crewmates read"
  on public.crew_agents for select
  to authenticated
  using (crew_id = (select private.my_paid_crew_id()));

create policy "crew agents: crewmates read learned"
  on public.crew_agent_learned for select
  to authenticated
  using (exists (
    select 1 from public.crew_agents a
    where a.id = crew_agent_learned.crew_agent_id
      and a.crew_id = (select private.my_paid_crew_id())
  ));

-- ------------------------------------------------------------------ helpers

-- Take the crew's write lock and return the crew's next version number.
create or replace function private.crew_agent_next_version(crew uuid)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v bigint;
begin
  perform pg_advisory_xact_lock(hashtext('crewagents:' || crew));
  insert into private.crew_agent_counter as c (crew_id, version) values (crew, 1)
    on conflict (crew_id) do update set version = c.version + 1
    returning c.version into v;
  return v;
end;
$$;
revoke all on function private.crew_agent_next_version(uuid) from public, anon, authenticated;

-- How a crewmate is named in change records: their name, else their email.
create or replace function private.crew_agent_user_name(uid uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
    nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
    u.email)
  from auth.users u where u.id = uid
$$;
revoke all on function private.crew_agent_user_name(uuid) from public, anon, authenticated;

create or replace function private.crew_agent_valid_path(path text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select path ~ '^(name|from|to|role|instructions|thinking|checkBeforeDone|learning)$'
      or (path ~ '^(skills|commands|disabledTools)\..+$' and char_length(path) <= 200)
$$;
revoke all on function private.crew_agent_valid_path(text) from public, anon, authenticated;

-- The sign-in and Crew plan checks every RPC starts with.
create or replace function private.crew_agent_gate()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  crew uuid := (select private.my_paid_crew_id());
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if crew is null then
    raise exception 'Crew agents are only for crews on the Crew plan.' using errcode = '42501';
  end if;
  return crew;
end;
$$;
revoke all on function private.crew_agent_gate() from public, anon, authenticated;

-- ------------------------------------------------------------------ RPCs

create or replace function public.crew_agent_create(setup jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid := private.crew_agent_gate();
  who text := private.crew_agent_user_name(me);
  clean jsonb := '{}'::jsonb;
  edits jsonb := '{}'::jsonb;
  k text;
  val jsonb;
  v bigint;
  new_id uuid;
begin
  if setup is null or jsonb_typeof(setup) <> 'object' then
    raise exception 'The agent''s setup must be an object.' using errcode = '22023';
  end if;
  for k in select key from jsonb_object_keys(setup) as key loop
    if not private.crew_agent_valid_path(k) then
      raise exception 'Setup field "%" can''t be shared with the crew.', k using errcode = '22023';
    end if;
  end loop;

  v := private.crew_agent_next_version(crew);
  if (select count(*) from public.crew_agents a where a.crew_id = crew and a.deleted_at is null) >= 50 then
    raise exception 'Your crew has 50 shared agents; stop sharing one first.' using errcode = '54000';
  end if;

  for k, val in select e.key, e.value from jsonb_each(setup) e loop
    if jsonb_typeof(val) = 'null' then
      continue;
    end if;
    clean := clean || jsonb_build_object(k, val);
    edits := edits || jsonb_build_object(k, jsonb_build_object('v', v, 'at', now(), 'by_name', who));
  end loop;
  if pg_column_size(clean) >= 204800 then
    raise exception 'This agent''s setup is too big to share (200 KB at most).' using errcode = '54000';
  end if;

  insert into public.crew_agents (crew_id, created_by, setup, field_edits, version)
    values (crew, me, clean, edits, v)
    returning id into new_id;
  return jsonb_build_object('id', new_id, 'version', v);
end;
$$;

create or replace function public.crew_agent_edit(id uuid, patch jsonb, base jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid := private.crew_agent_gate();
  who text := private.crew_agent_user_name(me);
  rec public.crew_agents%rowtype;
  new_setup jsonb;
  new_edits jsonb;
  skipped text[] := '{}';
  v bigint;
  k text;
  val jsonb;
  base_v bigint;
  cur_v bigint;
  clean_base jsonb := coalesce(crew_agent_edit.base, '{}'::jsonb);
begin
  if patch is null or jsonb_typeof(patch) <> 'object' or jsonb_typeof(clean_base) <> 'object' then
    raise exception 'The edit must be an object.' using errcode = '22023';
  end if;
  for k in select key from jsonb_object_keys(patch) as key loop
    if not private.crew_agent_valid_path(k) then
      raise exception 'Setup field "%" can''t be shared with the crew.', k using errcode = '22023';
    end if;
  end loop;

  perform pg_advisory_xact_lock(hashtext('crewagents:' || crew));
  select a.* into rec from public.crew_agents a
    where a.id = crew_agent_edit.id and a.crew_id = crew and a.deleted_at is null
    for update;
  if not found then
    raise exception 'This crew agent isn''t shared any more.' using errcode = 'P0002';
  end if;

  new_setup := rec.setup;
  new_edits := rec.field_edits;
  for k, val in select e.key, e.value from jsonb_each(patch) e order by e.key loop
    cur_v := coalesce((rec.field_edits -> k ->> 'v')::bigint, 0);
    if clean_base ? k and jsonb_typeof(clean_base -> k) <> 'null' then
      if jsonb_typeof(clean_base -> k) <> 'number' or (clean_base ->> k) !~ '^[0-9]{1,18}$' then
        raise exception 'The base of "%" must be a whole number.', k using errcode = '22023';
      end if;
      base_v := (clean_base ->> k)::bigint;
    elsif rec.setup ? k then
      base_v := 0;
    else
      base_v := null;
    end if;
    if base_v is not null and cur_v > base_v then
      skipped := skipped || k;
      continue;
    end if;
    if v is null then
      v := private.crew_agent_next_version(crew);
    end if;
    if jsonb_typeof(val) = 'null' then
      new_setup := new_setup - k;
    else
      new_setup := new_setup || jsonb_build_object(k, val);
    end if;
    new_edits := new_edits || jsonb_build_object(k, jsonb_build_object('v', v, 'at', now(), 'by_name', who));
  end loop;

  if v is null then
    return jsonb_build_object('version', rec.version, 'skipped', to_jsonb(skipped));
  end if;
  if pg_column_size(new_setup) >= 204800 then
    raise exception 'This agent''s setup is too big to share (200 KB at most).' using errcode = '54000';
  end if;
  update public.crew_agents a set
    setup = new_setup, field_edits = new_edits, version = v, updated_at = now()
    where a.id = rec.id;
  return jsonb_build_object('version', v, 'skipped', to_jsonb(skipped));
end;
$$;

create or replace function public.crew_agent_stop(id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid := private.crew_agent_gate();
  rec public.crew_agents%rowtype;
  v bigint;
begin
  perform pg_advisory_xact_lock(hashtext('crewagents:' || crew));
  select a.* into rec from public.crew_agents a
    where a.id = crew_agent_stop.id and a.crew_id = crew and a.deleted_at is null
    for update;
  if not found then
    raise exception 'This crew agent isn''t shared any more.' using errcode = 'P0002';
  end if;
  if rec.created_by is distinct from me
     and not exists (select 1 from public.crews c where c.id = crew and c.owner_id = me) then
    raise exception 'Only the crewmate who shared this agent or the captain can stop sharing it.' using errcode = '42501';
  end if;
  v := private.crew_agent_next_version(crew);
  update public.crew_agents a set deleted_at = now(), version = v, updated_at = now() where a.id = rec.id;
  return jsonb_build_object('version', v);
end;
$$;

create or replace function public.crew_learned_add(crew_agent_id uuid, kind text, body jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid := private.crew_agent_gate();
  rec public.crew_agent_learned%rowtype;
  norm_text text;
  v bigint;
  new_id uuid;
begin
  if crew_learned_add.kind is null or crew_learned_add.kind not in ('lesson', 'playbook') then
    raise exception 'Learned items are lessons or playbooks.' using errcode = '22023';
  end if;
  if body is null or jsonb_typeof(body) <> 'object' or pg_column_size(body) >= 16384 then
    raise exception 'That is too big to share.' using errcode = '22023';
  end if;
  if crew_learned_add.kind = 'lesson' then
    norm_text := lower(btrim(regexp_replace(coalesce(body ->> 'text', ''), '\s+', ' ', 'g')));
  else
    norm_text := lower(btrim(coalesce(body ->> 'name', '')));
  end if;
  if norm_text = '' then
    raise exception 'Give it some text or a name.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext('crewagents:' || crew));
  perform 1 from public.crew_agents a
    where a.id = crew_learned_add.crew_agent_id and a.crew_id = crew and a.deleted_at is null
    for update;
  if not found then
    raise exception 'This crew agent isn''t shared any more.' using errcode = 'P0002';
  end if;

  select l.* into rec from public.crew_agent_learned l
    where l.crew_agent_id = crew_learned_add.crew_agent_id and l.kind = crew_learned_add.kind
      and l.norm = norm_text and l.deleted_at is null;
  if found then
    return jsonb_build_object('id', rec.id, 'version', rec.version);
  end if;

  if crew_learned_add.kind = 'lesson'
     and (select count(*) from public.crew_agent_learned l
          where l.crew_agent_id = crew_learned_add.crew_agent_id and l.kind = 'lesson' and l.deleted_at is null) >= 150 then
    raise exception 'This crew agent''s lessons are full; remove one first.' using errcode = '54000';
  end if;
  if crew_learned_add.kind = 'playbook'
     and (select count(*) from public.crew_agent_learned l
          where l.crew_agent_id = crew_learned_add.crew_agent_id and l.kind = 'playbook' and l.deleted_at is null) >= 60 then
    raise exception 'This crew agent''s playbooks are full; remove one first.' using errcode = '54000';
  end if;

  v := private.crew_agent_next_version(crew);
  insert into public.crew_agent_learned (crew_agent_id, kind, body, norm, added_by_name, version)
    values (crew_learned_add.crew_agent_id, crew_learned_add.kind, body, norm_text,
            private.crew_agent_user_name(me), v)
    returning id into new_id;
  return jsonb_build_object('id', new_id, 'version', v);
end;
$$;

create or replace function public.crew_learned_edit(id uuid, body jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  crew uuid := private.crew_agent_gate();
  rec public.crew_agent_learned%rowtype;
  norm_text text;
  v bigint;
begin
  if body is null or jsonb_typeof(body) <> 'object' or pg_column_size(body) >= 16384 then
    raise exception 'That is too big to share.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('crewagents:' || crew));
  select l.* into rec from public.crew_agent_learned l
    join public.crew_agents a on a.id = l.crew_agent_id
    where l.id = crew_learned_edit.id and a.crew_id = crew
      and a.deleted_at is null and l.deleted_at is null
    for update of l;
  if not found then
    raise exception 'This crew agent isn''t shared any more.' using errcode = 'P0002';
  end if;
  if rec.kind <> 'playbook' then
    raise exception 'Only playbooks can be edited.' using errcode = '22023';
  end if;
  norm_text := lower(btrim(coalesce(body ->> 'name', '')));
  if norm_text = '' then
    raise exception 'Give the playbook a name.' using errcode = '22023';
  end if;
  if exists (select 1 from public.crew_agent_learned l
             where l.crew_agent_id = rec.crew_agent_id and l.kind = 'playbook'
               and l.norm = norm_text and l.deleted_at is null and l.id <> rec.id) then
    raise exception 'This crew agent already has a playbook with that name.' using errcode = '23505';
  end if;
  v := private.crew_agent_next_version(crew);
  update public.crew_agent_learned l set body = crew_learned_edit.body, norm = norm_text,
    version = v, updated_at = now() where l.id = rec.id;
  return v;
end;
$$;

create or replace function public.crew_learned_delete(id uuid)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  crew uuid := private.crew_agent_gate();
  rec public.crew_agent_learned%rowtype;
  v bigint;
begin
  perform pg_advisory_xact_lock(hashtext('crewagents:' || crew));
  select l.* into rec from public.crew_agent_learned l
    join public.crew_agents a on a.id = l.crew_agent_id
    where l.id = crew_learned_delete.id and a.crew_id = crew
      and a.deleted_at is null and l.deleted_at is null
    for update of l;
  if not found then
    raise exception 'This crew agent isn''t shared any more.' using errcode = 'P0002';
  end if;
  v := private.crew_agent_next_version(crew);
  update public.crew_agent_learned l set deleted_at = now(), version = v, updated_at = now()
    where l.id = rec.id;
  return v;
end;
$$;

create or replace function public.crew_changes(since bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  crew uuid := (select private.my_paid_crew_id());
  floor_v bigint := coalesce(crew_changes.since, 0);
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  -- Not in a paid crew (never joined, left, or the plan lapsed): nothing to sync.
  if crew is null then
    return jsonb_build_object('version', 0, 'agents', '[]'::jsonb, 'learned', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'version', coalesce((select c.version from private.crew_agent_counter c where c.crew_id = crew), 0),
    'agents', coalesce((select jsonb_agg(to_jsonb(a) order by a.version) from public.crew_agents a
                        where a.crew_id = crew and a.version > floor_v), '[]'::jsonb),
    'learned', coalesce((select jsonb_agg(to_jsonb(l) order by l.version)
                         from public.crew_agent_learned l
                         join public.crew_agents a on a.id = l.crew_agent_id
                         where a.crew_id = crew and l.version > floor_v), '[]'::jsonb));
end;
$$;

revoke all on function public.crew_agent_create(jsonb) from public, anon;
revoke all on function public.crew_agent_edit(uuid, jsonb, jsonb) from public, anon;
revoke all on function public.crew_agent_stop(uuid) from public, anon;
revoke all on function public.crew_learned_add(uuid, text, jsonb) from public, anon;
revoke all on function public.crew_learned_edit(uuid, jsonb) from public, anon;
revoke all on function public.crew_learned_delete(uuid) from public, anon;
revoke all on function public.crew_changes(bigint) from public, anon;
grant execute on function public.crew_agent_create(jsonb) to authenticated;
grant execute on function public.crew_agent_edit(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.crew_agent_stop(uuid) to authenticated;
grant execute on function public.crew_learned_add(uuid, text, jsonb) to authenticated;
grant execute on function public.crew_learned_edit(uuid, jsonb) to authenticated;
grant execute on function public.crew_learned_delete(uuid) to authenticated;
grant execute on function public.crew_changes(bigint) to authenticated;
