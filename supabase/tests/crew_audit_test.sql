-- Crew audit log: crew_events, the triggers that fill it and crew_activity(). Run with `supabase test db`.
begin;
select plan(64);

-- cap  captain   m1 (named), m2  crewmates   out  outsider with no crew
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'cap@example.com', now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a2', 'm1@example.com',  now(), '{"full_name": "Mia One"}'),
  ('00000000-0000-0000-0000-0000000000a4', 'm2@example.com',  now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a3', 'out@example.com', now(), '{}');

-- ------------------------------------------------------------------ crew, seats, invites
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.crew', public.create_crew('Night shift')::text, true);
select lives_ok($$ select public.rename_crew('Night shift 2') $$, 'the captain renames the crew');
reset role;
-- a service write has no signed-in user
select set_config('request.jwt.claims', '{}', true);
update public.crews set seats = 5 where id = current_setting('t.crew')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.invite_crewmate('m1@example.com');
select public.invite_crewmate('m2@example.com');
select public.invite_crewmate('out@example.com');
select public.invite_crewmate('gone@example.com');
reset role;
select set_config('t.i_m1', (select id::text from public.crew_invites where email = 'm1@example.com'), true);
select set_config('t.i_m2', (select id::text from public.crew_invites where email = 'm2@example.com'), true);
select set_config('t.i_out', (select id::text from public.crew_invites where email = 'out@example.com'), true);
select set_config('t.i_gone', (select id::text from public.crew_invites where email = 'gone@example.com'), true);
set local role authenticated;
select public.revoke_crew_invite(current_setting('t.i_gone')::uuid);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select public.respond_crew_invite(current_setting('t.i_m1')::uuid, true);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a4')::text, true);
select public.respond_crew_invite(current_setting('t.i_m2')::uuid, true);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select public.respond_crew_invite(current_setting('t.i_out')::uuid, false);

-- ------------------------------------------------------------------ crew agents
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select set_config('t.agent', public.crew_agent_create('{"name":"Brody","instructions":"v1"}')::jsonb ->> 'id', true);
select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"skills.s1":{"title":"One"}}', '{}');
reset role;
select set_config('t.change1', (select id::text from public.crew_events
  where kind = 'crew_agent_changed' and actor_id = '00000000-0000-0000-0000-0000000000a2'), true);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"skills.s2":{"title":"Two"}}', '{}');
select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"thinking":"high"}', '{}');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"role":"scout"}', '{}');
select public.crew_agent_stop(current_setting('t.agent')::uuid);

-- ------------------------------------------------------------------ library
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select set_config('t.entry', (public.library_begin_publish(null, 'Researcher', '{}', 10)::jsonb ->> 'id'), true);
reset role;
insert into storage.objects (bucket_id, name)
  values ('crew-library', current_setting('t.crew') || '/' || current_setting('t.entry') || '/v1.json.gz');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select public.library_finish_publish(current_setting('t.entry')::uuid, 1);
select public.library_begin_publish(current_setting('t.entry')::uuid, 'Researcher 2', '{}', 10);
reset role;
insert into storage.objects (bucket_id, name)
  values ('crew-library', current_setting('t.crew') || '/' || current_setting('t.entry') || '/v2.json.gz');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select public.library_finish_publish(current_setting('t.entry')::uuid, 2);
select public.library_remove(current_setting('t.entry')::uuid);
-- an upload that never finished is removed: nothing worth logging
select set_config('t.unfinished', (public.library_begin_publish(null, 'Never finished', '{}', 10)::jsonb ->> 'id'), true);
select public.library_remove(current_setting('t.unfinished')::uuid);

-- ------------------------------------------------------------------ shares
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('out@example.com', 'Brody') $$,
  'a crewmate shares outside the crew');
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('m2@example.com', 'Brody') $$,
  'a crewmate shares with a crewmate');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('m1@example.com', 'Solo') $$,
  'someone with no crew still shares');

-- ------------------------------------------------------------------ rules and seats
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.set_crew_rules('{"publish_library":"captain","share_outside":false}');
select public.set_crew_rules('{"publish_library":"captain"}');
reset role;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
update public.crews set seats = 4 where id = current_setting('t.crew')::uuid;

-- a crewmate cannot read the log (checked while they are still in the crew)
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ select * from public.crew_activity() $$, '42501',
  'Only the captain can see crew activity.', 'a crewmate cannot read crew activity');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select throws_ok($$ select * from public.crew_activity() $$, '42501',
  'Only the captain can see crew activity.', 'someone with no crew cannot read crew activity');

-- ------------------------------------------------------------------ what was recorded (so far)
reset role;
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.crew')::uuid and kind = 'crew_created'
  and actor_id = '00000000-0000-0000-0000-0000000000c1' and actor_name = 'cap@example.com'), 1, 'crew_created by the captain');
select is((select detail from public.crew_events where kind = 'crew_renamed' and crew_id = current_setting('t.crew')::uuid),
  '{"from":"Night shift","to":"Night shift 2"}'::jsonb, 'crew_renamed holds from and to');
select is((select actor_name || '/' || coalesce(actor_id::text, 'none') || '/' || (detail ->> 'from') || '>' || (detail ->> 'to')
  from public.crew_events where kind = 'seats_changed' and crew_id = current_setting('t.crew')::uuid order by id limit 1),
  'Clowder/none/0>5', 'seats_changed by a service write reads as Clowder');
select is((select actor_name || '/' || (detail ->> 'from') || '>' || (detail ->> 'to')
  from public.crew_events where kind = 'seats_changed' and crew_id = current_setting('t.crew')::uuid order by id desc limit 1),
  'cap@example.com/5>4', 'seats_changed by the captain holds from and to');
select is((select array_agg(subject order by subject) from public.crew_events
  where kind = 'invite_sent' and crew_id = current_setting('t.crew')::uuid),
  array['gone@example.com', 'm1@example.com', 'm2@example.com', 'out@example.com'], 'invite_sent, one per email');
select is((select subject from public.crew_events where kind = 'invite_revoked' and crew_id = current_setting('t.crew')::uuid),
  'gone@example.com', 'invite_revoked');
select is((select array_agg(subject order by subject) from public.crew_events
  where kind = 'invite_accepted' and crew_id = current_setting('t.crew')::uuid),
  array['m1@example.com', 'm2@example.com'], 'invite_accepted');
select is((select actor_name from public.crew_events where kind = 'invite_accepted' and subject = 'm1@example.com'),
  'Mia One', 'the one who accepts is the actor');
select is((select subject from public.crew_events where kind = 'invite_declined' and crew_id = current_setting('t.crew')::uuid),
  'out@example.com', 'invite_declined');
select is((select subject || '/' || (detail ->> 'agent_id') || '/' || actor_name from public.crew_events
  where kind = 'agent_shared_with_crew' and crew_id = current_setting('t.crew')::uuid),
  'Brody/' || current_setting('t.agent') || '/Mia One', 'agent_shared_with_crew names the agent');
select is((select count(*)::int from public.crew_events where kind = 'crew_agent_changed' and crew_id = current_setting('t.crew')::uuid),
  2, 'three quick edits by one person and one by another make two rows');
select is((select detail -> 'fields' from public.crew_events
  where kind = 'crew_agent_changed' and actor_id = '00000000-0000-0000-0000-0000000000a2'),
  '["skills", "thinking"]'::jsonb, 'a burst of edits merges its top-level field names');
select ok((select id from public.crew_events
  where kind = 'crew_agent_changed' and actor_id = '00000000-0000-0000-0000-0000000000a2') > current_setting('t.change1')::bigint,
  'a merged edit is a new row, so id order matches time order');
select ok(not exists (select 1 from public.crew_events where id = current_setting('t.change1')::bigint),
  'and the row it replaced is gone');
select is((select detail ->> 'agent_id' from public.crew_events
  where kind = 'crew_agent_changed' and actor_id = '00000000-0000-0000-0000-0000000000a2'),
  current_setting('t.agent'), 'the changed row carries the agent id');
select is((select detail -> 'fields' from public.crew_events
  where kind = 'crew_agent_changed' and actor_id = '00000000-0000-0000-0000-0000000000c1'),
  '["role"]'::jsonb, 'the captain''s edit of the same agent is its own row');
select is((select subject from public.crew_events
  where kind = 'crew_agent_changed' and actor_id = '00000000-0000-0000-0000-0000000000c1'),
  'Brody', 'the changed row names the agent');
select is((select subject || '/' || actor_name from public.crew_events where kind = 'crew_agent_stopped'
  and crew_id = current_setting('t.crew')::uuid), 'Brody/cap@example.com', 'crew_agent_stopped');
select is((select subject from public.crew_events where kind = 'library_published' and crew_id = current_setting('t.crew')::uuid),
  'Researcher', 'library_published');
select is((select subject from public.crew_events where kind = 'library_updated' and crew_id = current_setting('t.crew')::uuid),
  'Researcher 2', 'library_updated');
select is((select array_agg(subject) from public.crew_events where kind = 'library_removed' and crew_id = current_setting('t.crew')::uuid),
  array['Researcher 2'], 'library_removed, and not for an upload that never finished');
select is((select detail from public.crew_events where kind = 'agent_shared' and subject = 'Brody'
  and detail ->> 'to' = 'out@example.com'), '{"to":"out@example.com","crewmate":false}'::jsonb, 'an outside share');
select is((select detail from public.crew_events where kind = 'agent_shared' and subject = 'Brody'
  and detail ->> 'to' = 'm2@example.com'), '{"to":"m2@example.com","crewmate":true}'::jsonb, 'a crewmate share');
select is((select count(*)::int from public.crew_events where kind = 'agent_shared'), 2,
  'a share by someone with no crew logs nothing');
select is((select detail from public.crew_events where kind = 'rules_changed' and crew_id = current_setting('t.crew')::uuid),
  '{"from":{"publish_library":"anyone","share_outside":true},"to":{"publish_library":"captain","share_outside":false}}'::jsonb,
  'rules_changed holds only the keys that changed');
select is((select count(*)::int from public.crew_events where kind = 'rules_changed' and crew_id = current_setting('t.crew')::uuid),
  1, 'setting a rule to the value it already has logs nothing');
select ok(not exists (select 1 from public.crew_events where detail::text ~ 'v1|One"|Two"|title|scout'),
  'no setup content is stored');

-- ------------------------------------------------------------------ leaving and removing
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select public.leave_crew();
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.remove_crewmate('00000000-0000-0000-0000-0000000000a4');
reset role;
select is((select actor_name || '/' || subject from public.crew_events where kind = 'member_left'
  and crew_id = current_setting('t.crew')::uuid), 'Mia One/m1@example.com', 'member_left when they leave themselves');
select is((select actor_name || '/' || subject from public.crew_events where kind = 'member_removed'
  and crew_id = current_setting('t.crew')::uuid), 'cap@example.com/m2@example.com', 'member_removed when the captain removes them');
select is((select count(*)::int from public.crew_events where actor_id = '00000000-0000-0000-0000-0000000000a2'
  and actor_name <> 'Mia One'), 0, 'a crewmate who left keeps their name on old events');
select ok((select count(*) from public.crew_events where actor_id = '00000000-0000-0000-0000-0000000000a2') >= 6,
  'and those old events are still there');

-- ------------------------------------------------------------------ reading: paging, filter, plan
select set_config('t.total', (select count(*)::text from public.crew_events where crew_id = current_setting('t.crew')::uuid), true);
select set_config('t.m1_total', (select count(*)::text from public.crew_events
  where crew_id = current_setting('t.crew')::uuid and actor_id = '00000000-0000-0000-0000-0000000000a2'), true);
select set_config('t.top4', (select array_agg(id order by id desc)::text from (
  select id from public.crew_events where crew_id = current_setting('t.crew')::uuid order by id desc limit 4) x), true);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.p1', (select array_agg(id)::text from public.crew_activity(page := 2)), true);
select is(current_setting('t.p1'), (current_setting('t.top4')::bigint[])[1:2]::text,
  'the first page is the two newest events, newest first');
select set_config('t.p2', (select array_agg(id)::text from
  public.crew_activity(before := (current_setting('t.p1')::bigint[])[2], page := 2)), true);
select is((current_setting('t.p1')::bigint[] || current_setting('t.p2')::bigint[])::text, current_setting('t.top4'),
  'the next page picks up where the last stopped: no gaps, no repeats');
select is((select count(*)::int from public.crew_activity(page := 0)), 1, 'page is clamped up to 1');
select is((select count(*)::int from public.crew_activity(page := 1000)), least(current_setting('t.total')::int, 100),
  'page is clamped down to 100');
select is((select count(*)::int from public.crew_activity(member := '00000000-0000-0000-0000-0000000000a2')),
  current_setting('t.m1_total')::int, 'the member filter returns only that person''s events');
select is((select count(*)::int from public.crew_activity(member := '00000000-0000-0000-0000-0000000000a2') a
  where a.actor_id is distinct from '00000000-0000-0000-0000-0000000000a2'), 0, 'and nobody else''s');
select is((select kind from public.crew_activity() limit 1), 'member_removed', 'the newest event comes first');
select ok((select actor_name is not null and at is not null and detail is not null from public.crew_activity() limit 1),
  'rows carry the actor name, time and detail');

-- ------------------------------------------------------------------ grants
set local role anon;
select throws_ok($$ select * from public.crew_activity() $$, '42501', null, 'anon cannot call crew_activity');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select * from public.crew_events $$, '42501', null, 'authenticated cannot select crew_events');
select throws_ok($$ insert into public.crew_events (crew_id, actor_name, kind)
  values (current_setting('t.crew')::uuid, 'Me', 'crew_created') $$, '42501', null, 'authenticated cannot insert crew_events');
select throws_ok($$ update public.crew_events set actor_name = 'Me' $$, '42501', null, 'authenticated cannot update crew_events');
select throws_ok($$ delete from public.crew_events $$, '42501', null, 'authenticated cannot delete crew_events');
reset role;
select ok(not has_function_privilege('anon', 'private.log_crew_event(uuid, text, text, jsonb)', 'execute'),
  'the log helper is not callable by anon');
select ok(not has_function_privilege('authenticated', 'private.log_crew_event(uuid, text, text, jsonb)', 'execute'),
  'the log helper is not callable by authenticated');

-- ------------------------------------------------------------------ a lapsed crew
update public.crews set seats = 1 where id = current_setting('t.crew')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select * from public.crew_activity() $$, '42501',
  'Crew activity is only for crews on the Crew plan.', 'a lapsed crew cannot read its activity');
reset role;
insert into public.crew_members (crew_id, user_id, email, role)
  values (current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000a3', 'out@example.com', 'member');
select set_config('t.before_lapsed', (select count(*)::text from public.crew_events where kind = 'agent_shared'), true);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('cap@example.com', 'Lapsed') $$,
  'a crewmate in a lapsed crew still shares');
reset role;
select is((select count(*)::text from public.crew_events where kind = 'agent_shared'), current_setting('t.before_lapsed'),
  'and nothing is logged, since no captain can read it');
update public.crews set seats = 4 where id = current_setting('t.crew')::uuid;

-- ------------------------------------------------------------------ the log never blocks the write
select set_config('t.before_fail', (select count(*)::text from public.crew_events), true);
alter table public.crew_events add constraint crew_events_test_fail check (false) not valid;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.rename_crew('Written anyway') $$, 'a rename succeeds even when the log insert fails');
reset role;
select is((select name from public.crews where id = current_setting('t.crew')::uuid), 'Written anyway',
  'and the rename was kept');
select is((select count(*)::text from public.crew_events), current_setting('t.before_fail'), 'while nothing was logged');
alter table public.crew_events drop constraint crew_events_test_fail;

-- ------------------------------------------------------------------ retention
insert into public.crew_events (crew_id, at, actor_name, kind) values
  (current_setting('t.crew')::uuid, now() - interval '401 days', 'Old', 'crew_created'),
  (current_setting('t.crew')::uuid, now() - interval '399 days', 'Recent', 'crew_created');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.rename_crew('Night shift 3');
reset role;
select is((select count(*)::int from public.crew_events where actor_name = 'Old'), 0, 'events older than 400 days are pruned on the next write');
select is((select count(*)::int from public.crew_events where actor_name = 'Recent'), 1, 'newer events stay');
-- a row past the window that the prune has not reached yet is still not shown
insert into public.crew_events (crew_id, at, actor_name, kind) values
  (current_setting('t.crew')::uuid, now() - interval '401 days', 'Stale', 'crew_created');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select is((select count(*)::int from public.crew_activity(page := 100) a where a.actor_name = 'Stale'), 0,
  'crew_activity hides events older than 400 days');
reset role;

-- ------------------------------------------------------------------ deleting the crew
select ok((select count(*) from public.crew_events where crew_id = current_setting('t.crew')::uuid) > 0, 'the crew has events');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.delete_crew() $$, 'the captain deletes the crew');
reset role;
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.crew')::uuid), 0,
  'its events go with it, and the cascade logs nothing new');

select * from finish();
rollback;
