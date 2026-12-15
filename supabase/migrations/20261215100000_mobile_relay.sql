-- Phone monitoring relay. The desktop (signed-in user) publishes a snapshot and
-- events here; a phone reads them and sends commands through the `mobile` Edge
-- Function, which uses the service role. Every row is scoped by owner and by
-- desktop_id. Pairing codes and device tokens are stored only as sha256 hex.
-- Nobody writes these tables directly: the desktop goes through the RPCs below,
-- the Edge Function through the service role.

-- ------------------------------------------------------------------ tables

create table public.mobile_pairings (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users (id) on delete cascade,
  desktop_id text not null,
  code_hash text not null unique,
  state text not null default 'pending'
    check (state in ('pending', 'claimed', 'approved', 'declined', 'expired')),
  device_name text,
  platform text,
  device_id uuid,
  token_delivered boolean not null default false,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index mobile_pairings_owner_idx on public.mobile_pairings (owner, desktop_id, state);

create table public.mobile_devices (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users (id) on delete cascade,
  desktop_id text not null,
  name text not null,
  platform text not null check (platform in ('android', 'ios')),
  token_hash text unique,
  push_token text,
  notify jsonb not null default '{"needsYou":true,"errors":true,"routine":false}'::jsonb,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index mobile_devices_owner_idx on public.mobile_devices (owner, desktop_id);

create table public.mobile_snapshots (
  owner uuid not null references auth.users (id) on delete cascade,
  desktop_id text not null,
  payload jsonb not null,
  published_at timestamptz not null default now(),
  primary key (owner, desktop_id)
);

create table public.mobile_events (
  id bigint generated always as identity primary key,
  owner uuid not null references auth.users (id) on delete cascade,
  desktop_id text not null,
  kind text not null check (kind in ('reply', 'needs-you', 'routine', 'error', 'task')),
  agent text,
  title text,
  body text,
  ref text,
  at timestamptz not null default now()
);
create index mobile_events_feed_idx on public.mobile_events (owner, desktop_id, at desc);

create table public.mobile_commands (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references auth.users (id) on delete cascade,
  desktop_id text not null,
  device_id uuid not null references public.mobile_devices (id) on delete cascade,
  op_id text not null,
  kind text not null,
  target text,
  expected jsonb,
  note text,
  state text not null default 'pending'
    check (state in ('pending', 'done', 'rejected', 'expired')),
  result text,
  created_at timestamptz not null default now(),
  applied_at timestamptz,
  unique (device_id, op_id)
);
create index mobile_commands_owner_idx on public.mobile_commands (owner, desktop_id, state);

-- ------------------------------------------------------------------ RLS and grants

alter table public.mobile_pairings enable row level security;
alter table public.mobile_devices enable row level security;
alter table public.mobile_snapshots enable row level security;
alter table public.mobile_events enable row level security;
alter table public.mobile_commands enable row level security;

revoke all on table public.mobile_pairings, public.mobile_devices, public.mobile_snapshots,
  public.mobile_events, public.mobile_commands from public, anon, authenticated;
grant select on table public.mobile_pairings, public.mobile_devices, public.mobile_snapshots,
  public.mobile_events, public.mobile_commands to authenticated;
-- the mobile Edge Function runs as service_role; state its table access instead of relying on defaults
grant select, insert, update, delete on table public.mobile_pairings, public.mobile_devices, public.mobile_snapshots,
  public.mobile_events, public.mobile_commands to service_role;

create policy mobile_pairings_select on public.mobile_pairings for select to authenticated
  using (owner = (select auth.uid()));
create policy mobile_devices_select on public.mobile_devices for select to authenticated
  using (owner = (select auth.uid()));
create policy mobile_snapshots_select on public.mobile_snapshots for select to authenticated
  using (owner = (select auth.uid()));
create policy mobile_events_select on public.mobile_events for select to authenticated
  using (owner = (select auth.uid()));
create policy mobile_commands_select on public.mobile_commands for select to authenticated
  using (owner = (select auth.uid()));

-- the desktop listens for a claimed pairing and for new commands
alter publication supabase_realtime add table public.mobile_pairings, public.mobile_commands;

-- ------------------------------------------------------------------ RPCs

create function public.mobile_pair_start(desktop_id text, code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  new_id uuid;
  new_expires timestamptz := now() + interval '5 minutes';
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '28000';
  end if;
  if coalesce(desktop_id, '') = '' or coalesce(code_hash, '') = '' then
    raise exception 'Missing desktop or code.' using errcode = '22023';
  end if;
  update public.mobile_pairings p set state = 'expired'
    where p.owner = uid and p.desktop_id = mobile_pair_start.desktop_id and p.state = 'pending';
  insert into public.mobile_pairings (owner, desktop_id, code_hash, expires_at)
    values (uid, mobile_pair_start.desktop_id, mobile_pair_start.code_hash, new_expires)
    returning public.mobile_pairings.id into new_id;
  return jsonb_build_object('id', new_id, 'expires_at', new_expires);
end;
$$;

create function public.mobile_pair_decide(id uuid, approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  pairing public.mobile_pairings;
  new_device uuid;
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '28000';
  end if;
  select * into pairing from public.mobile_pairings p
    where p.id = mobile_pair_decide.id and p.owner = uid and p.state = 'claimed'
      and now() <= p.expires_at + interval '5 minutes'
    for update;
  if not found then
    raise exception 'This pairing is no longer waiting.' using errcode = 'P0002';
  end if;
  if approve then
    insert into public.mobile_devices (owner, desktop_id, name, platform)
      values (uid, pairing.desktop_id, coalesce(pairing.device_name, 'Phone'), pairing.platform)
      returning public.mobile_devices.id into new_device;
    update public.mobile_pairings p set state = 'approved', device_id = new_device where p.id = pairing.id;
  else
    update public.mobile_pairings p set state = 'declined' where p.id = pairing.id;
  end if;
end;
$$;

create function public.mobile_publish(desktop_id text, payload jsonb, events jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '28000';
  end if;
  -- no live phone for this desktop: a late publish must not bring back what revoke deleted
  if not exists (
    select 1 from public.mobile_devices d
    where d.owner = uid and d.desktop_id = mobile_publish.desktop_id and d.revoked_at is null
  ) then
    return;
  end if;
  insert into public.mobile_snapshots (owner, desktop_id, payload, published_at)
    values (uid, mobile_publish.desktop_id, mobile_publish.payload, now())
    on conflict on constraint mobile_snapshots_pkey
    do update set payload = excluded.payload, published_at = excluded.published_at;
  if events is not null and jsonb_typeof(events) = 'array' then
    insert into public.mobile_events (owner, desktop_id, kind, agent, title, body, ref, at)
      select uid, mobile_publish.desktop_id, e.kind, e.agent, e.title, e.body, e.ref, coalesce(e.at, now())
      from jsonb_to_recordset(events)
        as e(kind text, agent text, title text, body text, ref text, at timestamptz);
  end if;
  delete from public.mobile_events x where x.owner = uid and x.at < now() - interval '14 days';
end;
$$;

create function public.mobile_command_finish(id uuid, state text, result text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '28000';
  end if;
  if state is null or state not in ('done', 'rejected', 'expired') then
    raise exception 'Unknown command state.' using errcode = '22023';
  end if;
  update public.mobile_commands c
    set state = mobile_command_finish.state, result = mobile_command_finish.result, applied_at = now()
    where c.id = mobile_command_finish.id and c.owner = uid and c.state = 'pending';
end;
$$;

create function public.mobile_devices_list(desktop_id text)
returns table (id uuid, name text, platform text, created_at timestamptz, last_seen_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '28000';
  end if;
  return query
    select d.id, d.name, d.platform, d.created_at, d.last_seen_at
    from public.mobile_devices d
    where d.owner = uid and d.desktop_id = mobile_devices_list.desktop_id and d.revoked_at is null
    order by d.created_at;
end;
$$;

-- One revoke for both paths (the desktop's Unpair and the phone's own unpair): in one transaction it
-- revokes the device, drops its push token, expires the commands it still had queued, and, when it
-- was the desktop's last live phone, deletes that desktop's snapshot and events.
create function public.mobile_device_revoke_core(id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  dev public.mobile_devices;
begin
  update public.mobile_devices d set revoked_at = now(), push_token = null
    where d.id = mobile_device_revoke_core.id and d.revoked_at is null
    returning * into dev;
  if not found then
    return;
  end if;
  update public.mobile_commands c set state = 'expired', result = 'Phone was unpaired', applied_at = now()
    where c.device_id = dev.id and c.state = 'pending';
  if not exists (
    select 1 from public.mobile_devices d
    where d.owner = dev.owner and d.desktop_id = dev.desktop_id and d.revoked_at is null
  ) then
    delete from public.mobile_snapshots s where s.owner = dev.owner and s.desktop_id = dev.desktop_id;
    delete from public.mobile_events e where e.owner = dev.owner and e.desktop_id = dev.desktop_id;
  end if;
end;
$$;

create function public.mobile_device_revoke(id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Sign in first.' using errcode = '28000';
  end if;
  if exists (select 1 from public.mobile_devices d where d.id = mobile_device_revoke.id and d.owner = uid) then
    perform public.mobile_device_revoke_core(mobile_device_revoke.id);
  end if;
end;
$$;

create function public.mobile_deliver_token(pairing_id uuid, token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  pairing public.mobile_pairings;
begin
  -- one transaction: the flip and the stored hash happen together or not at all
  select * into pairing from public.mobile_pairings p
    where p.id = mobile_deliver_token.pairing_id and p.state = 'approved' and p.token_delivered = false
      and exists (select 1 from public.mobile_devices d where d.id = p.device_id and d.token_hash is null)
    for update;
  if not found then
    return null;
  end if;
  update public.mobile_devices d set token_hash = mobile_deliver_token.token_hash where d.id = pairing.device_id;
  update public.mobile_pairings p set token_delivered = true where p.id = pairing.id;
  return jsonb_build_object('device_id', pairing.device_id, 'desktop_id', pairing.desktop_id);
end;
$$;

revoke all on function public.mobile_pair_start(text, text) from public, anon;
revoke all on function public.mobile_pair_decide(uuid, boolean) from public, anon;
revoke all on function public.mobile_publish(text, jsonb, jsonb) from public, anon;
revoke all on function public.mobile_command_finish(uuid, text, text) from public, anon;
revoke all on function public.mobile_devices_list(text) from public, anon;
revoke all on function public.mobile_device_revoke(uuid) from public, anon;
grant execute on function public.mobile_pair_start(text, text) to authenticated;
grant execute on function public.mobile_pair_decide(uuid, boolean) to authenticated;
grant execute on function public.mobile_publish(text, jsonb, jsonb) to authenticated;
grant execute on function public.mobile_command_finish(uuid, text, text) to authenticated;
grant execute on function public.mobile_devices_list(text) to authenticated;
grant execute on function public.mobile_device_revoke(uuid) to authenticated;
revoke all on function public.mobile_deliver_token(uuid, text) from public, anon, authenticated;
grant execute on function public.mobile_deliver_token(uuid, text) to service_role;
revoke all on function public.mobile_device_revoke_core(uuid) from public, anon, authenticated;
grant execute on function public.mobile_device_revoke_core(uuid) to service_role;
