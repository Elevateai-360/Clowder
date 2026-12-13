-- Hosted credits: Clowder grants a crew a pool of credits by hand, and each crewmate
-- runs agents on their own capped OpenRouter key. This migration holds the grants,
-- the per-member key records, a per-crew sync lease, and the service-role-only RPCs
-- the `credits` Edge Function uses. Clients never read or write any of it.

-- ------------------------------------------------------------------ audit kind

-- crew_events.kind gains 'credits_added' (the inline check from the crew audit
-- migration is named crew_events_kind_check).
alter table public.crew_events drop constraint crew_events_kind_check;
alter table public.crew_events add constraint crew_events_kind_check check (kind in (
  'crew_created', 'crew_renamed', 'seats_changed', 'rules_changed',
  'invite_sent', 'invite_revoked', 'invite_accepted', 'invite_declined',
  'member_left', 'member_removed',
  'agent_shared_with_crew', 'crew_agent_changed', 'crew_agent_stopped',
  'library_published', 'library_updated', 'library_removed',
  'agent_shared', 'credits_added'));

-- ------------------------------------------------------------------ tables

-- One row per hand-added grant, in integer US cents at our price. granted_by is who
-- added it (free text: an admin's name or email), for our records only.
create table public.crew_credit_grants (
  id bigint generated always as identity primary key,
  crew_id uuid not null references public.crews (id) on delete cascade,
  cents int not null check (cents > 0),
  note text,
  granted_by text,
  at timestamptz not null default now()
);
create index crew_credit_grants_crew_idx on public.crew_credit_grants (crew_id);

alter table public.crew_credit_grants enable row level security;
revoke all on table public.crew_credit_grants from public, anon, authenticated;

-- One OpenRouter key per member. The secret never leaves the service role and the
-- member's own `credits_state` call. No foreign keys on purpose: deleting a crew or
-- an account must leave the row behind as a tombstone, so the live key at OpenRouter
-- can still be found and disabled (see credits_orphan_keys).
create table private.crew_credit_keys (
  crew_id uuid not null,
  user_id uuid not null,
  key_hash text not null unique,
  key_secret text not null,
  disabled boolean not null default false,
  month text,
  month_start_usage numeric not null default 0,
  primary key (crew_id, user_id)
);
revoke all on table private.crew_credit_keys from public, anon, authenticated;

-- A crew syncs one at a time: a row here is the lease.
create table private.crew_credit_sync (
  crew_id uuid primary key references public.crews (id) on delete cascade,
  lease_until timestamptz,
  token uuid
);
revoke all on table private.crew_credit_sync from public, anon, authenticated;

-- ------------------------------------------------------------------ grants

-- Admins call this from the dashboard (SQL editor); it is granted to nobody.
create or replace function private.add_crew_credits(crew uuid, cents int, note text default null, granted_by text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id bigint;
begin
  insert into public.crew_credit_grants (crew_id, cents, note, granted_by)
    values (add_crew_credits.crew, add_crew_credits.cents, add_crew_credits.note, add_crew_credits.granted_by)
    returning id into new_id;
  return new_id;
end;
$$;
revoke all on function private.add_crew_credits(uuid, int, text, text) from public, anon, authenticated;

-- A grant is recorded in the crew's log, whoever inserted it. Logging never blocks it.
create or replace function private.crew_credit_grants_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.log_crew_event(new.crew_id, 'credits_added', null,
      jsonb_build_object('cents', new.cents));
  exception when others then
    null;
  end;
  return null;
end;
$$;
revoke all on function private.crew_credit_grants_audit() from public, anon, authenticated;

create trigger crew_credit_grants_audit_insert after insert on public.crew_credit_grants
  for each row execute function private.crew_credit_grants_audit();

-- ------------------------------------------------------------------ service RPCs

-- Everything the function needs to know about uid's crew in one call.
-- my_key_secret is uid's own secret only, never another member's.
create or replace function public.credits_state(uid uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m public.crew_members%rowtype;
begin
  select * into m from public.crew_members cm where cm.user_id = credits_state.uid;
  if not found then
    return jsonb_build_object('crew_id', null);
  end if;
  return jsonb_build_object(
    'crew_id', m.crew_id,
    'paid', private.is_paid_crew(m.crew_id),
    'role', m.role,
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', cm.user_id,
               'name', private.crew_agent_user_name(cm.user_id),
               'email', cm.email)
             order by cm.role = 'member', cm.joined_at, cm.email)
      from public.crew_members cm where cm.crew_id = m.crew_id), '[]'::jsonb),
    'granted_cents', coalesce((
      select sum(g.cents)::bigint from public.crew_credit_grants g where g.crew_id = m.crew_id), 0),
    'keys', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', k.user_id,
               'key_hash', k.key_hash,
               'disabled', k.disabled,
               'month', k.month,
               'month_start_usage', k.month_start_usage)
             order by k.user_id)
      from private.crew_credit_keys k where k.crew_id = m.crew_id), '[]'::jsonb),
    'my_key_secret', (
      select k.key_secret from private.crew_credit_keys k
      where k.crew_id = m.crew_id and k.user_id = credits_state.uid));
end;
$$;

-- Saves a member's key (new, or a replacement); saving re-enables it.
create or replace function public.credits_save_key(
  crew uuid, uid uuid, hash text, secret text, month text, month_start_usage numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.crew_members cm
                 where cm.crew_id = credits_save_key.crew and cm.user_id = credits_save_key.uid) then
    raise exception 'That person is not in this crew.' using errcode = '42501';
  end if;
  insert into private.crew_credit_keys as k
      (crew_id, user_id, key_hash, key_secret, disabled, month, month_start_usage)
    values (credits_save_key.crew, credits_save_key.uid, credits_save_key.hash, credits_save_key.secret,
            false, credits_save_key.month, coalesce(credits_save_key.month_start_usage, 0))
    on conflict (crew_id, user_id) do update set
      key_hash = excluded.key_hash,
      key_secret = excluded.key_secret,
      disabled = false,
      month = excluded.month,
      month_start_usage = excluded.month_start_usage;
end;
$$;

create or replace function public.credits_set_disabled(crew uuid, uid uuid, disabled boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.crew_credit_keys k set disabled = credits_set_disabled.disabled
  where k.crew_id = credits_set_disabled.crew and k.user_id = credits_set_disabled.uid
$$;

create or replace function public.credits_set_month(crew uuid, uid uuid, month text, start_usage numeric)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.crew_credit_keys k
  set month = credits_set_month.month, month_start_usage = coalesce(credits_set_month.start_usage, 0)
  where k.crew_id = credits_set_month.crew and k.user_id = credits_set_month.uid
$$;

-- Returns a token when no one holds the lease (or it has expired); the caller then
-- holds it for `seconds`. Null when it is held. One statement, so two callers can
-- never both win.
create or replace function public.credits_take_lease(crew uuid, seconds int default 20)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  got uuid;
begin
  insert into private.crew_credit_sync as s (crew_id, lease_until, token)
    values (credits_take_lease.crew,
            now() + make_interval(secs => least(greatest(coalesce(credits_take_lease.seconds, 20), 1), 120)),
            gen_random_uuid())
    on conflict (crew_id) do update set lease_until = excluded.lease_until, token = excluded.token
      where s.lease_until is null or s.lease_until <= now()
    returning s.token into got;
  return got;
end;
$$;

-- Releases only the lease the token belongs to, so a slow caller whose lease already
-- expired can't free a newer holder's.
create or replace function public.credits_release_lease(crew uuid, token uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.crew_credit_sync s set lease_until = null, token = null
  where s.crew_id = credits_release_lease.crew and s.token = credits_release_lease.token
$$;

-- Live keys nobody can reach any more: the crew is gone or lapsed, or the person
-- left it (or their account is gone). The function disables them at OpenRouter and
-- marks them with credits_set_disabled.
create or replace function public.credits_orphan_keys(max int default 20)
returns table (crew_id uuid, user_id uuid, key_hash text)
language sql
stable
security definer
set search_path = ''
as $$
  select k.crew_id, k.user_id, k.key_hash
  from private.crew_credit_keys k
  where not k.disabled
    and (not exists (select 1 from public.crews c where c.id = k.crew_id and c.seats >= 2)
         or not exists (select 1 from public.crew_members m
                        where m.crew_id = k.crew_id and m.user_id = k.user_id))
  order by k.crew_id, k.user_id
  limit least(greatest(coalesce(credits_orphan_keys.max, 20), 1), 200)
$$;

revoke all on function public.credits_state(uuid) from public, anon, authenticated;
revoke all on function public.credits_save_key(uuid, uuid, text, text, text, numeric) from public, anon, authenticated;
revoke all on function public.credits_set_disabled(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.credits_set_month(uuid, uuid, text, numeric) from public, anon, authenticated;
revoke all on function public.credits_take_lease(uuid, int) from public, anon, authenticated;
revoke all on function public.credits_release_lease(uuid, uuid) from public, anon, authenticated;
grant execute on function public.credits_state(uuid) to service_role;
grant execute on function public.credits_save_key(uuid, uuid, text, text, text, numeric) to service_role;
grant execute on function public.credits_set_disabled(uuid, uuid, boolean) to service_role;
grant execute on function public.credits_set_month(uuid, uuid, text, numeric) to service_role;
grant execute on function public.credits_take_lease(uuid, int) to service_role;
grant execute on function public.credits_release_lease(uuid, uuid) to service_role;
revoke all on function public.credits_orphan_keys(int) from public, anon, authenticated;
grant execute on function public.credits_orphan_keys(int) to service_role;
