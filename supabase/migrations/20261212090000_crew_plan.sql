-- Clowder Crew plan: people who share agents freely.
--
--   crews          one crew per captain (owner_id); seats = paid places, captain included
--   crew_members   who is in which crew; one crew per person (user_id unique)
--   crew_invites   an invite from a captain to an email address
--
-- Access model
--   * Everything requires a signed-in user; anon gets nothing.
--   * No table grants to anon or authenticated: all access goes through the
--     security definer RPCs below, which take identity only from auth.uid() and
--     private.my_email() (the caller's confirmed email, read from auth.users).
--   * seats is written only by the service role (by hand now, the payment webhook
--     later). A crew is paid when seats >= 2; 0 means the Crew plan is off.
--   * Only the captain invites, revokes invites, removes crewmates, renames and
--     deletes the crew. An invite is refused when the crew isn't paid or when
--     members + pending invites >= seats.
--   * Nobody joins without accepting an invite sent to their confirmed email.
--     Accepting re-checks seats under the same per-crew lock as inviting.
--   * A crewmate can leave; the captain can't (they delete the crew instead).
--   * Lowering seats removes nobody; the crew just stops being paid below 2.

-- ------------------------------------------------------------------ tables

create table public.crews (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  seats int not null default 0 check (seats between 0 and 100),
  created_at timestamptz not null default now()
);

create table public.crew_members (
  crew_id uuid not null references public.crews (id) on delete cascade,
  user_id uuid not null unique references auth.users (id) on delete cascade,
  email text not null,
  role text not null check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (crew_id, user_id)
);

create table public.crew_invites (
  id uuid primary key default gen_random_uuid(),
  crew_id uuid not null references public.crews (id) on delete cascade,
  email text not null
    check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'revoked')),
  created_at timestamptz not null default now(),
  responded_at timestamptz
);

create unique index crew_invites_one_pending_idx on public.crew_invites (crew_id, email) where status = 'pending';
create index crew_invites_email_idx on public.crew_invites (email, status);

alter table public.crews enable row level security;
alter table public.crew_members enable row level security;
alter table public.crew_invites enable row level security;

revoke all on table public.crews from anon, authenticated;
revoke all on table public.crew_members from anon, authenticated;
revoke all on table public.crew_invites from anon, authenticated;

-- ------------------------------------------------------------------ helpers

-- The caller's crew, or null.
create or replace function private.my_crew_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.crew_id from public.crew_members m where m.user_id = (select auth.uid())
$$;
revoke all on function private.my_crew_id() from public, anon, authenticated;

-- Is the Crew plan switched on for this crew? (2 or more seats)
create or replace function private.is_paid_crew(crew_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select c.seats >= 2 from public.crews c where c.id = is_paid_crew.crew_id), false)
$$;
revoke all on function private.is_paid_crew(uuid) from public, anon, authenticated;

-- Are user a and the confirmed account with email b_email in the same paid crew?
create or replace function private.crewmates(a uuid, b_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.crew_members ma
    join public.crews c on c.id = ma.crew_id and c.seats >= 2
    join public.crew_members mb on mb.crew_id = ma.crew_id
    join auth.users u on u.id = mb.user_id
    where ma.user_id = a
      and u.email_confirmed_at is not null
      and lower(btrim(u.email)) = lower(btrim(b_email))
  )
$$;
revoke all on function private.crewmates(uuid, text) from public, anon, authenticated;

-- ------------------------------------------------------------------ RPCs

-- Start a crew with the caller as captain. Seats start at 0 (Crew plan off).
create or replace function public.create_crew(name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  my_email text := (select private.my_email());
  clean text := btrim(coalesce(create_crew.name, ''));
  new_id uuid;
begin
  if me is null or my_email is null then
    raise exception 'Sign in with a confirmed email address first.' using errcode = '42501';
  end if;
  if char_length(clean) not between 1 and 60 then
    raise exception 'Give the crew a name of 1 to 60 characters.' using errcode = '22023';
  end if;
  if exists (select 1 from public.crew_members m where m.user_id = me) then
    raise exception 'You''re already in a crew. Leave it before starting a new one.' using errcode = '23505';
  end if;
  begin
    insert into public.crews (owner_id, name) values (me, clean) returning id into new_id;
    insert into public.crew_members (crew_id, user_id, email, role) values (new_id, me, my_email, 'owner');
  exception when unique_violation then
    -- a second create_crew or an accepted invite won the race
    raise exception 'You''re already in a crew.' using errcode = '23505';
  end;
  return new_id;
end;
$$;

create or replace function public.rename_crew(name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(coalesce(rename_crew.name, ''));
begin
  if char_length(clean) not between 1 and 60 then
    raise exception 'Give the crew a name of 1 to 60 characters.' using errcode = '22023';
  end if;
  update public.crews c set name = clean where c.owner_id = (select auth.uid());
  if not found then
    raise exception 'Only the captain can rename the crew.' using errcode = '42501';
  end if;
end;
$$;

-- Invite someone by email to the caller's crew. Captain only, paid crews only.
create or replace function public.invite_crewmate(email text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  my_email text := (select private.my_email());
  target text := lower(btrim(coalesce(invite_crewmate.email, '')));
  target_id uuid;
  crew uuid;
  seat_count int;
  their_crew public.crews%rowtype;
  new_id uuid;
begin
  select c.id into crew from public.crews c where c.owner_id = me;
  if crew is null then
    raise exception 'Only the captain can invite crewmates.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('crew:' || crew));
  select c.seats into seat_count from public.crews c where c.id = crew;

  if target !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'That doesn''t look like an email address.' using errcode = '22023';
  end if;
  if seat_count < 2 then
    raise exception 'The Crew plan isn''t switched on for this crew yet.' using errcode = '42501';
  end if;
  if target = my_email then
    raise exception 'You can''t invite yourself.' using errcode = '22023';
  end if;
  if exists (select 1 from public.crew_members m where m.crew_id = crew and m.email = target) then
    raise exception 'They''re already in your crew.' using errcode = '23505';
  end if;
  -- Someone in a crew can't be invited, unless it's their own crew, alone and unpaid
  -- (accepting will replace it).
  select u.id into target_id from auth.users u
    where u.email_confirmed_at is not null and lower(btrim(u.email)) = target
    limit 1;
  if target_id is not null then
    select c.* into their_crew from public.crews c
      join public.crew_members m on m.crew_id = c.id
      where m.user_id = target_id;
    if found then
      if their_crew.id = crew then
        raise exception 'They''re already in your crew.' using errcode = '23505';
      end if;
      if not (their_crew.owner_id = target_id
              and their_crew.seats < 2
              and (select count(*) from public.crew_members m where m.crew_id = their_crew.id) = 1) then
        raise exception 'They''re already in another crew.' using errcode = '23505';
      end if;
    end if;
  end if;
  if exists (select 1 from public.crew_invites i where i.crew_id = crew and i.email = target and i.status = 'pending') then
    raise exception 'There''s already an invite waiting for that address.' using errcode = '23505';
  end if;
  if (select count(*) from public.crew_members m where m.crew_id = crew)
     + (select count(*) from public.crew_invites i where i.crew_id = crew and i.status = 'pending') >= seat_count then
    raise exception 'All % seats are taken. Revoke an invite or add seats first.', seat_count using errcode = '54000';
  end if;

  insert into public.crew_invites (crew_id, email) values (crew, target) returning id into new_id;
  return new_id;
end;
$$;

-- Captain takes back a pending invite.
create or replace function public.revoke_crew_invite(id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv public.crew_invites%rowtype;
begin
  select i.* into inv
    from public.crew_invites i
    join public.crews c on c.id = i.crew_id
    where i.id = revoke_crew_invite.id and c.owner_id = (select auth.uid())
    for update of i;
  if not found then
    raise exception 'That invite isn''t there any more.' using errcode = '42501';
  end if;
  if inv.status <> 'pending' then
    raise exception 'This invite was already %.', inv.status using errcode = '42501';
  end if;
  update public.crew_invites i set status = 'revoked', responded_at = now() where i.id = inv.id;
end;
$$;

-- The invited person (matched by confirmed email) accepts or declines.
create or replace function public.respond_crew_invite(id uuid, accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  my_email text := (select private.my_email());
  inv public.crew_invites%rowtype;
  mine public.crews%rowtype;
  seat_count int;
begin
  if me is null or my_email is null then
    raise exception 'Sign in with a confirmed email address first.' using errcode = '42501';
  end if;
  if accept is null then
    raise exception 'Choose join or decline.' using errcode = '22023';
  end if;
  select i.* into inv from public.crew_invites i
    where i.id = respond_crew_invite.id and i.email = my_email;
  if not found then
    raise exception 'That invite isn''t there any more.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('crew:' || inv.crew_id));
  select i.* into inv from public.crew_invites i where i.id = inv.id for update;
  if not found then
    raise exception 'That invite isn''t there any more.' using errcode = '42501';
  end if;
  if inv.status <> 'pending' then
    raise exception 'This invite was already %.', inv.status using errcode = '42501';
  end if;

  if not accept then
    update public.crew_invites i set status = 'declined', responded_at = now() where i.id = inv.id;
    return;
  end if;

  -- Already in a crew? Only the caller's own crew, alone and unpaid, gives way.
  select c.* into mine from public.crews c
    join public.crew_members m on m.crew_id = c.id
    where m.user_id = me;
  if found then
    if mine.owner_id <> me then
      raise exception 'You''re already in a crew. Leave it before joining another.' using errcode = '23505';
    end if;
    if mine.seats >= 2 or (select count(*) from public.crew_members m where m.crew_id = mine.id) > 1 then
      raise exception 'Your own crew still has crewmates or a Crew plan. Delete it before joining another.'
        using errcode = '23505';
    end if;
    delete from public.crews c where c.id = mine.id;
  end if;

  select c.seats into seat_count from public.crews c where c.id = inv.crew_id;
  if coalesce(seat_count, 0) < 2 then
    raise exception 'The Crew plan isn''t switched on for this crew any more.' using errcode = '42501';
  end if;
  if (select count(*) from public.crew_members m where m.crew_id = inv.crew_id) >= seat_count then
    raise exception 'This crew has no free seats left. Ask the captain to add one.' using errcode = '54000';
  end if;

  begin
    insert into public.crew_members (crew_id, user_id, email, role) values (inv.crew_id, me, my_email, 'member');
  exception when unique_violation then
    -- joined or started another crew at the same moment
    raise exception 'You''re already in a crew.' using errcode = '23505';
  end;
  update public.crew_invites i set status = 'accepted', responded_at = now() where i.id = inv.id;
end;
$$;

-- Captain removes a crewmate.
create or replace function public.remove_crewmate(user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid;
begin
  select c.id into crew from public.crews c where c.owner_id = me;
  if crew is null then
    raise exception 'Only the captain can remove crewmates.' using errcode = '42501';
  end if;
  if remove_crewmate.user_id = me then
    raise exception 'The captain can''t be removed. Delete the crew instead.' using errcode = '42501';
  end if;
  delete from public.crew_members m
    where m.crew_id = crew and m.user_id = remove_crewmate.user_id and m.role = 'member';
  if not found then
    raise exception 'They aren''t in your crew.' using errcode = '22023';
  end if;
end;
$$;

-- A crewmate leaves. The captain deletes the crew instead.
create or replace function public.leave_crew()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  my_role text;
begin
  select m.role into my_role from public.crew_members m where m.user_id = me;
  if my_role is null then
    raise exception 'You aren''t in a crew.' using errcode = '22023';
  end if;
  if my_role = 'owner' then
    raise exception 'The captain can''t leave the crew. Delete the crew instead.' using errcode = '42501';
  end if;
  delete from public.crew_members m where m.user_id = me;
end;
$$;

-- Captain deletes the crew: every member and invite goes with it.
create or replace function public.delete_crew()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.crews c where c.owner_id = (select auth.uid());
  if not found then
    raise exception 'Only the captain can delete the crew.' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.create_crew(text) from public, anon;
revoke all on function public.rename_crew(text) from public, anon;
revoke all on function public.invite_crewmate(text) from public, anon;
revoke all on function public.revoke_crew_invite(uuid) from public, anon;
revoke all on function public.respond_crew_invite(uuid, boolean) from public, anon;
revoke all on function public.remove_crewmate(uuid) from public, anon;
revoke all on function public.leave_crew() from public, anon;
revoke all on function public.delete_crew() from public, anon;
grant execute on function public.create_crew(text) to authenticated;
grant execute on function public.rename_crew(text) to authenticated;
grant execute on function public.invite_crewmate(text) to authenticated;
grant execute on function public.revoke_crew_invite(uuid) to authenticated;
grant execute on function public.respond_crew_invite(uuid, boolean) to authenticated;
grant execute on function public.remove_crewmate(uuid) to authenticated;
grant execute on function public.leave_crew() to authenticated;
grant execute on function public.delete_crew() to authenticated;

-- ------------------------------------------------------------------ share limit
--
-- Free sends: 3 per calendar month (UTC) to anyone who isn't a crewmate in a paid
-- crew. Counted from share_sends, a log written only by the agent_shares insert
-- trigger, so deleting or revoking a share never gives a send back. The only
-- way to get one back is a failed upload: the sender's own pending share with no
-- package, taken back with discard_failed_share() or, from apps released before
-- the Crew plan, a plain delete of the share row.
-- Counting starts when this ships: shares sent earlier have no log row.

create table public.share_sends (
  share_id uuid primary key, -- no FK: discarding is the only thing that removes a row
  owner_id uuid not null,
  counted boolean not null,
  created_at timestamptz not null default now()
);
create index share_sends_owner_idx on public.share_sends (owner_id, created_at) where counted;

alter table public.share_sends enable row level security;
revoke all on table public.share_sends from public, anon, authenticated;

-- Start of the current calendar month in UTC.
create or replace function private.month_start()
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select date_trunc('month', now() at time zone 'utc') at time zone 'utc'
$$;
revoke all on function private.month_start() from public, anon, authenticated;

-- Counted sends by this user this month.
create or replace function private.counted_sends(owner uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int from public.share_sends s
  where s.owner_id = counted_sends.owner and s.counted and s.created_at >= private.month_start()
$$;
revoke all on function private.counted_sends(uuid) from public, anon, authenticated;

-- Is this share a failed upload the caller may take back? Their own, still
-- pending, and nothing in storage under <owner>/<share>/. Used by the delete
-- policy, discard_failed_share() and the refund trigger, so all three agree.
create or replace function private.is_failed_upload(owner_id uuid, share_id uuid, status text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select is_failed_upload.owner_id = (select auth.uid())
    and is_failed_upload.status = 'pending'
    and not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'agent-snapshots'
        and left(o.name, length(is_failed_upload.owner_id::text || '/' || is_failed_upload.share_id::text || '/'))
            = is_failed_upload.owner_id::text || '/' || is_failed_upload.share_id::text || '/'
    )
$$;
revoke all on function private.is_failed_upload(uuid, uuid, text) from public, anon;
grant execute on function private.is_failed_upload(uuid, uuid, text) to authenticated;

-- Senders may delete a share row only when it's a failed upload. Apps released
-- before the Crew plan clean up a failed upload this way; deleting anything else
-- (a delivered, answered or revoked share, or someone else's) matches no row.
drop policy "shares: sender deletes own" on public.agent_shares;
create policy "shares: sender deletes a failed upload"
  on public.agent_shares for delete
  to authenticated
  using ((select auth.uid()) = owner_id and private.is_failed_upload(owner_id, id, status));

-- New share: stamp the sender's details, cap how many can wait at once, apply
-- the free-send limit and log the send. The log row is written here, not in an
-- after-insert trigger, so each row of a multi-row insert sees the rows before
-- it; the per-sender lock keeps the count right under concurrent sends.
-- new.id already holds its default (users can't write id), and share_sends has
-- no FK, so the log row can go in before the share row.
create or replace function private.agent_shares_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  counted boolean;
begin
  if me is null or new.owner_id is distinct from me then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('send:' || me));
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
  counted := not private.crewmates(me, new.recipient_email);
  if counted and private.counted_sends(me) >= 3 then
    raise exception 'You''ve used your 3 free shares this month. Crewmates on a Crew plan share without limits.'
      using errcode = 'CL429';
  end if;
  insert into public.share_sends (share_id, owner_id, counted, created_at)
  values (new.id, me, counted, new.created_at);
  return new;
end;
$$;
revoke all on function private.agent_shares_before_insert() from public, anon, authenticated;

-- A failed upload's share goes with its log row, so the send isn't used up,
-- however it's deleted (discard_failed_share() or a plain delete).
create or replace function private.agent_shares_after_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.is_failed_upload(old.owner_id, old.id, old.status) then
    delete from public.share_sends ss where ss.share_id = old.id;
  end if;
  return old;
end;
$$;
revoke all on function private.agent_shares_after_delete() from public, anon, authenticated;

create trigger agent_shares_after_delete
  after delete on public.agent_shares
  for each row execute function private.agent_shares_after_delete();

-- The sender takes back a share whose upload failed: it goes, with its log row
-- (the delete trigger), so the send isn't used up. Only for the caller's own
-- pending share with no package in storage.
create or replace function public.discard_failed_share(id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  share public.agent_shares%rowtype;
begin
  select s.* into share from public.agent_shares s
    where s.id = discard_failed_share.id
    for update;
  if not found or not private.is_failed_upload(share.owner_id, share.id, share.status) then
    raise exception 'This share can''t be discarded.' using errcode = '42501';
  end if;
  delete from public.agent_shares s where s.id = share.id;
end;
$$;

-- A pending share's package stays put until the share is revoked, declined or
-- accepted, so a share someone could already download can't be made to look
-- like a failed upload and discarded. Senders can't replace packages at all
-- (the app uploads with upsert off); a new upload goes in a new share.
create or replace function private.can_delete_share_files(owner_folder text, share_folder text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select owner_folder = (select auth.uid())::text
    and not exists (
      select 1 from public.agent_shares s
      where s.id::text = share_folder and s.status = 'pending'
    )
$$;
revoke all on function private.can_delete_share_files(text, text) from public, anon;
grant execute on function private.can_delete_share_files(text, text) to authenticated;

drop policy "agent-snapshots: sender replaces" on storage.objects;
drop policy "agent-snapshots: sender deletes" on storage.objects;

create policy "agent-snapshots: sender deletes"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'agent-snapshots'
    and (select private.can_delete_share_files((storage.foldername(name))[1], (storage.foldername(name))[2]))
  );

-- ------------------------------------------------------------------ my_plan

-- Everything the Plan & billing page shows, for the caller.
create or replace function public.my_plan()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  my_email text := (select private.my_email());
  crew public.crews%rowtype;
  my_role text;
  paid boolean := false;
  crew_json jsonb := null;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select c.* into crew from public.crews c where c.id = private.my_crew_id();

  if found then
    select m.role into my_role from public.crew_members m where m.user_id = me;
    paid := private.is_paid_crew(crew.id);
    crew_json := jsonb_build_object(
      'id', crew.id,
      'name', crew.name,
      'role', my_role,
      'seats', crew.seats,
      'members', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'userId', m.user_id,
                 'email', m.email,
                 'name', p.name,
                 'role', m.role,
                 'joinedAt', m.joined_at)
               order by m.role = 'member', m.joined_at, m.email)
        from public.crew_members m
        left join public.profiles p on p.id = m.user_id
        where m.crew_id = crew.id), '[]'::jsonb),
      'invites', case when my_role = 'owner' then coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', i.id,
                 'email', i.email,
                 'createdAt', i.created_at)
               order by i.created_at, i.email)
        from public.crew_invites i
        where i.crew_id = crew.id and i.status = 'pending'), '[]'::jsonb)
      else '[]'::jsonb end);
  end if;

  return jsonb_build_object(
    'plan', case when paid then 'crew' else 'free' end,
    'sharesLeft', greatest(0, 3 - private.counted_sends(me)),
    'sharesPerMonth', 3,
    'crew', crew_json,
    'invitesToMe', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', i.id,
               'crewName', c.name,
               'captainEmail', cm.email,
               'captainName', p.name,
               'createdAt', i.created_at)
             order by i.created_at, i.id)
      from public.crew_invites i
      join public.crews c on c.id = i.crew_id
      left join public.crew_members cm on cm.crew_id = c.id and cm.user_id = c.owner_id
      left join public.profiles p on p.id = c.owner_id
      where my_email is not null and i.email = my_email and i.status = 'pending'), '[]'::jsonb));
end;
$$;

revoke all on function public.discard_failed_share(uuid) from public, anon;
revoke all on function public.my_plan() from public, anon;
grant execute on function public.discard_failed_share(uuid) to authenticated;
grant execute on function public.my_plan() to authenticated;
