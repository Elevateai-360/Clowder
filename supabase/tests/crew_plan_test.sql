-- Crew plan: crews, crewmates and invites. Run with `supabase test db`.
begin;
select plan(44);

-- ------------------------------------------------------------------ people
-- cap   captain of "Night shift"         mate  invited, accepts
-- out   outsider, never invited           oc    captain of another crew with a member (om)
-- om    member of oc's crew               solo  captain of an empty unpaid crew
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000000c1', 'cap@example.com',  now()),
  ('00000000-0000-0000-0000-0000000000a2', 'mate@example.com', now()),
  ('00000000-0000-0000-0000-0000000000a3', 'out@example.com',  now()),
  ('00000000-0000-0000-0000-0000000000a4', 'oc@example.com',   now()),
  ('00000000-0000-0000-0000-0000000000a5', 'om@example.com',   now()),
  ('00000000-0000-0000-0000-0000000000a6', 'solo@example.com', now());

-- ------------------------------------------------------------------ create
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select ok(public.create_crew('Night shift') is not null, 'create_crew returns an id');

reset role;
select set_config('t.crew', (select id::text from public.crews where owner_id = '00000000-0000-0000-0000-0000000000c1'), true);
select is(
  (select role from public.crew_members where crew_id = current_setting('t.crew')::uuid
     and user_id = '00000000-0000-0000-0000-0000000000c1'),
  'owner', 'the captain is a member with role owner');
select is((select seats from public.crews where id = current_setting('t.crew')::uuid), 0, 'a new crew has 0 seats');

-- ------------------------------------------------------------------ invites need seats
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_like($$ select public.invite_crewmate('mate@example.com') $$,
  '%isn''t switched on%', 'no invites while the crew has 0 seats');

reset role;
update public.crews set seats = 2 where id = current_setting('t.crew')::uuid;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.invite_crewmate(' Mate@Example.com ') $$, 'captain invites a crewmate with 2 seats');
select throws_like($$ select public.invite_crewmate('out@example.com') $$,
  '%seats%', 'second invite refused: 1 member + 1 pending fills 2 seats');

reset role;
select set_config('t.mate_invite', (select id::text from public.crew_invites
  where crew_id = current_setting('t.crew')::uuid and email = 'mate@example.com'), true);
select is((select email from public.crew_invites where id = current_setting('t.mate_invite')::uuid),
  'mate@example.com', 'invite email is stored trimmed and lowercase');
select is((select status from public.crew_invites where id = current_setting('t.mate_invite')::uuid),
  'pending', 'invite starts pending');

-- More seats, so each refusal below is about the rule it names, not about seats.
update public.crews set seats = 10 where id = current_setting('t.crew')::uuid;

-- solo already has their own empty, unpaid crew.
insert into public.crews (id, owner_id, name, seats) values
  ('00000000-0000-0000-0000-00000000c006', '00000000-0000-0000-0000-0000000000a6', 'Solo', 0);
insert into public.crew_members (crew_id, user_id, email, role) values
  ('00000000-0000-0000-0000-00000000c006', '00000000-0000-0000-0000-0000000000a6', 'solo@example.com', 'owner');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.invite_crewmate('oc@example.com') $$, 'captain invites oc (not in a crew yet)');
select lives_ok($$ select public.invite_crewmate('solo@example.com') $$,
  'captain may invite someone whose own crew is empty and unpaid');

-- oc now gets a paid crew of their own, with om in it.
reset role;
insert into public.crews (id, owner_id, name, seats) values
  ('00000000-0000-0000-0000-00000000c004', '00000000-0000-0000-0000-0000000000a4', 'Day shift', 2);
insert into public.crew_members (crew_id, user_id, email, role) values
  ('00000000-0000-0000-0000-00000000c004', '00000000-0000-0000-0000-0000000000a4', 'oc@example.com', 'owner'),
  ('00000000-0000-0000-0000-00000000c004', '00000000-0000-0000-0000-0000000000a5', 'om@example.com', 'member');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_like($$ select public.invite_crewmate('CAP@example.com') $$,
  '%yourself%', 'captain cannot invite their own email');
select throws_like($$ select public.invite_crewmate('om@example.com') $$,
  '%another crew%', 'cannot invite someone in another crew');
select throws_like($$ select public.invite_crewmate('mate@example.com') $$,
  '%already an invite waiting%', 'cannot invite an email that has a pending invite');
select throws_like($$ select public.invite_crewmate('not an email') $$,
  '%email address%', 'cannot invite something that is not an email');

-- ------------------------------------------------------------------ no direct table access
select throws_ok($$ update public.crews set seats = 10 $$, '42501', null, 'users cannot write seats');
select throws_ok($$ select * from public.crews $$, '42501', null, 'users cannot read crews directly');
select throws_ok($$ select * from public.crew_invites $$, '42501', null, 'users cannot read invites directly');
select throws_ok(
  $$ insert into public.crew_members (crew_id, user_id, email, role)
     values (current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000a3', 'out@example.com', 'member') $$,
  '42501', null, 'nobody joins by inserting a member row');

-- ------------------------------------------------------------------ responding
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select throws_like($$ select public.respond_crew_invite(current_setting('t.mate_invite')::uuid, true) $$,
  '%isn''t there any more%', 'an outsider cannot accept someone else''s invite');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select lives_ok($$ select public.respond_crew_invite(current_setting('t.mate_invite')::uuid, true) $$,
  'the invited person accepts');

reset role;
select is(
  (select role from public.crew_members where crew_id = current_setting('t.crew')::uuid
     and user_id = '00000000-0000-0000-0000-0000000000a2'),
  'member', 'mate is now a member with role member');
select is((select status from public.crew_invites where id = current_setting('t.mate_invite')::uuid),
  'accepted', 'the invite is marked accepted');
select isnt((select responded_at from public.crew_invites where id = current_setting('t.mate_invite')::uuid),
  null, 'responded_at is set');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_like($$ select public.respond_crew_invite(current_setting('t.mate_invite')::uuid, true) $$,
  '%already accepted%', 'an invite cannot be answered twice');
select throws_like($$ select public.create_crew('Mutiny') $$,
  '%already in a crew%', 'a member cannot create a second crew');
select throws_like($$ select public.invite_crewmate('out@example.com') $$,
  '%Only the captain%', 'a member cannot invite');
select throws_like($$ select public.remove_crewmate('00000000-0000-0000-0000-0000000000c1') $$,
  '%Only the captain%', 'a member cannot remove anyone');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_like($$ select public.invite_crewmate('mate@example.com') $$,
  '%already in your crew%', 'cannot invite a current member');
select throws_like($$ select public.leave_crew() $$, '%captain can''t leave%', 'the captain cannot leave');

-- ------------------------------------------------------------------ own empty crew is replaced
reset role;
select set_config('t.solo_invite', (select id::text from public.crew_invites
  where crew_id = current_setting('t.crew')::uuid and email = 'solo@example.com'), true);
select set_config('t.oc_invite', (select id::text from public.crew_invites
  where crew_id = current_setting('t.crew')::uuid and email = 'oc@example.com'), true);

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a6')::text, true);
select lives_ok($$ select public.respond_crew_invite(current_setting('t.solo_invite')::uuid, true) $$,
  'captain of an empty unpaid crew accepts an invite');

reset role;
select is((select count(*)::int from public.crews where id = '00000000-0000-0000-0000-00000000c006'), 0,
  'their empty crew is deleted');
select is((select crew_id from public.crew_members where user_id = '00000000-0000-0000-0000-0000000000a6'),
  current_setting('t.crew')::uuid, 'and they joined the new crew');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a4')::text, true);
select throws_like($$ select public.respond_crew_invite(current_setting('t.oc_invite')::uuid, true) $$,
  '%still has crewmates%', 'a captain whose crew has another member cannot accept');

-- ------------------------------------------------------------------ seats lowered
reset role;
update public.crews set seats = 1 where id = current_setting('t.crew')::uuid;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_like($$ select public.invite_crewmate('new@example.com') $$,
  '%isn''t switched on%', 'no invites once seats drop below 2');

reset role;
select is((select count(*)::int from public.crew_members where crew_id = current_setting('t.crew')::uuid
  and user_id in ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000a2')),
  2, 'nobody is removed when seats drop');

-- ------------------------------------------------------------------ remove, leave, delete
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.remove_crewmate('00000000-0000-0000-0000-0000000000a2') $$,
  'captain removes a crewmate');

reset role;
select is((select count(*)::int from public.crew_members where user_id = '00000000-0000-0000-0000-0000000000a2'),
  0, 'the removed crewmate is gone');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a6')::text, true);
select lives_ok($$ select public.leave_crew() $$, 'a member leaves');

reset role;
select is((select count(*)::int from public.crew_members where user_id = '00000000-0000-0000-0000-0000000000a6'),
  0, 'the member who left is gone');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.delete_crew() $$, 'captain deletes the crew');

reset role;
select is((select count(*)::int from public.crews where id = current_setting('t.crew')::uuid), 0, 'the crew is gone');
select is((select count(*)::int from public.crew_members where crew_id = current_setting('t.crew')::uuid), 0,
  'its members are gone');
select is((select count(*)::int from public.crew_invites where crew_id = current_setting('t.crew')::uuid), 0,
  'its invites are gone');
select is((select count(*)::int from public.crew_members where crew_id = '00000000-0000-0000-0000-00000000c004'), 2,
  'other crews are untouched');

select * from finish();
rollback;
