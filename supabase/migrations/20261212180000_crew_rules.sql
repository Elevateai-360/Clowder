-- Admin rules: the captain's rules for a Crew plan crew, stored on the crew and
-- enforced on the server. Rules apply only while the crew has 2+ seats; a lapsed
-- crew keeps them stored but is treated as if every rule were at its default.
-- The captain is never limited. Lessons and playbooks are never limited.

alter table public.crews add column rules jsonb not null default '{}'::jsonb
  check (jsonb_typeof(rules) = 'object');

-- The effective value of one rule as text: the stored one, else the default,
-- and always the default while the crew is not paid.
create or replace function private.crew_rule(crew uuid, key text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select c.rules ->> crew_rule.key from public.crews c
      where c.id = crew_rule.crew and c.seats >= 2),
    case crew_rule.key
      when 'share_agents' then 'anyone'
      when 'edit_agents' then 'anyone'
      when 'publish_library' then 'anyone'
      when 'share_outside' then 'true'
    end)
$$;
revoke all on function private.crew_rule(uuid, text) from public, anon, authenticated;

-- All four effective rules as json (share_outside as a boolean).
create or replace function private.crew_rules(crew uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'share_agents', private.crew_rule(crew_rules.crew, 'share_agents'),
    'edit_agents', private.crew_rule(crew_rules.crew, 'edit_agents'),
    'publish_library', private.crew_rule(crew_rules.crew, 'publish_library'),
    'share_outside', private.crew_rule(crew_rules.crew, 'share_outside') = 'true')
$$;
revoke all on function private.crew_rules(uuid) from public, anon, authenticated;

-- Captain only, while the crew is paid. Merges the given rules into the stored
-- ones and returns the full effective rules.
create or replace function public.set_crew_rules(rules jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  crew uuid;
  k text;
  val jsonb;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select c.id into crew from public.crews c where c.owner_id = me;
  if crew is null then
    raise exception 'Only the captain can change crew rules.' using errcode = '42501';
  end if;
  if not private.is_paid_crew(crew) then
    raise exception 'Crew rules are only for crews on the Crew plan.' using errcode = '42501';
  end if;
  if rules is null or jsonb_typeof(rules) <> 'object' then
    raise exception 'The rules must be an object.' using errcode = '22023';
  end if;
  for k, val in select e.key, e.value from jsonb_each(rules) e loop
    if not (
      (k = 'share_agents' and val in ('"anyone"', '"captain"'))
      or (k = 'edit_agents' and val in ('"anyone"', '"owner"'))
      or (k = 'publish_library' and val in ('"anyone"', '"captain"'))
      or (k = 'share_outside' and jsonb_typeof(val) = 'boolean')
    ) then
      raise exception 'Unknown crew rule or value: %.', k using errcode = '22023';
    end if;
  end loop;
  update public.crews c set rules = c.rules || set_crew_rules.rules where c.id = crew;
  return private.crew_rules(crew);
end;
$$;
revoke all on function public.set_crew_rules(jsonb) from public, anon;
grant execute on function public.set_crew_rules(jsonb) to authenticated;

create or replace function private.agent_shares_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  counted boolean;
  member_crew uuid;
begin
  if me is null or new.owner_id is distinct from me then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('send:' || me));
  -- Crew rule: some crews only let crewmates share with each other. The
  -- captain is never limited, and a lapsed crew (fewer than 2 seats) has no rules.
  select m.crew_id into member_crew from public.crew_members m where m.user_id = me and m.role = 'member';
  if member_crew is not null
     and private.crew_rule(member_crew, 'share_outside') = 'false'
     and not private.crewmates(me, new.recipient_email) then
    raise exception 'Your crew only allows sharing agents with crewmates.' using errcode = '42501';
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
  if (select private.crew_rule(crew, 'share_agents')) = 'captain'
     and not exists (select 1 from public.crews c where c.id = crew and c.owner_id = me) then
    raise exception 'Only the captain can share agents with this crew.' using errcode = '42501';
  end if;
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
  if (select private.crew_rule(crew, 'edit_agents')) = 'owner'
     and rec.created_by is distinct from me
     and not exists (select 1 from public.crews c where c.id = crew and c.owner_id = me) then
    raise exception 'Only whoever shared this agent, or the captain, can change it.' using errcode = '42501';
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
  if (select private.crew_rule(crew, 'publish_library')) = 'captain'
     and not exists (select 1 from public.crews c where c.id = crew and c.owner_id = me) then
    raise exception 'Only the captain can publish to the crew library.' using errcode = '42501';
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

revoke all on function private.agent_shares_before_insert() from public, anon, authenticated;
revoke all on function public.my_plan() from public, anon;
revoke all on function public.crew_agent_create(jsonb) from public, anon;
revoke all on function public.crew_agent_edit(uuid, jsonb, jsonb) from public, anon;
revoke all on function public.library_begin_publish(uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.my_plan() to authenticated;
grant execute on function public.crew_agent_create(jsonb) to authenticated;
grant execute on function public.crew_agent_edit(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.library_begin_publish(uuid, text, jsonb, bigint) to authenticated;
