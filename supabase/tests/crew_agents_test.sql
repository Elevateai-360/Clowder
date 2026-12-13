-- Crew agents: tables, RPCs and the change feed. Run with `supabase test db`.
begin;
select plan(65);

-- ------------------------------------------------------------------ people
-- cap   captain of "Night shift" (2 seats)     mate  crewmate in it (named)
-- out   outsider: captain of their own paid crew
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'cap@example.com',  now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a2', 'Mate@Example.com', now(), '{"full_name": "Mate Person"}'),
  ('00000000-0000-0000-0000-0000000000a3', 'out@example.com',  now(), '{}');

insert into public.crews (id, owner_id, name, seats) values
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000c1', 'Night shift', 2),
  ('00000000-0000-0000-0000-00000000c003', '00000000-0000-0000-0000-0000000000a3', 'Elsewhere', 2);
insert into public.crew_members (crew_id, user_id, email, role) values
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000c1', 'cap@example.com', 'owner'),
  ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000a2', 'mate@example.com', 'member'),
  ('00000000-0000-0000-0000-00000000c003', '00000000-0000-0000-0000-0000000000a3', 'out@example.com', 'owner');

-- ------------------------------------------------------------------ create and read
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.r1', public.crew_agent_create(
  '{"name":"R","instructions":"v1","skills.k1":{"title":"One"}}')::text, true);
select set_config('t.agent', current_setting('t.r1')::jsonb ->> 'id', true);
select is((current_setting('t.r1')::jsonb ->> 'version')::bigint, 1::bigint, 'the first write of a crew is version 1');
select throws_ok($$ select public.crew_agent_create('{"modelId":"x"}') $$, '22023', null,
  'a setup field outside the shared paths is refused');
select throws_ok($$ select public.crew_agent_create('[]') $$, '22023', null, 'a setup must be an object');
select throws_ok($$ select public.crew_agent_create('{"name":"S","subtitle":"last reply"}') $$, '22023', null,
  'subtitle is not a shared path');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is((public.crew_changes(0) -> 'agents' -> 0 ->> 'id'), current_setting('t.agent'),
  'a crewmate sees the new crew agent in the feed');
select is((public.crew_changes(0) -> 'agents' -> 0 -> 'setup' ->> 'instructions'), 'v1', 'the feed carries the setup');
select is((public.crew_changes(0) -> 'agents' -> 0 -> 'field_edits' -> 'skills.k1' ->> 'by_name'), 'cap@example.com',
  'a user without a name is recorded by email');
select is((select count(*)::int from public.crew_agents), 1, 'a crewmate can select the crew agent');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select is(jsonb_array_length(public.crew_changes(0) -> 'agents'), 0, 'an outsider''s feed has no agents');
select is((select count(*)::int from public.crew_agents), 0, 'an outsider cannot select the crew agent');
select throws_ok($$ select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"name":"X"}', '{}') $$,
  'P0002', 'This crew agent isn''t shared any more.', 'an outsider cannot edit another crew''s agent');

-- direct writes
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ update public.crew_agents set setup = '{}' $$, '42501', null, 'no direct updates');
select throws_ok($$ delete from public.crew_agents $$, '42501', null, 'no direct deletes');
select throws_ok($$ insert into public.crew_agents (crew_id, setup, version)
  values ('00000000-0000-0000-0000-00000000c001', '{}', 99) $$, '42501', null, 'no direct inserts');
select throws_ok($$ insert into public.crew_agent_learned (crew_agent_id, kind, body, norm, version)
  values (current_setting('t.agent')::uuid, 'lesson', '{"text":"x"}', 'x', 99) $$, '42501', null, 'no direct inserts of learned rows');
select throws_ok($$ update public.crew_agent_learned set body = '{}' $$, '42501', null, 'no direct updates of learned rows');
select throws_ok($$ delete from public.crew_agent_learned $$, '42501', null, 'no direct deletes of learned rows');

-- unpaid
reset role;
update public.crews set seats = 0 where id = '00000000-0000-0000-0000-00000000c001';
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is(jsonb_array_length(public.crew_changes(0) -> 'agents'), 0, 'an unpaid crew gets no agents in its feed');
select is((select count(*)::int from public.crew_agents), 0, 'an unpaid crew selects nothing');
select throws_ok($$ select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"name":"X"}', '{}') $$,
  '42501', null, 'an unpaid crew cannot edit');
reset role;
update public.crews set seats = 2 where id = '00000000-0000-0000-0000-00000000c001';
set local role authenticated;

-- ------------------------------------------------------------------ edits and conflicts
-- The mate edits instructions with the current base (1) and wins.
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select set_config('t.e1', public.crew_agent_edit(current_setting('t.agent')::uuid,
  '{"instructions":"v2 mate"}', '{"instructions":1}')::text, true);
select is(current_setting('t.e1')::jsonb -> 'skipped', '[]'::jsonb, 'an edit with the current base is applied');
select is((current_setting('t.e1')::jsonb ->> 'version')::bigint, 2::bigint, 'an edit takes the next crew version');

-- The captain edits with the old base (1): skipped.
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.e2', public.crew_agent_edit(current_setting('t.agent')::uuid,
  '{"instructions":"v2 cap","role":"Helper"}', '{"instructions":1}')::text, true);
select is(current_setting('t.e2')::jsonb -> 'skipped', '["instructions"]'::jsonb, 'a stale path is skipped and reported');
select is((public.crew_changes(0) -> 'agents' -> 0 -> 'setup' ->> 'instructions'), 'v2 mate', 'the newer value stays');
select is((public.crew_changes(0) -> 'agents' -> 0 -> 'field_edits' -> 'instructions' ->> 'by_name'), 'Mate Person',
  'the newer edit is credited to its author');
select is((public.crew_changes(0) -> 'agents' -> 0 -> 'setup' ->> 'role'), 'Helper',
  'a fresh path in the same patch is still applied');
select is((public.crew_changes(0) -> 'agents' -> 0 ->> 'version')::bigint, 3::bigint, 'the row carries the latest version');

select throws_ok($$ select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"modelId":"x"}', '{}') $$,
  '22023', null, 'an edit outside the shared paths is refused');
select is((public.crew_agent_edit(current_setting('t.agent')::uuid, '{"name":"Z"}', '{}') -> 'skipped'), '["name"]'::jsonb,
  'an existing path with no base counts as base 0 and is skipped');
select is((public.crew_agent_edit(current_setting('t.agent')::uuid, '{"instructions":"nope"}', '{"instructions":1}') ->> 'version')::bigint,
  3::bigint, 'an all-skipped edit changes no version');
select throws_ok($$ select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"subtitle":"last reply"}', '{}') $$,
  '22023', null, 'a subtitle edit is refused (not a shared path)');
select throws_ok($$ select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"role":"X"}', '{"role":"abc"}') $$,
  '22023', null, 'a base that is not a whole number is refused');
select throws_ok($$ select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"role":"X"}', '{"role":1.5}') $$,
  '22023', null, 'a fractional base is refused');
select is((public.crew_agent_edit(current_setting('t.agent')::uuid, '{"role":"X"}', '{"role":null}') -> 'skipped'), '["role"]'::jsonb,
  'a null base on a path with a value counts as base 0, not a fresh add');

-- Disjoint edits both apply: cap adds skills.k2, mate clears skills.k1.
select set_config('t.k1v', (public.crew_changes(0) -> 'agents' -> 0 -> 'field_edits' -> 'skills.k1' ->> 'v'), true);
select is((public.crew_agent_edit(current_setting('t.agent')::uuid, '{"skills.k2":{"title":"Two"}}', '{}') -> 'skipped'),
  '[]'::jsonb, 'adding a new path with no base applies');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is((public.crew_agent_edit(current_setting('t.agent')::uuid, '{"skills.k1":null}',
  json_build_object('skills.k1', current_setting('t.k1v')::bigint)::jsonb) -> 'skipped'),
  '[]'::jsonb, 'removing a path with its base applies');
select is((public.crew_changes(0) -> 'agents' -> 0 -> 'setup') ? 'skills.k1', false, 'the removed path is gone');
select is((public.crew_changes(0) -> 'agents' -> 0 -> 'setup') ? 'skills.k2', true, 'the added path is there');

-- The captain can stop an agent a crewmate shared.
select set_config('t.mine', public.crew_agent_create('{"name":"Mate''s"}') ->> 'id', true);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.crew_agent_stop(current_setting('t.mine')::uuid) $$,
  'the captain stops an agent a crewmate shared');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);

-- ------------------------------------------------------------------ lessons and playbooks
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.l1', public.crew_learned_add(current_setting('t.agent')::uuid, 'lesson', '{"text":"Use metric units."}')::text, true);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is(public.crew_learned_add(current_setting('t.agent')::uuid, 'lesson', '{"text":" use  METRIC units. "}') ->> 'id',
  current_setting('t.l1')::jsonb ->> 'id', 'the same lesson text (normalised) returns the existing row');
select is((select count(*)::int from public.crew_agent_learned), 1, 'a crewmate can select learned rows; still one');
select is((select added_by_name from public.crew_agent_learned), 'cap@example.com', 'who added it is recorded');
select throws_ok($$ select public.crew_learned_add(current_setting('t.agent')::uuid, 'note', '{"text":"x"}') $$,
  '22023', null, 'an unknown kind is refused');

-- caps: fill to 150 lessons / 60 playbooks directly, then one more is refused
reset role;
insert into public.crew_agent_learned (crew_agent_id, kind, body, norm, version)
  select current_setting('t.agent')::uuid, 'lesson', jsonb_build_object('text', 'L' || g), 'l' || g, 0
  from generate_series(1, 149) g;
insert into public.crew_agent_learned (crew_agent_id, kind, body, norm, version)
  select current_setting('t.agent')::uuid, 'playbook', jsonb_build_object('name', 'P' || g), 'p' || g, 0
  from generate_series(1, 60) g;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ select public.crew_learned_add(current_setting('t.agent')::uuid, 'lesson', '{"text":"One too many"}') $$,
  '54000', 'This crew agent''s lessons are full; remove one first.', 'the 151st lesson is refused');
select lives_ok($$ select public.crew_learned_add(current_setting('t.agent')::uuid, 'lesson', '{"text":"use metric units."}') $$,
  'a duplicate of an existing lesson is still fine when full');
select throws_ok($$ select public.crew_learned_add(current_setting('t.agent')::uuid, 'playbook', '{"name":"One more"}') $$,
  '54000', 'This crew agent''s playbooks are full; remove one first.', 'the 61st playbook is refused');

-- playbook edits
select set_config('t.pb', (select id::text from public.crew_agent_learned where kind = 'playbook' and norm = 'p1'), true);
select cmp_ok(public.crew_learned_edit(current_setting('t.pb')::uuid, '{"name":"P1 renamed","steps":[]}'), '>', 3::bigint,
  'a playbook edit returns its new version');
select throws_ok($$ select public.crew_learned_edit(current_setting('t.pb')::uuid, '{"name":" p2 "}') $$,
  '23505', null, 'renaming onto another live playbook is refused');
select throws_ok($$ select public.crew_learned_edit((current_setting('t.l1')::jsonb ->> 'id')::uuid, '{"text":"x"}') $$,
  '22023', null, 'a lesson cannot be edited');

-- another crew's lessons and playbooks are out of reach
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select throws_ok($$ select public.crew_learned_edit(current_setting('t.pb')::uuid, '{"name":"Mine now"}') $$,
  'P0002', 'This crew agent isn''t shared any more.', 'an outsider cannot edit another crew''s playbook');
select throws_ok($$ select public.crew_learned_delete((current_setting('t.l1')::jsonb ->> 'id')::uuid) $$,
  'P0002', 'This crew agent isn''t shared any more.', 'an outsider cannot delete another crew''s lesson');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);

-- delete: the feed since then holds only the tombstone
select set_config('t.since', (public.crew_changes(0) ->> 'version'), true);
select cmp_ok(public.crew_learned_delete((current_setting('t.l1')::jsonb ->> 'id')::uuid), '>', current_setting('t.since')::bigint,
  'a crewmate deletes a lesson');
select is(jsonb_array_length(public.crew_changes(current_setting('t.since')::bigint) -> 'agents'), 0,
  'a learned delete leaves the agent row alone');
select is(jsonb_array_length(public.crew_changes(current_setting('t.since')::bigint) -> 'learned'), 1,
  'the feed since then has one learned row');
select isnt((public.crew_changes(current_setting('t.since')::bigint) -> 'learned' -> 0 ->> 'deleted_at'), null,
  'and it is the tombstone');
select is(public.crew_learned_add(current_setting('t.agent')::uuid, 'lesson', '{"text":"Use metric units."}') ->> 'id' <> (current_setting('t.l1')::jsonb ->> 'id'),
  true, 'the same text can be added again after a delete (new row)');

-- ------------------------------------------------------------------ 50 live agents
reset role;
insert into public.crew_agents (crew_id, created_by, setup, version)
  select '00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000c1', '{}', 0
  from generate_series(1, 49) g;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.crew_agent_create('{"name":"51st"}') $$, '54000', 'Your crew has 50 shared agents; stop sharing one first.', 'the 51st live crew agent is refused');

-- ------------------------------------------------------------------ stop
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ select public.crew_agent_stop(current_setting('t.agent')::uuid) $$, '42501', null,
  'a crewmate who did not create it cannot stop it');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.since', (public.crew_changes(0) ->> 'version'), true);
select lives_ok($$ select public.crew_agent_stop(current_setting('t.agent')::uuid) $$, 'its creator stops it');
select is((select count(*)::int from jsonb_array_elements(public.crew_changes(current_setting('t.since')::bigint) -> 'agents') a
  where a ->> 'id' = current_setting('t.agent') and a ->> 'deleted_at' is not null), 1, 'the stop shows in the feed as a tombstone');
select throws_ok($$ select public.crew_agent_edit(current_setting('t.agent')::uuid, '{"name":"Z"}', '{}') $$,
  'P0002', 'This crew agent isn''t shared any more.', 'editing a stopped agent says it is gone');
select throws_ok($$ select public.crew_learned_add(current_setting('t.agent')::uuid, 'lesson', '{"text":"late"}') $$,
  'P0002', null, 'adding to a stopped agent says it is gone');

-- ------------------------------------------------------------------ leaving
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is(jsonb_array_length(public.crew_changes(0) -> 'agents') > 0, true, 'the mate still sees the crew''s agents');
select lives_ok($$ select public.leave_crew() $$, 'the crewmate leaves');
select is(jsonb_array_length(public.crew_changes(0) -> 'agents'), 0, 'an ex-member''s feed has no agents');

select * from finish();
rollback;
