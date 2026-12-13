-- Payments (Paddle): the Crew plan subscription, paid credit grants, refunds and
-- personal credits. Paddle never talks to the database directly: the `billing` and
-- `paddle-webhook` Edge Functions call the service-role-only RPCs below. Clients
-- read only their own crew's subscription row and their own personal grants.

-- ------------------------------------------------------------------ audit kinds

-- crew_events.kind gains plan_started, plan_ended and credits_refunded. Rows made
-- by Paddle have a null actor and read as Clowder; seat changes from Paddle use the
-- existing seats_changed (the crews trigger logs them).
alter table public.crew_events drop constraint crew_events_kind_check;
alter table public.crew_events add constraint crew_events_kind_check check (kind in (
  'crew_created', 'crew_renamed', 'seats_changed', 'rules_changed',
  'invite_sent', 'invite_revoked', 'invite_accepted', 'invite_declined',
  'member_left', 'member_removed',
  'agent_shared_with_crew', 'crew_agent_changed', 'crew_agent_stopped',
  'library_published', 'library_updated', 'library_removed',
  'agent_shared', 'credits_added',
  'plan_started', 'plan_ended', 'credits_refunded'));

-- ------------------------------------------------------------------ tables

-- One row per crew with a Paddle subscription. Written only by paddle_subscription.
-- last_occurred_at is the time of the newest event applied, so an older event
-- arriving late never overwrites a newer state.
create table public.crew_subscriptions (
  crew_id uuid primary key references public.crews (id) on delete cascade,
  paddle_subscription_id text not null unique,
  paddle_customer_id text,
  status text not null,
  seats int not null,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  last_occurred_at timestamptz not null,
  updated_at timestamptz not null default now()
);

alter table public.crew_subscriptions enable row level security;
revoke all on table public.crew_subscriptions from public, anon, authenticated;
grant select on table public.crew_subscriptions to authenticated;

-- The caller's crew id, for the policy below.
grant execute on function private.my_crew_id() to authenticated;

create policy "crew subscriptions: crewmates read"
  on public.crew_subscriptions for select
  to authenticated
  using (crew_id = (select private.my_crew_id()));

-- A person's own credits, in integer US cents at our price: bought with "my credits"
-- or added by hand. A refund is a negative row with its Paddle adjustment id.
create table public.user_credit_grants (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  cents int not null,
  note text,
  granted_by text,
  at timestamptz not null default now(),
  paddle_transaction_id text,
  paddle_adjustment_id text unique,
  constraint user_credit_grants_cents_check
    check (cents > 0 or (cents < 0 and paddle_adjustment_id is not null))
);
create index user_credit_grants_user_idx on public.user_credit_grants (user_id);
-- one payment is credited once
create unique index user_credit_grants_txn_idx on public.user_credit_grants (paddle_transaction_id)
  where cents > 0;

alter table public.user_credit_grants enable row level security;
revoke all on table public.user_credit_grants from public, anon, authenticated;
grant select on table public.user_credit_grants to authenticated;

create policy "user credit grants: read own"
  on public.user_credit_grants for select
  to authenticated
  using (user_id = (select auth.uid()));

-- Crew grants take the same Paddle columns and the same sign rule.
alter table public.crew_credit_grants
  add column paddle_transaction_id text,
  add column paddle_adjustment_id text unique;
alter table public.crew_credit_grants drop constraint crew_credit_grants_cents_check;
alter table public.crew_credit_grants add constraint crew_credit_grants_cents_check
  check (cents > 0 or (cents < 0 and paddle_adjustment_id is not null));
create unique index crew_credit_grants_txn_idx on public.crew_credit_grants (paddle_transaction_id)
  where cents > 0;

-- A person's one OpenRouter key. No foreign key on purpose: it is a tombstone, like
-- the crew keys, so a live key can still be found and disabled after an account goes.
create table private.user_credit_keys (
  user_id uuid primary key,
  key_hash text not null unique,
  key_secret text not null,
  disabled boolean not null default false,
  month text,
  month_start_usage numeric not null default 0
);
revoke all on table private.user_credit_keys from public, anon, authenticated;

-- A person syncs one request at a time: a row here is the lease.
create table private.user_credit_sync (
  user_id uuid primary key,
  lease_until timestamptz,
  token uuid
);
revoke all on table private.user_credit_sync from public, anon, authenticated;

create table private.paddle_customers (
  user_id uuid primary key,
  paddle_customer_id text not null
);
revoke all on table private.paddle_customers from public, anon, authenticated;

-- What the `billing` function opened a checkout for, so a payment missed by the
-- webhook can be found and applied later (applied_at stays null until it is).
create table private.paddle_checkouts (
  paddle_transaction_id text primary key,
  kind text not null check (kind in ('crew_plan', 'crew_credits', 'my_credits')),
  user_id uuid not null,
  crew_id uuid,
  pack int,
  seats int,
  created_at timestamptz not null default now(),
  applied_at timestamptz
);
create index paddle_checkouts_user_idx on private.paddle_checkouts (user_id, created_at);
revoke all on table private.paddle_checkouts from public, anon, authenticated;

-- Webhook events already fully applied.
create table private.paddle_events (
  event_id text primary key,
  at timestamptz not null default now()
);
revoke all on table private.paddle_events from public, anon, authenticated;

-- ------------------------------------------------------------------ hand grants

-- Admins call this from the dashboard (SQL editor); it is granted to nobody.
create or replace function private.add_user_credits(uid uuid, cents int, note text default null, granted_by text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id bigint;
begin
  insert into public.user_credit_grants (user_id, cents, note, granted_by)
    values (add_user_credits.uid, add_user_credits.cents, add_user_credits.note, add_user_credits.granted_by)
    returning id into new_id;
  return new_id;
end;
$$;
revoke all on function private.add_user_credits(uuid, int, text, text) from public, anon, authenticated;

-- A grant is recorded in the crew's log, whoever inserted it; paid ones say so.
-- Refund rows (negative) are logged as credits_refunded by paddle_refund instead.
-- Logging never blocks the grant.
create or replace function private.crew_credit_grants_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if new.cents > 0 then
      perform private.log_crew_event(new.crew_id, 'credits_added', null,
        case when new.paddle_transaction_id is not null
          then jsonb_build_object('cents', new.cents, 'source', 'paddle')
          else jsonb_build_object('cents', new.cents) end);
    end if;
  exception when others then
    null;
  end;
  return null;
end;
$$;

-- ------------------------------------------------------------------ delete_crew

-- As before, but a crew with a live subscription can't be deleted: the captain
-- cancels in Paddle first, so nobody keeps paying for a crew that is gone.
create or replace function public.delete_crew()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.crew_subscriptions s
    join public.crews c on c.id = s.crew_id
    where c.owner_id = (select auth.uid()) and s.status <> 'canceled') then
    raise exception 'Cancel the Crew plan in Manage billing first. You can delete the crew once it ends.'
      using errcode = '42501';
  end if;
  delete from public.crews c where c.owner_id = (select auth.uid());
  if not found then
    raise exception 'Only the captain can delete the crew.' using errcode = '42501';
  end if;
end;
$$;

-- ------------------------------------------------------------------ my_plan

-- From crew_rules, plus own_credits at the top and billing / comped inside crew.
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
  sub public.crew_subscriptions%rowtype;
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
    select s.* into sub from public.crew_subscriptions s where s.crew_id = crew.id;
    crew_json := jsonb_build_object(
      'id', crew.id,
      'name', crew.name,
      'role', my_role,
      'seats', crew.seats,
      'billing', case when sub.crew_id is null then null else jsonb_build_object(
        'status', sub.status,
        'seats', sub.seats,
        'current_period_end', sub.current_period_end,
        'cancel_at_period_end', sub.cancel_at_period_end) end,
      'comped', crew.seats >= 2 and sub.crew_id is null,
      'rules', private.crew_rules(crew.id),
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
    'own_credits', exists (select 1 from public.user_credit_grants g where g.user_id = me and g.cents > 0),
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

-- ------------------------------------------------------------------ service RPCs: billing

-- What the billing function needs to know about uid's crew, in one call.
create or replace function public.billing_state(uid uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  m public.crew_members%rowtype;
  c public.crews%rowtype;
  s public.crew_subscriptions%rowtype;
  customer text;
begin
  select pc.paddle_customer_id into customer from private.paddle_customers pc where pc.user_id = billing_state.uid;
  select * into m from public.crew_members cm where cm.user_id = billing_state.uid;
  if not found then
    return jsonb_build_object('crew_id', null, 'paddle_customer_id', customer);
  end if;
  select * into c from public.crews cr where cr.id = m.crew_id;
  select * into s from public.crew_subscriptions cs where cs.crew_id = m.crew_id;
  return jsonb_build_object(
    'crew_id', m.crew_id,
    'role', m.role,
    'seats', c.seats,
    'members', (select count(*)::int from public.crew_members x where x.crew_id = m.crew_id),
    'subscription', case when s.crew_id is null then null else jsonb_build_object(
      'paddle_subscription_id', s.paddle_subscription_id,
      'status', s.status,
      'seats', s.seats) end,
    'comped', c.seats >= 2 and s.crew_id is null,
    'paddle_customer_id', customer);
end;
$$;

-- Remembers what a checkout was opened for. Recording the same transaction again
-- changes nothing.
create or replace function public.billing_record_checkout(txn text, kind text, uid uuid, crew uuid, pack int, seats int)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.paddle_checkouts (paddle_transaction_id, kind, user_id, crew_id, pack, seats)
    values (billing_record_checkout.txn, billing_record_checkout.kind, billing_record_checkout.uid,
            billing_record_checkout.crew, billing_record_checkout.pack, billing_record_checkout.seats)
    on conflict (paddle_transaction_id) do nothing
$$;

-- uid's checkouts from the last 30 days that were never applied (recovery).
create or replace function public.billing_unapplied(uid uuid)
returns setof private.paddle_checkouts
language sql
stable
security definer
set search_path = ''
as $$
  select * from private.paddle_checkouts k
  where k.user_id = billing_unapplied.uid
    and k.applied_at is null
    and k.created_at > now() - interval '30 days'
  order by k.created_at
$$;

create or replace function public.paddle_event_done(event_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.paddle_events e where e.event_id = paddle_event_done.event_id)
$$;

-- Called only after the event is fully applied.
create or replace function public.paddle_event_mark(event_id text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.paddle_events (event_id) values (paddle_event_mark.event_id)
    on conflict (event_id) do nothing
$$;

-- Credits one paid transaction, once, in one transaction. Returns where it went:
-- 'crew', 'user', 'duplicate' or 'no_target'. 'no_target' leaves the checkout
-- unapplied, so recovery can try again; every other outcome marks it applied.
create or replace function public.paddle_grant(txn text, kind text, uid uuid, crew uuid, cents int, customer text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  user_ok boolean;
  target text;
begin
  if paddle_grant.kind not in ('crew_plan', 'crew_credits', 'my_credits') then
    raise exception 'Unknown kind.' using errcode = '22023';
  end if;

  -- A plan payment needs no buyer: a renewal may arrive without custom_data, and the crew is
  -- found through the subscription. Credit packs still need a real user.
  user_ok := (paddle_grant.uid is null and paddle_grant.kind = 'crew_plan')
    or exists (select 1 from auth.users u where u.id = paddle_grant.uid);
  if user_ok and paddle_grant.uid is not null and paddle_grant.customer is not null then
    insert into private.paddle_customers as pc (user_id, paddle_customer_id)
      values (paddle_grant.uid, paddle_grant.customer)
      on conflict (user_id) do update set paddle_customer_id = excluded.paddle_customer_id;
  end if;

  if exists (select 1 from public.crew_credit_grants g where g.paddle_transaction_id = paddle_grant.txn and g.cents > 0)
     or exists (select 1 from public.user_credit_grants g where g.paddle_transaction_id = paddle_grant.txn and g.cents > 0) then
    update private.paddle_checkouts k set applied_at = now()
      where k.paddle_transaction_id = paddle_grant.txn and k.applied_at is null;
    return 'duplicate';
  end if;

  if not user_ok then
    return 'no_target';
  end if;

  if paddle_grant.kind = 'my_credits' then
    target := 'user';
  elsif exists (select 1 from public.crews c where c.id = paddle_grant.crew) then
    target := 'crew';
  elsif paddle_grant.kind = 'crew_credits' then
    target := 'user';
  else
    return 'no_target';
  end if;

  begin
    if target = 'crew' then
      insert into public.crew_credit_grants (crew_id, cents, note, granted_by, paddle_transaction_id)
        values (paddle_grant.crew, paddle_grant.cents, paddle_grant.kind, 'paddle', paddle_grant.txn);
    else
      insert into public.user_credit_grants (user_id, cents, note, granted_by, paddle_transaction_id)
        values (paddle_grant.uid, paddle_grant.cents, paddle_grant.kind, 'paddle', paddle_grant.txn);
    end if;
  exception when unique_violation then
    -- the webhook and recovery raced: the other one won
    update private.paddle_checkouts k set applied_at = now()
      where k.paddle_transaction_id = paddle_grant.txn and k.applied_at is null;
    return 'duplicate';
  end;

  update private.paddle_checkouts k set applied_at = now()
    where k.paddle_transaction_id = paddle_grant.txn and k.applied_at is null;
  return target;
end;
$$;

-- Applies a subscription event to a crew. Returns 'applied', 'stale' (not newer than
-- what we hold), 'conflict' (the crew is comped, or has another live subscription)
-- or 'no_crew'. `crew` may be null when a row for `sub` already exists. Seat changes
-- are logged by the crews trigger; this logs plan_started and plan_ended.
create or replace function public.paddle_subscription(
  sub text, crew uuid, customer text, status text, seats int,
  period_end timestamptz, cancel_at_period_end boolean, occurred_at timestamptz)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  cur public.crew_subscriptions%rowtype;
  cr public.crews%rowtype;
  target uuid;
  live boolean := paddle_subscription.status in ('active', 'trialing', 'past_due');
  ended boolean := paddle_subscription.status in ('canceled', 'paused');
  was_ended boolean;
  is_new boolean;
begin
  select s.* into cur from public.crew_subscriptions s where s.paddle_subscription_id = paddle_subscription.sub;
  target := case when found then cur.crew_id else paddle_subscription.crew end;
  if target is null then
    return 'no_crew';
  end if;

  -- one writer per crew from here on
  select c.* into cr from public.crews c where c.id = target for update;
  if not found then
    return 'no_crew';
  end if;

  -- read again under the lock
  select s.* into cur from public.crew_subscriptions s where s.paddle_subscription_id = paddle_subscription.sub;
  is_new := not found;

  if not is_new and paddle_subscription.occurred_at <= cur.last_occurred_at then
    return 'stale';
  end if;

  if is_new then
    if not exists (select 1 from public.crew_subscriptions s where s.crew_id = target) then
      if cr.seats >= 2 then
        return 'conflict'; -- comped by hand
      end if;
    elsif exists (select 1 from public.crew_subscriptions s where s.crew_id = target and s.status <> 'canceled') then
      return 'conflict'; -- another live subscription
    end if;
  end if;

  was_ended := not is_new and cur.status in ('canceled', 'paused');

  insert into public.crew_subscriptions as s
      (crew_id, paddle_subscription_id, paddle_customer_id, status, seats,
       current_period_end, cancel_at_period_end, last_occurred_at, updated_at)
    values (target, paddle_subscription.sub, paddle_subscription.customer, paddle_subscription.status,
            paddle_subscription.seats, paddle_subscription.period_end,
            coalesce(paddle_subscription.cancel_at_period_end, false), paddle_subscription.occurred_at, now())
    on conflict (crew_id) do update set
      paddle_subscription_id = excluded.paddle_subscription_id,
      paddle_customer_id = coalesce(excluded.paddle_customer_id, s.paddle_customer_id),
      status = excluded.status,
      seats = excluded.seats,
      current_period_end = excluded.current_period_end,
      cancel_at_period_end = excluded.cancel_at_period_end,
      last_occurred_at = excluded.last_occurred_at,
      updated_at = now();

  update public.crews c
    set seats = case when live then paddle_subscription.seats else 0 end
    where c.id = target;

  begin
    if is_new and live then
      perform private.log_crew_event(target, 'plan_started', null,
        jsonb_build_object('seats', paddle_subscription.seats));
    elsif ended and not was_ended then
      perform private.log_crew_event(target, 'plan_ended', null,
        jsonb_build_object('status', paddle_subscription.status));
    end if;
  exception when others then
    null;
  end;

  return 'applied';
end;
$$;

create or replace function public.paddle_crew_for_subscription(sub text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.crew_id from public.crew_subscriptions s where s.paddle_subscription_id = paddle_crew_for_subscription.sub
$$;

-- Where a transaction's positive grant went: {pool: 'crew'|'user', id, cents}, or null.
create or replace function public.paddle_grant_for_txn(txn text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select jsonb_build_object('pool', 'crew', 'id', g.crew_id, 'cents', g.cents)
       from public.crew_credit_grants g
       where g.paddle_transaction_id = paddle_grant_for_txn.txn and g.cents > 0),
    (select jsonb_build_object('pool', 'user', 'id', g.user_id, 'cents', g.cents)
       from public.user_credit_grants g
       where g.paddle_transaction_id = paddle_grant_for_txn.txn and g.cents > 0))
$$;

-- A pool's granted cents and its keys (never a secret), so the function can clamp them.
create or replace function public.paddle_pool(pool text, id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when paddle_pool.pool = 'crew' then jsonb_build_object(
      'granted_cents', coalesce((select sum(g.cents)::bigint from public.crew_credit_grants g
                                 where g.crew_id = paddle_pool.id), 0),
      'keys', coalesce((select jsonb_agg(jsonb_build_object(
                          'user_id', k.user_id, 'key_hash', k.key_hash, 'disabled', k.disabled)
                        order by k.user_id)
                        from private.crew_credit_keys k where k.crew_id = paddle_pool.id), '[]'::jsonb))
    else jsonb_build_object(
      'granted_cents', coalesce((select sum(g.cents)::bigint from public.user_credit_grants g
                                 where g.user_id = paddle_pool.id), 0),
      'keys', coalesce((select jsonb_agg(jsonb_build_object(
                          'user_id', k.user_id, 'key_hash', k.key_hash, 'disabled', k.disabled)
                        order by k.user_id)
                        from private.user_credit_keys k where k.user_id = paddle_pool.id), '[]'::jsonb))
    end
$$;

-- Removes `cents` from the pool that txn's grant went to (the caller has already
-- capped it to what is left). A repeated adjustment removes nothing. Returns the
-- cents removed.
create or replace function public.paddle_refund(adjustment text, txn text, cents int)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  crew_target uuid;
  user_target uuid;
  inserted int;
begin
  if coalesce(paddle_refund.cents, 0) <= 0 then
    return 0;
  end if;

  select g.crew_id into crew_target from public.crew_credit_grants g
    where g.paddle_transaction_id = paddle_refund.txn and g.cents > 0;
  if found then
    insert into public.crew_credit_grants (crew_id, cents, note, granted_by, paddle_adjustment_id)
      values (crew_target, -paddle_refund.cents, 'refund', 'paddle', paddle_refund.adjustment)
      on conflict (paddle_adjustment_id) do nothing;
    get diagnostics inserted = row_count;
    if inserted = 0 then
      return 0;
    end if;
    begin
      perform private.log_crew_event(crew_target, 'credits_refunded', null,
        jsonb_build_object('cents', paddle_refund.cents));
    exception when others then
      null;
    end;
    return paddle_refund.cents;
  end if;

  select g.user_id into user_target from public.user_credit_grants g
    where g.paddle_transaction_id = paddle_refund.txn and g.cents > 0;
  if found then
    insert into public.user_credit_grants (user_id, cents, note, granted_by, paddle_adjustment_id)
      values (user_target, -paddle_refund.cents, 'refund', 'paddle', paddle_refund.adjustment)
      on conflict (paddle_adjustment_id) do nothing;
    get diagnostics inserted = row_count;
    if inserted = 0 then
      return 0;
    end if;
    return paddle_refund.cents;
  end if;

  return 0;
end;
$$;

-- ------------------------------------------------------------------ service RPCs: personal credits

-- The same as the crew versions, for one person's own pool.
create or replace function public.user_credits_state(uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'granted_cents', coalesce((select sum(g.cents)::bigint from public.user_credit_grants g
                               where g.user_id = user_credits_state.uid), 0),
    'key', (select jsonb_build_object(
              'key_hash', k.key_hash,
              'disabled', k.disabled,
              'month', k.month,
              'month_start_usage', k.month_start_usage)
            from private.user_credit_keys k where k.user_id = user_credits_state.uid),
    'my_key_secret', (select k.key_secret from private.user_credit_keys k
                      where k.user_id = user_credits_state.uid))
$$;

-- Saves the person's key (new, or a replacement); saving re-enables it.
create or replace function public.user_credits_save_key(
  uid uuid, hash text, secret text, month text, month_start_usage numeric)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from auth.users u where u.id = user_credits_save_key.uid) then
    raise exception 'That person has no account.' using errcode = '42501';
  end if;
  insert into private.user_credit_keys as k
      (user_id, key_hash, key_secret, disabled, month, month_start_usage)
    values (user_credits_save_key.uid, user_credits_save_key.hash, user_credits_save_key.secret,
            false, user_credits_save_key.month, coalesce(user_credits_save_key.month_start_usage, 0))
    on conflict (user_id) do update set
      key_hash = excluded.key_hash,
      key_secret = excluded.key_secret,
      disabled = false,
      month = excluded.month,
      month_start_usage = excluded.month_start_usage;
end;
$$;

create or replace function public.user_credits_set_disabled(uid uuid, disabled boolean)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.user_credit_keys k set disabled = user_credits_set_disabled.disabled
  where k.user_id = user_credits_set_disabled.uid
$$;

create or replace function public.user_credits_set_month(uid uuid, month text, start_usage numeric)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.user_credit_keys k
  set month = user_credits_set_month.month, month_start_usage = coalesce(user_credits_set_month.start_usage, 0)
  where k.user_id = user_credits_set_month.uid
$$;

-- Returns a token when no one holds the lease (or it has expired); null when it is held.
create or replace function public.user_credits_take_lease(uid uuid, seconds int default 20)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  got uuid;
begin
  insert into private.user_credit_sync as s (user_id, lease_until, token)
    values (user_credits_take_lease.uid,
            now() + make_interval(secs => least(greatest(coalesce(user_credits_take_lease.seconds, 20), 1), 120)),
            gen_random_uuid())
    on conflict (user_id) do update set lease_until = excluded.lease_until, token = excluded.token
      where s.lease_until is null or s.lease_until <= now()
    returning s.token into got;
  return got;
end;
$$;

create or replace function public.user_credits_release_lease(uid uuid, token uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.user_credit_sync s set lease_until = null, token = null
  where s.user_id = user_credits_release_lease.uid and s.token = user_credits_release_lease.token
$$;

-- ------------------------------------------------------------------ privileges

revoke all on function public.billing_state(uuid) from public, anon, authenticated;
revoke all on function public.billing_record_checkout(text, text, uuid, uuid, int, int) from public, anon, authenticated;
revoke all on function public.billing_unapplied(uuid) from public, anon, authenticated;
revoke all on function public.paddle_event_done(text) from public, anon, authenticated;
revoke all on function public.paddle_event_mark(text) from public, anon, authenticated;
revoke all on function public.paddle_grant(text, text, uuid, uuid, int, text) from public, anon, authenticated;
revoke all on function public.paddle_subscription(text, uuid, text, text, int, timestamptz, boolean, timestamptz) from public, anon, authenticated;
revoke all on function public.paddle_crew_for_subscription(text) from public, anon, authenticated;
revoke all on function public.paddle_grant_for_txn(text) from public, anon, authenticated;
revoke all on function public.paddle_pool(text, uuid) from public, anon, authenticated;
revoke all on function public.paddle_refund(text, text, int) from public, anon, authenticated;
revoke all on function public.user_credits_state(uuid) from public, anon, authenticated;
revoke all on function public.user_credits_save_key(uuid, text, text, text, numeric) from public, anon, authenticated;
revoke all on function public.user_credits_set_disabled(uuid, boolean) from public, anon, authenticated;
revoke all on function public.user_credits_set_month(uuid, text, numeric) from public, anon, authenticated;
revoke all on function public.user_credits_take_lease(uuid, int) from public, anon, authenticated;
revoke all on function public.user_credits_release_lease(uuid, uuid) from public, anon, authenticated;
grant execute on function public.billing_state(uuid) to service_role;
grant execute on function public.billing_record_checkout(text, text, uuid, uuid, int, int) to service_role;
grant execute on function public.billing_unapplied(uuid) to service_role;
grant execute on function public.paddle_event_done(text) to service_role;
grant execute on function public.paddle_event_mark(text) to service_role;
grant execute on function public.paddle_grant(text, text, uuid, uuid, int, text) to service_role;
grant execute on function public.paddle_subscription(text, uuid, text, text, int, timestamptz, boolean, timestamptz) to service_role;
grant execute on function public.paddle_crew_for_subscription(text) to service_role;
grant execute on function public.paddle_grant_for_txn(text) to service_role;
grant execute on function public.paddle_pool(text, uuid) to service_role;
grant execute on function public.paddle_refund(text, text, int) to service_role;
grant execute on function public.user_credits_state(uuid) to service_role;
grant execute on function public.user_credits_save_key(uuid, text, text, text, numeric) to service_role;
grant execute on function public.user_credits_set_disabled(uuid, boolean) to service_role;
grant execute on function public.user_credits_set_month(uuid, text, numeric) to service_role;
grant execute on function public.user_credits_take_lease(uuid, int) to service_role;
grant execute on function public.user_credits_release_lease(uuid, uuid) to service_role;
