-- Crew rules: the captain's rules column, set_crew_rules() and where they bite. Run with `supabase test db`.
begin;
select plan(30);

-- cap  captain of "Night shift" (3 seats)   m1, m2  crewmates   out  outsider (no crew)
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'cap@example.com', now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a2', 'm1@example.com',  now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a4', 'm2@example.com',  now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a3', 'out@example.com', now(), '{}');
insert into public.crews (id, owner_id, name, seats) values
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000c1', 'Night shift', 3);
insert into public.crew_members (crew_id, user_id, email, role) values
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000c1', 'cap@example.com', 'owner'),
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000a2', 'm1@example.com', 'member'),
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000a4', 'm2@example.com', 'member');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is(public.my_plan() -> 'crew' -> 'rules',
  '{"share_agents":"anyone","edit_agents":"anyone","publish_library":"anyone","share_outside":true}'::jsonb,
  'with nothing set, a crewmate sees the defaults');
select throws_ok($$ select public.set_crew_rules('{"share_agents":"captain"}') $$, '42501',
  'Only the captain can change crew rules.', 'a crewmate cannot set rules');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.set_crew_rules('{"share_agents":"nobody"}') $$, '22023', null, 'a bad value is refused');
select throws_ok($$ select public.set_crew_rules('{"color":"red"}') $$, '22023', null, 'an unknown key is refused');
select throws_ok($$ select public.set_crew_rules('{"share_outside":"yes"}') $$, '22023', null, 'share_outside must be a boolean');
select throws_ok($$ select public.set_crew_rules('[]') $$, '22023', null, 'rules must be an object');
select is(public.set_crew_rules('{"share_agents":"captain"}'),
  '{"share_agents":"captain","edit_agents":"anyone","publish_library":"anyone","share_outside":true}'::jsonb,
  'set_crew_rules returns the full effective rules');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ select public.crew_agent_create('{"name":"A"}') $$, '42501',
  'Only the captain can share agents with this crew.', 'share_agents = captain stops a crewmate');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.crew_agent_create('{"name":"Cap agent"}') $$, 'the captain still shares');
select set_config('t.cap_agent', (select id::text from public.crew_agents limit 1), true);
select is(public.set_crew_rules('{"share_agents":"anyone","edit_agents":"owner"}') -> 'share_agents', '"anyone"'::jsonb,
  'rules merge into what is stored');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select lives_ok($$ select public.crew_agent_create('{"name":"M1 agent"}') $$, 'a crewmate shares once it is relaxed');
select set_config('t.m1_agent', (select id::text from public.crew_agents where created_by = '00000000-0000-0000-0000-0000000000a2'), true);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a4')::text, true);
select throws_ok($$ select public.crew_agent_edit(current_setting('t.m1_agent')::uuid, '{"name":"X"}', '{}') $$, '42501',
  'Only whoever shared this agent, or the captain, can change it.', 'edit_agents = owner stops another crewmate');
select lives_ok($$ select public.crew_learned_add(current_setting('t.m1_agent')::uuid, 'lesson', '{"text":"hello"}') $$,
  'lessons are never limited');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select lives_ok($$ select public.crew_agent_edit(current_setting('t.m1_agent')::uuid, '{"name":"Mine"}', '{}') $$, 'the creator can edit');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.crew_agent_edit(current_setting('t.m1_agent')::uuid, '{"name":"Cap"}', '{}') $$, 'the captain can edit');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select lives_ok($$ select public.library_begin_publish(null, 'M1 shelf', '{}', 10) $$, 'a crewmate publishes while anyone may');
select set_config('t.m1_entry', (select id::text from public.crew_library where publisher_id = '00000000-0000-0000-0000-0000000000a2'), true);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.set_crew_rules('{"publish_library":"captain"}');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ select public.library_begin_publish(null, 'Researcher', '{}', 10) $$, '42501',
  'Only the captain can publish to the crew library.', 'publish_library = captain stops a crewmate');
select throws_ok($$ select public.library_begin_publish(current_setting('t.m1_entry')::uuid, 'M1 shelf', '{}', 20) $$, '42501',
  'Only the captain can publish to the crew library.', 'publish_library = captain stops a crewmate republishing their own entry');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.library_begin_publish(null, 'Researcher', '{}', 10) $$, 'the captain publishes');
select public.set_crew_rules('{"share_outside":false}');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('out@example.com', 'A') $$, '42501',
  'Your crew only allows sharing agents with crewmates.', 'share_outside = false stops a crewmate sharing out');
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('m2@example.com', 'A') $$,
  'sharing with a crewmate is fine');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('out@example.com', 'A') $$,
  'the captain shares outside');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is(public.my_plan() -> 'crew' -> 'rules',
  '{"share_agents":"anyone","edit_agents":"owner","publish_library":"captain","share_outside":false}'::jsonb,
  'my_plan shows the effective rules');
reset role;
update public.crews set seats = 1 where id = '00000000-0000-0000-0000-00000000c001';
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is(public.my_plan() -> 'crew' -> 'rules',
  '{"share_agents":"anyone","edit_agents":"anyone","publish_library":"anyone","share_outside":true}'::jsonb,
  'a lapsed crew shows the defaults');
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('out@example.com', 'B') $$,
  'a lapsed crew does not apply share_outside');
select throws_ok($$ select public.library_begin_publish(null, 'Again', '{}', 10) $$, '42501',
  'The crew library is only for crews on the Crew plan.', 'a lapsed crew fails for its own reason, not the rule');
select throws_ok($$ select public.crew_agent_create('{"name":"L"}') $$, '42501',
  'Crew agents are only for crews on the Crew plan.', 'a lapsed crew fails for its own reason on share');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.set_crew_rules('{"share_agents":"anyone"}') $$, '42501', null, 'rules cannot be set on a lapsed crew');
reset role;
select is(private.crew_rule('00000000-0000-0000-0000-00000000c001', 'share_agents'), 'anyone', 'the stored rule is kept, but the effective value is the default');
update public.crews set seats = 3 where id = '00000000-0000-0000-0000-00000000c001';
select is(private.crew_rule('00000000-0000-0000-0000-00000000c001', 'publish_library'), 'captain', 'the stored rules apply again once paid');

select * from finish();
rollback;
