-- Clowder accounts and agent sharing.
--
--   profiles          one row per signed-in Google account (the "one ID per user")
--   agent_shares      an agent copy sent from one user to another, matched by email
--   agent-snapshots   private storage bucket: <owner_id>/<share_id>/snapshot.json.gz (+ files.zip)
--
-- Access model
--   * Everything requires a signed-in user; anon gets nothing.
--   * A sender sees and manages only their own shares and files.
--   * A recipient sees a share (and can download its files) only when the share's
--     recipient_email equals their *confirmed* account email, read from auth.users
--     (not from the JWT or user_metadata, which can be stale or user-editable).
--   * Status changes are limited by a trigger: the sender can only revoke a pending
--     share; the recipient can only accept or decline a pending one.

-- ------------------------------------------------------------------ helpers

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- The caller's confirmed email, lowercased; null if not signed in or not confirmed.
create or replace function private.my_email()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select lower(u.email)
  from auth.users u
  where u.id = (select auth.uid())
    and u.email_confirmed_at is not null
$$;
revoke all on function private.my_email() from public, anon;
grant execute on function private.my_email() to authenticated;

-- ------------------------------------------------------------------ profiles

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text,
  avatar_url text,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (name, avatar_url) on table public.profiles to authenticated;

create policy "profiles: read own"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "profiles: edit own"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- Create the profile when the account is created (Google fills name and picture).
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, name, avatar_url)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
revoke all on function private.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- ------------------------------------------------------------------ agent_shares

create table public.agent_shares (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- filled by trigger from the owner's account, shown to the recipient
  owner_email text not null default '',
  owner_name text,
  recipient_email text not null
    check (recipient_email = lower(btrim(recipient_email)) and recipient_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- set when the recipient accepts
  recipient_id uuid references auth.users (id) on delete set null,
  agent_name text not null check (char_length(agent_name) between 1 and 80),
  -- what's inside, for the preview: { threads, messages, memoryFiles, lessons, playbooks, automations, files, parts: [...] }
  summary jsonb not null default '{}'::jsonb check (jsonb_typeof(summary) = 'object' and pg_column_size(summary) < 8192),
  size_bytes bigint not null default 0 check (size_bytes >= 0 and size_bytes <= 110 * 1024 * 1024),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'revoked')),
  created_at timestamptz not null default now(),
  responded_at timestamptz
);

create index agent_shares_owner_idx on public.agent_shares (owner_id, created_at desc);
create index agent_shares_recipient_idx on public.agent_shares (recipient_email, status);

alter table public.agent_shares enable row level security;

revoke all on table public.agent_shares from anon, authenticated;
grant select, delete on table public.agent_shares to authenticated;
grant insert (recipient_email, agent_name, summary, size_bytes) on table public.agent_shares to authenticated;
grant update (status) on table public.agent_shares to authenticated;

create policy "shares: sender reads own"
  on public.agent_shares for select
  to authenticated
  using ((select auth.uid()) = owner_id);

create policy "shares: recipient reads theirs"
  on public.agent_shares for select
  to authenticated
  using (status <> 'revoked' and recipient_email = (select private.my_email()));

create policy "shares: sender creates"
  on public.agent_shares for insert
  to authenticated
  with check ((select auth.uid()) = owner_id and status = 'pending');

create policy "shares: sender updates own"
  on public.agent_shares for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "shares: recipient responds"
  on public.agent_shares for update
  to authenticated
  using (recipient_email = (select private.my_email()))
  with check (recipient_email = (select private.my_email()));

create policy "shares: sender deletes own"
  on public.agent_shares for delete
  to authenticated
  using ((select auth.uid()) = owner_id);

-- New share: stamp the sender's details and cap how many can wait at once.
create or replace function private.agent_shares_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
begin
  if me is null or new.owner_id is distinct from me then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select lower(u.email), coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')
    into new.owner_email, new.owner_name
    from auth.users u where u.id = me;
  new.status := 'pending';
  new.recipient_id := null;
  new.responded_at := null;
  new.created_at := now();
  if (select count(*) from public.agent_shares s where s.owner_id = me and s.status = 'pending') >= 50 then
    raise exception 'Too many shares waiting to be accepted (50). Revoke some first.' using errcode = '54000';
  end if;
  return new;
end;
$$;
revoke all on function private.agent_shares_before_insert() from public, anon, authenticated;

create trigger agent_shares_before_insert
  before insert on public.agent_shares
  for each row execute function private.agent_shares_before_insert();

-- Status changes: sender may revoke a pending share; recipient may accept or decline a pending one.
create or replace function private.agent_shares_before_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  my_email text := (select private.my_email());
begin
  if new.status = old.status then
    return new;
  end if;
  if old.status <> 'pending' then
    raise exception 'This share was already %.', old.status using errcode = '42501';
  end if;
  if new.status = 'revoked' and me = old.owner_id then
    null;
  elsif new.status in ('accepted', 'declined') and my_email is not null and my_email = old.recipient_email then
    if new.status = 'accepted' then
      new.recipient_id := me;
    end if;
  else
    raise exception 'not allowed' using errcode = '42501';
  end if;
  new.responded_at := now();
  return new;
end;
$$;
revoke all on function private.agent_shares_before_update() from public, anon, authenticated;

create trigger agent_shares_before_update
  before update on public.agent_shares
  for each row execute function private.agent_shares_before_update();

-- ------------------------------------------------------------------ storage

-- Can the caller read files under <owner>/<share>/ ? (sender always; recipient while pending or accepted)
create or replace function private.can_read_share_files(owner_folder text, share_folder text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.agent_shares s
    where s.id::text = share_folder
      and s.owner_id::text = owner_folder
      and (
        s.owner_id = (select auth.uid())
        or (s.status in ('pending', 'accepted') and s.recipient_email = (select private.my_email()))
      )
  )
$$;
revoke all on function private.can_read_share_files(text, text) from public, anon;
grant execute on function private.can_read_share_files(text, text) to authenticated;

-- Can the caller write files for this share? (sender only, while it is pending)
create or replace function private.can_write_share_files(owner_folder text, share_folder text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.agent_shares s
    where s.id::text = share_folder
      and s.owner_id::text = owner_folder
      and s.owner_id = (select auth.uid())
      and s.status = 'pending'
  )
$$;
revoke all on function private.can_write_share_files(text, text) from public, anon;
grant execute on function private.can_write_share_files(text, text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('agent-snapshots', 'agent-snapshots', false, 52428800, array['application/gzip', 'application/zip'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "agent-snapshots: sender uploads"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'agent-snapshots'
    and (select private.can_write_share_files((storage.foldername(name))[1], (storage.foldername(name))[2]))
  );

create policy "agent-snapshots: sender or recipient downloads"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'agent-snapshots'
    and (select private.can_read_share_files((storage.foldername(name))[1], (storage.foldername(name))[2]))
  );

create policy "agent-snapshots: sender replaces"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'agent-snapshots'
    and (select private.can_write_share_files((storage.foldername(name))[1], (storage.foldername(name))[2]))
  )
  with check (
    bucket_id = 'agent-snapshots'
    and (select private.can_write_share_files((storage.foldername(name))[1], (storage.foldername(name))[2]))
  );

create policy "agent-snapshots: sender deletes"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'agent-snapshots'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
