-- Crew audit log: a server-recorded, append-only list of what happened in a crew.
-- Rows are written only by the security-definer triggers below, on the existing
-- crew tables, so every write path (RPC, service, future RPCs) is covered. Nobody
-- can edit or delete a row, the captain included; deleting the crew deletes them.
-- Events hold names, emails, field names and old -> new for seats and rules only,
-- never instructions, skill text or files. The captain of a paid crew reads them
-- through crew_activity().

-- ------------------------------------------------------------------ table

create table public.crew_events (
  id bigint generated always as identity primary key,
  crew_id uuid not null references public.crews (id) on delete cascade,
  at timestamptz not null default now(),
  -- null for a service or dashboard write; no foreign key, so it outlives the user
  actor_id uuid,
  -- a snapshot, so a crewmate who left still reads right
  actor_name text not null,
  kind text not null check (kind in (
    'crew_created', 'crew_renamed', 'seats_changed', 'rules_changed',
    'invite_sent', 'invite_revoked', 'invite_accepted', 'invite_declined',
    'member_left', 'member_removed',
    'agent_shared_with_crew', 'crew_agent_changed', 'crew_agent_stopped',
    'library_published', 'library_updated', 'library_removed',
    'agent_shared')),
  subject text,
  detail jsonb not null default '{}'::jsonb
    check (jsonb_typeof(detail) = 'object' and pg_column_size(detail) < 4096)
);

create index crew_events_crew_idx on public.crew_events (crew_id, id desc);
-- the captain's "one person" filter
create index crew_events_crew_actor_idx on public.crew_events (crew_id, actor_id, id desc);
-- the retention prune looks for old rows by crew and time
create index crew_events_crew_at_idx on public.crew_events (crew_id, at);
-- the crew agent coalesce lookup: newest event about one agent
create index crew_events_agent_idx on public.crew_events (crew_id, (detail ->> 'agent_id'), id desc)
  where detail ? 'agent_id';

alter table public.crew_events enable row level security;
revoke all on table public.crew_events from public, anon, authenticated;

-- ------------------------------------------------------------------ the one writer

-- Records one event for a crew: the actor lookup, the insert and the retention
-- prune (rows older than 400 days, at most 500 per write). Does nothing when the
-- crew is already gone (a cascade). Callers wrap it so a failure never blocks them.
create or replace function private.log_crew_event(crew uuid, kind text, subject text, detail jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  who text;
begin
  if not exists (select 1 from public.crews c where c.id = log_crew_event.crew) then
    return;
  end if;
  if me is null then
    who := 'Clowder';
  else
    who := coalesce(private.crew_agent_user_name(me), 'Someone');
  end if;
  insert into public.crew_events (crew_id, actor_id, actor_name, kind, subject, detail)
    values (log_crew_event.crew, me, who, log_crew_event.kind, log_crew_event.subject,
            coalesce(log_crew_event.detail, '{}'::jsonb));
  -- after the insert and in its own block, so a failing prune never loses the event
  begin
    delete from public.crew_events e
      where e.id in (
        select o.id from public.crew_events o
        where o.crew_id = log_crew_event.crew and o.at < now() - interval '400 days'
        order by o.id limit 500);
  exception when others then
    null;
  end;
end;
$$;
revoke all on function private.log_crew_event(uuid, text, text, jsonb) from public, anon, authenticated;

-- ------------------------------------------------------------------ triggers
-- Each body is one block: whatever goes wrong while logging is swallowed, so a
-- log failure can never fail the share, edit or rule change it describes.

-- crews: created, renamed, seats, rules
create or replace function private.crews_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  k text;
  from_rules jsonb := '{}'::jsonb;
  to_rules jsonb := '{}'::jsonb;
  old_v jsonb;
  new_v jsonb;
begin
  begin
    if tg_op = 'INSERT' then
      perform private.log_crew_event(new.id, 'crew_created', new.name, '{}'::jsonb);
      return null;
    end if;
    if new.name is distinct from old.name then
      perform private.log_crew_event(new.id, 'crew_renamed', null,
        jsonb_build_object('from', old.name, 'to', new.name));
    end if;
    if new.seats is distinct from old.seats then
      perform private.log_crew_event(new.id, 'seats_changed', null,
        jsonb_build_object('from', old.seats, 'to', new.seats));
    end if;
    if new.rules is distinct from old.rules then
      for k in
        select e.key from jsonb_each(old.rules) e
        union
        select e.key from jsonb_each(new.rules) e
      loop
        -- an unset rule reads as its default
        old_v := coalesce(old.rules -> k, case k
          when 'share_outside' then 'true'::jsonb
          when 'share_agents' then '"anyone"'::jsonb
          when 'edit_agents' then '"anyone"'::jsonb
          when 'publish_library' then '"anyone"'::jsonb
          else 'null'::jsonb end);
        new_v := coalesce(new.rules -> k, case k
          when 'share_outside' then 'true'::jsonb
          when 'share_agents' then '"anyone"'::jsonb
          when 'edit_agents' then '"anyone"'::jsonb
          when 'publish_library' then '"anyone"'::jsonb
          else 'null'::jsonb end);
        if old_v is distinct from new_v then
          from_rules := from_rules || jsonb_build_object(k, old_v);
          to_rules := to_rules || jsonb_build_object(k, new_v);
        end if;
      end loop;
      if to_rules <> '{}'::jsonb then
        perform private.log_crew_event(new.id, 'rules_changed', null,
          jsonb_build_object('from', from_rules, 'to', to_rules));
      end if;
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;
revoke all on function private.crews_audit() from public, anon, authenticated;

create trigger crews_audit_insert after insert on public.crews
  for each row execute function private.crews_audit();
create trigger crews_audit_update after update on public.crews
  for each row when (old.name is distinct from new.name
    or old.seats is distinct from new.seats
    or old.rules is distinct from new.rules)
  execute function private.crews_audit();

-- crew_invites: sent, then revoked / accepted / declined
create or replace function private.crew_invites_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if tg_op = 'INSERT' then
      if new.status = 'pending' then
        perform private.log_crew_event(new.crew_id, 'invite_sent', new.email, '{}'::jsonb);
      end if;
    elsif old.status = 'pending' and new.status <> 'pending' then
      perform private.log_crew_event(new.crew_id, 'invite_' || new.status, new.email, '{}'::jsonb);
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;
revoke all on function private.crew_invites_audit() from public, anon, authenticated;

create trigger crew_invites_audit_insert after insert on public.crew_invites
  for each row execute function private.crew_invites_audit();
create trigger crew_invites_audit_update after update of status on public.crew_invites
  for each row when (old.status is distinct from new.status)
  execute function private.crew_invites_audit();

-- crew_members: left (the member did it) or removed (anyone else, or the service)
create or replace function private.crew_members_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.log_crew_event(old.crew_id,
      case when (select auth.uid()) = old.user_id then 'member_left' else 'member_removed' end,
      old.email, '{}'::jsonb);
  exception when others then
    null;
  end;
  return null;
end;
$$;
revoke all on function private.crew_members_audit() from public, anon, authenticated;

create trigger crew_members_audit_delete after delete on public.crew_members
  for each row execute function private.crew_members_audit();

-- crew_agents: shared with the crew, changed (coalesced), stopped
create or replace function private.crew_agents_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  fields jsonb;
  prev public.crew_events%rowtype;
begin
  begin
    if tg_op = 'INSERT' then
      perform private.log_crew_event(new.crew_id, 'agent_shared_with_crew', new.setup ->> 'name',
        jsonb_build_object('agent_id', new.id));
      return null;
    end if;

    if new.setup is distinct from old.setup then
      -- top-level names of the setup paths whose values differ ("skills.abc" -> "skills")
      select coalesce(jsonb_agg(d.f order by d.f), '[]'::jsonb) into fields
      from (
        select distinct split_part(k.key, '.', 1) as f
        from (
          select e.key from jsonb_each(old.setup) e
          union
          select e.key from jsonb_each(new.setup) e
        ) k
        where old.setup -> k.key is distinct from new.setup -> k.key
      ) d;

      -- The newest event about this agent. When it is this person's own change
      -- from the last 10 minutes, fold this edit into it: the old row is replaced
      -- by a new one with the merged fields, so id order always matches at order.
      select e.* into prev from public.crew_events e
        where e.crew_id = new.crew_id and e.detail ? 'agent_id' and e.detail ->> 'agent_id' = new.id::text
        order by e.id desc limit 1;
      if found and prev.kind = 'crew_agent_changed'
         and prev.actor_id is not distinct from me
         and prev.at > now() - interval '10 minutes' then
        delete from public.crew_events e where e.id = prev.id;
        perform private.log_crew_event(new.crew_id, 'crew_agent_changed', new.setup ->> 'name',
          prev.detail || jsonb_build_object('fields', (
            select coalesce(jsonb_agg(distinct m.f order by m.f), '[]'::jsonb)
            from jsonb_array_elements_text(coalesce(prev.detail -> 'fields', '[]'::jsonb) || fields) as m(f))));
      else
        perform private.log_crew_event(new.crew_id, 'crew_agent_changed', new.setup ->> 'name',
          jsonb_build_object('agent_id', new.id, 'fields', fields));
      end if;
    end if;

    if old.deleted_at is null and new.deleted_at is not null then
      perform private.log_crew_event(new.crew_id, 'crew_agent_stopped', new.setup ->> 'name',
        jsonb_build_object('agent_id', new.id));
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;
revoke all on function private.crew_agents_audit() from public, anon, authenticated;

create trigger crew_agents_audit_insert after insert on public.crew_agents
  for each row execute function private.crew_agents_audit();
create trigger crew_agents_audit_update after update on public.crew_agents
  for each row when (old.setup is distinct from new.setup
    or (old.deleted_at is null and new.deleted_at is not null))
  execute function private.crew_agents_audit();

-- crew_library: published (0 -> 1), updated (version goes up), removed
create or replace function private.crew_library_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if tg_op = 'DELETE' then
      -- an upload that never finished was never on the shelf
      if old.version >= 1 then
        perform private.log_crew_event(old.crew_id, 'library_removed', old.agent_name, '{}'::jsonb);
      end if;
    elsif old.version = 0 and new.version >= 1 then
      perform private.log_crew_event(new.crew_id, 'library_published', new.agent_name, '{}'::jsonb);
    elsif old.version >= 1 and new.version > old.version then
      perform private.log_crew_event(new.crew_id, 'library_updated', new.agent_name, '{}'::jsonb);
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;
revoke all on function private.crew_library_audit() from public, anon, authenticated;

create trigger crew_library_audit_update after update of version on public.crew_library
  for each row when (new.version > old.version)
  execute function private.crew_library_audit();
create trigger crew_library_audit_delete after delete on public.crew_library
  for each row execute function private.crew_library_audit();

-- agent_shares: a member of a paid crew shares an agent (to a crewmate or outside
-- the crew). A lapsed crew's captain can't read the log, so nothing is recorded.
create or replace function private.agent_shares_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_crew uuid;
begin
  begin
    select m.crew_id into member_crew from public.crew_members m where m.user_id = new.owner_id;
    if member_crew is not null and private.is_paid_crew(member_crew) then
      perform private.log_crew_event(member_crew, 'agent_shared', new.agent_name,
        jsonb_build_object('to', new.recipient_email,
                           'crewmate', private.crewmates(new.owner_id, new.recipient_email)));
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;
revoke all on function private.agent_shares_audit() from public, anon, authenticated;

create trigger agent_shares_audit_insert after insert on public.agent_shares
  for each row execute function private.agent_shares_audit();

-- ------------------------------------------------------------------ read RPC

-- The captain of a paid crew reads the log, newest first. Page with `before`
-- (the smallest id seen so far); `member` filters to one person's events.
create or replace function public.crew_activity(
  before bigint default null,
  member uuid default null,
  page int default 50)
returns table (
  id bigint,
  at timestamptz,
  actor_id uuid,
  actor_name text,
  kind text,
  subject text,
  detail jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid;
  lim int := least(greatest(coalesce(crew_activity.page, 50), 1), 100);
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select c.id into crew from public.crews c where c.owner_id = me;
  if crew is null then
    raise exception 'Only the captain can see crew activity.' using errcode = '42501';
  end if;
  if not private.is_paid_crew(crew) then
    raise exception 'Crew activity is only for crews on the Crew plan.' using errcode = '42501';
  end if;
  return query
    select e.id, e.at, e.actor_id, e.actor_name, e.kind, e.subject, e.detail
    from public.crew_events e
    where e.crew_id = crew
      and (crew_activity.before is null or e.id < crew_activity.before)
      and (crew_activity.member is null or e.actor_id = crew_activity.member)
      -- the retention window, even before the prune has caught up
      and e.at > now() - interval '400 days'
    order by e.id desc
    limit lim;
end;
$$;
revoke all on function public.crew_activity(bigint, uuid, int) from public, anon;
grant execute on function public.crew_activity(bigint, uuid, int) to authenticated;
