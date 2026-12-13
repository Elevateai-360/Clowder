-- Crew plan: 3 free shares a month outside the crew, the send log, discarding a
-- failed upload, and my_plan(). Run with `supabase test db`.
begin;
select plan(80);

-- ------------------------------------------------------------------ people
-- cap    captain of "Night shift" (seats 2)     mate   accepts cap's invite
-- o1..o5 outsiders                               lone   no crew at all
-- pc/pm  captain and member of an unpaid crew    uc/un  paid crew; un never confirmed their email
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'cap@example.com',  now(), '{"full_name": "Cap Tain"}'),
  ('00000000-0000-0000-0000-0000000000a2', 'mate@example.com', now(), '{"full_name": "Mate Ship"}'),
  ('00000000-0000-0000-0000-0000000000b1', 'o1@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000b2', 'o2@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000b3', 'o3@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000b4', 'o4@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000b5', 'o5@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000d1', 'lone@example.com', now(), '{}'),
  ('00000000-0000-0000-0000-0000000000e1', 'pc@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000e2', 'pm@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000f1', 'uc@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000f2', 'un@example.com',   null,  '{}'),
  ('00000000-0000-0000-0000-0000000000d2', 'bulk@example.com', now(), '{}'),
  ('00000000-0000-0000-0000-0000000000d3', 'bulk3@example.com', now(), '{}');

-- cap's crew, built through the RPCs.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.create_crew('Night shift');
reset role;
select set_config('t.crew', (select id::text from public.crews where owner_id = '00000000-0000-0000-0000-0000000000c1'), true);
update public.crews set seats = 2 where id = current_setting('t.crew')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.mate_invite', public.invite_crewmate('mate@example.com')::text, true);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select public.respond_crew_invite(current_setting('t.mate_invite')::uuid, true);

-- The other crews, inserted directly.
reset role;
insert into public.crews (id, owner_id, name, seats) values
  ('00000000-0000-0000-0000-00000000c0e1', '00000000-0000-0000-0000-0000000000e1', 'Unpaid', 0),
  ('00000000-0000-0000-0000-00000000c0f1', '00000000-0000-0000-0000-0000000000f1', 'Paid',   2);
insert into public.crew_members (crew_id, user_id, email, role) values
  ('00000000-0000-0000-0000-00000000c0e1', '00000000-0000-0000-0000-0000000000e1', 'pc@example.com', 'owner'),
  ('00000000-0000-0000-0000-00000000c0e1', '00000000-0000-0000-0000-0000000000e2', 'pm@example.com', 'member'),
  ('00000000-0000-0000-0000-00000000c0f1', '00000000-0000-0000-0000-0000000000f1', 'uc@example.com', 'owner'),
  ('00000000-0000-0000-0000-00000000c0f1', '00000000-0000-0000-0000-0000000000f2', 'un@example.com', 'member');

-- ------------------------------------------------------------------ helpers the limit depends on
select ok(private.is_paid_crew(current_setting('t.crew')::uuid), 'is_paid_crew: seats 2 is paid');
select ok(not private.is_paid_crew('00000000-0000-0000-0000-00000000c0e1'), 'is_paid_crew: seats 0 is not paid');
select ok(not private.is_paid_crew(gen_random_uuid()), 'is_paid_crew: an unknown crew is not paid');
select ok(private.crewmates('00000000-0000-0000-0000-0000000000c1', ' MATE@Example.com '),
  'crewmates: true for a crewmate, ignoring case and spaces');
select ok(private.crewmates('00000000-0000-0000-0000-0000000000a2', 'cap@example.com'),
  'crewmates: true the other way round');
select ok(not private.crewmates('00000000-0000-0000-0000-0000000000e1', 'pm@example.com'),
  'crewmates: false in an unpaid crew');
select ok(not private.crewmates('00000000-0000-0000-0000-0000000000f1', 'un@example.com'),
  'crewmates: false for an account with an unconfirmed email');
select ok(not private.crewmates('00000000-0000-0000-0000-0000000000c1', 'o1@example.com'),
  'crewmates: false for an outsider');

-- ------------------------------------------------------------------ shares to a crewmate don't count
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$
  insert into public.agent_shares (recipient_email, agent_name)
  select 'mate@example.com', 'Agent ' || n from generate_series(1, 5) n $$,
  'captain sends 5 shares to a crewmate');
select is((public.my_plan() ->> 'sharesLeft')::int, 3, 'shares to a crewmate leave all 3 free sends');
select is(public.my_plan() ->> 'plan', 'crew', 'captain of a paid crew is on the Crew plan');
select is((public.my_plan() ->> 'sharesPerMonth')::int, 3, 'sharesPerMonth is 3');

reset role;
select is((select count(*)::int from public.share_sends
  where owner_id = '00000000-0000-0000-0000-0000000000c1' and not counted), 5,
  'each crewmate share is logged as not counted');

-- ------------------------------------------------------------------ 3 free sends to outsiders
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('o1@example.com', 'A') $$,
  'first share to an outsider');
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('o2@example.com', 'A') $$,
  'second share to an outsider');
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('o3@example.com', 'A') $$,
  'third share to an outsider');
select is((public.my_plan() ->> 'sharesLeft')::int, 0, 'no free sends left after 3 outsiders');
select throws_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('o4@example.com', 'A') $$,
  'CL429', 'You''ve used your 3 free shares this month. Crewmates on a Crew plan share without limits.',
  'the fourth share to an outsider is refused with CL429');
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('mate@example.com', 'B') $$,
  'shares to a crewmate still go through at the limit');

-- Revoking gives nothing back.
select lives_ok($$ update public.agent_shares set status = 'revoked' where recipient_email = 'o1@example.com' $$,
  'captain revokes an outsider share');
select throws_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('o4@example.com', 'A') $$,
  'CL429', null, 'revoking a share does not give a send back');

-- Deleting a share that isn't pending does nothing (and gives nothing back).
delete from public.agent_shares where recipient_email = 'o1@example.com';
select is((select count(*)::int from public.agent_shares where recipient_email = 'o1@example.com'), 1,
  'deleting a revoked share removes nothing');
select throws_ok($$ select * from public.share_sends $$, '42501', null, 'users cannot read the send log');
select throws_ok($$ insert into public.share_sends (share_id, owner_id, counted)
  values (gen_random_uuid(), '00000000-0000-0000-0000-0000000000c1', false) $$,
  '42501', null, 'users cannot write the send log');

-- ------------------------------------------------------------------ discarding a failed upload
reset role;
select set_config('t.o1', (select id::text from public.agent_shares where recipient_email = 'o1@example.com'), true);
select set_config('t.o2', (select id::text from public.agent_shares where recipient_email = 'o2@example.com'), true);
select set_config('t.o3', (select id::text from public.agent_shares where recipient_email = 'o3@example.com'), true);
insert into storage.objects (bucket_id, name)
  values ('agent-snapshots', '00000000-0000-0000-0000-0000000000c1/' || current_setting('t.o3') || '/snapshot.json.gz');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ select public.discard_failed_share(current_setting('t.o2')::uuid) $$,
  '42501', 'This share can''t be discarded.', 'someone else cannot discard the captain''s share');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.discard_failed_share(current_setting('t.o1')::uuid) $$,
  '42501', 'This share can''t be discarded.', 'a revoked share cannot be discarded');
select throws_ok($$ select public.discard_failed_share(current_setting('t.o3')::uuid) $$,
  '42501', 'This share can''t be discarded.', 'a share whose package was uploaded cannot be discarded');
select lives_ok($$ select public.discard_failed_share(current_setting('t.o2')::uuid) $$,
  'captain discards a pending share with no upload');
select is((public.my_plan() ->> 'sharesLeft')::int, 1, 'discarding a failed upload gives the send back');

reset role;
select is((select count(*)::int from public.agent_shares where id = current_setting('t.o2')::uuid), 0,
  'the discarded share is gone');
select is((select count(*)::int from public.share_sends where share_id = current_setting('t.o2')::uuid), 0,
  'and so is its send log row');
select is((select count(*)::int from public.agent_shares where id = current_setting('t.o3')::uuid), 1,
  'the uploaded share is still there');

-- The sender can't delete a pending share's package to make it discardable.
-- (The Storage API sets storage.allow_delete_query; RLS still decides.)
select set_config('storage.allow_delete_query', 'true', true);
insert into storage.objects (bucket_id, name)
  values ('agent-snapshots', '00000000-0000-0000-0000-0000000000c1/' || current_setting('t.o1') || '/snapshot.json.gz');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
delete from storage.objects where name like '%' || current_setting('t.o3') || '%';
reset role;
select is((select count(*)::int from storage.objects where name like '%' || current_setting('t.o3') || '%'), 1,
  'the sender cannot delete the package of a pending share');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.discard_failed_share(current_setting('t.o3')::uuid) $$,
  '42501', 'This share can''t be discarded.', 'so the delivered share still cannot be discarded');
select is((select count(*)::int from storage.objects where name like '%' || current_setting('t.o3') || '%'), 1,
  'the sender can still see that package (no update path either)');
update storage.objects set name = '00000000-0000-0000-0000-0000000000c1/' || gen_random_uuid() || '/snapshot.json.gz'
  where name like '%' || current_setting('t.o3') || '%';
reset role;
select is((select count(*)::int from storage.objects where name like '%' || current_setting('t.o3') || '%'), 1,
  'the sender cannot move a pending share''s package away');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
delete from storage.objects where name like '%' || current_setting('t.o1') || '%';
reset role;
select is((select count(*)::int from storage.objects where name like '%' || current_setting('t.o1') || '%'), 0,
  'the sender can delete the package of a revoked share');

-- ------------------------------------------------------------------ plain deletes after a failed upload
-- The released app (0.23.0) deletes the share row itself when its upload fails.
-- That works only for the sender's own pending share with no package, and gives
-- the send back exactly like discard_failed_share.
reset role;
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d4', 'del@example.com', now(), '{}');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000d4')::text, true);
select lives_ok($$
  insert into public.agent_shares (recipient_email, agent_name)
  values ('o1@example.com', 'A'), ('o2@example.com', 'A'), ('o3@example.com', 'A') $$,
  'a free user sends 3 shares to outsiders');
select is((public.my_plan() ->> 'sharesLeft')::int, 0, 'and has no free sends left');
update public.agent_shares set status = 'revoked' where recipient_email = 'o3@example.com';
reset role;
select set_config('t.del_a', (select id::text from public.agent_shares
  where owner_id = '00000000-0000-0000-0000-0000000000d4' and recipient_email = 'o1@example.com'), true);
select set_config('t.del_b', (select id::text from public.agent_shares
  where owner_id = '00000000-0000-0000-0000-0000000000d4' and recipient_email = 'o2@example.com'), true);
select set_config('t.del_c', (select id::text from public.agent_shares
  where owner_id = '00000000-0000-0000-0000-0000000000d4' and recipient_email = 'o3@example.com'), true);
insert into storage.objects (bucket_id, name)
  values ('agent-snapshots', '00000000-0000-0000-0000-0000000000d4/' || current_setting('t.del_b') || '/snapshot.json.gz');

-- someone else
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
delete from public.agent_shares where id = current_setting('t.del_a')::uuid;
reset role;
select is((select count(*)::int from public.agent_shares where id = current_setting('t.del_a')::uuid), 1,
  'another user''s delete removes nothing');

-- the package is already uploaded
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000d4')::text, true);
delete from public.agent_shares where id = current_setting('t.del_b')::uuid;
select is((select count(*)::int from public.agent_shares where id = current_setting('t.del_b')::uuid), 1,
  'deleting a pending share whose package exists removes nothing');
select is((public.my_plan() ->> 'sharesLeft')::int, 0, 'and gives no send back');

-- revoked
delete from public.agent_shares where id = current_setting('t.del_c')::uuid;
select is((select count(*)::int from public.agent_shares where id = current_setting('t.del_c')::uuid), 1,
  'deleting a revoked share removes nothing');
select is((public.my_plan() ->> 'sharesLeft')::int, 0, 'and gives no send back');

-- own pending share, no package: the failed upload
select lives_ok($$ delete from public.agent_shares where id = current_setting('t.del_a')::uuid $$,
  'the sender deletes their own pending share with no package');
select is((select count(*)::int from public.agent_shares where id = current_setting('t.del_a')::uuid), 0,
  'the share is gone');
select is((public.my_plan() ->> 'sharesLeft')::int, 1, 'and the send is given back');
reset role;
select is((select count(*)::int from public.share_sends where share_id = current_setting('t.del_a')::uuid), 0,
  'its send log row is gone too');

-- ------------------------------------------------------------------ no crew
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000d1')::text, true);
select is(public.my_plan() ->> 'plan', 'free', 'someone with no crew is on the free plan');
select is(public.my_plan() -> 'crew', 'null'::jsonb, 'their crew is null');
select is((public.my_plan() ->> 'sharesLeft')::int, 3, 'they have 3 free sends');
select is(public.my_plan() -> 'invitesToMe', '[]'::jsonb, 'and no invites');

-- Sending to your own email counts for a free user.
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('lone@example.com', 'Me') $$,
  'a free user shares to their own email');
select is((public.my_plan() ->> 'sharesLeft')::int, 2, 'that uses a free send');

-- A send from last month doesn't count.
reset role;
insert into public.share_sends (share_id, owner_id, counted, created_at)
  values (gen_random_uuid(), '00000000-0000-0000-0000-0000000000d1', true, now() - interval '35 days');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000d1')::text, true);
select is((public.my_plan() ->> 'sharesLeft')::int, 2, 'a send dated 35 days ago does not count');

-- An unpaid crew is shown, but it's still the free plan.
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000e1')::text, true);
select is(public.my_plan() ->> 'plan', 'free', 'captain of an unpaid crew is on the free plan');
select is(public.my_plan() #>> '{crew,name}', 'Unpaid', 'but still sees their crew');

-- ------------------------------------------------------------------ multi-row inserts
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000d2')::text, true);
select throws_ok($$
  insert into public.agent_shares (recipient_email, agent_name)
  values ('o1@example.com', 'A'), ('o2@example.com', 'A'), ('o3@example.com', 'A'), ('o4@example.com', 'A') $$,
  'CL429', null, 'one insert of 4 shares to outsiders is refused');
select is((public.my_plan() ->> 'sharesLeft')::int, 3, 'and the refused insert uses no sends');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000d3')::text, true);
select lives_ok($$
  insert into public.agent_shares (recipient_email, agent_name)
  values ('o1@example.com', 'A'), ('o2@example.com', 'A'), ('o3@example.com', 'A') $$,
  'one insert of 3 shares to outsiders goes through');
select throws_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('o4@example.com', 'A') $$,
  'CL429', null, 'then a 4th share is refused');

-- ------------------------------------------------------------------ crew details in my_plan
reset role;
update public.crews set seats = 3 where id = current_setting('t.crew')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.o5_invite', public.invite_crewmate('o5@example.com')::text, true);

select is(public.my_plan() -> 'crew' -> 'invites',
  jsonb_build_array(jsonb_build_object(
    'id', current_setting('t.o5_invite'),
    'email', 'o5@example.com',
    'createdAt', (select to_jsonb(now())))),
  'the captain sees the pending invite');
select is(public.my_plan() #>> '{crew,role}', 'owner', 'the captain''s role is owner');
select is((public.my_plan() #>> '{crew,seats}')::int, 3, 'seats are shown');
select is(public.my_plan() #>> '{crew,id}', current_setting('t.crew'), 'crew id is shown');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is(public.my_plan() -> 'crew' -> 'invites', '[]'::jsonb, 'a crewmate does not see pending invites');
select is(jsonb_array_length(public.my_plan() -> 'crew' -> 'members'), 2, 'a crewmate sees both members');
select is(public.my_plan() #>> '{crew,role}', 'member', 'the crewmate''s role is member');
select is(
  (select m from jsonb_array_elements(public.my_plan() -> 'crew' -> 'members') m where m ->> 'role' = 'owner'),
  jsonb_build_object(
    'userId', '00000000-0000-0000-0000-0000000000c1',
    'email', 'cap@example.com',
    'name', 'Cap Tain',
    'role', 'owner',
    'joinedAt', (select to_jsonb(now()))),
  'a member entry has userId, email, name (from profiles), role and joinedAt');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b5')::text, true);
select is(public.my_plan() -> 'invitesToMe',
  jsonb_build_array(jsonb_build_object(
    'id', current_setting('t.o5_invite'),
    'crewName', 'Night shift',
    'captainEmail', 'cap@example.com',
    'captainName', 'Cap Tain',
    'createdAt', (select to_jsonb(now())))),
  'the invited person sees the invite addressed to them');

-- ------------------------------------------------------------------ answering an invite
select throws_like($$ select public.respond_crew_invite(current_setting('t.o5_invite')::uuid, null) $$,
  '%Choose join or decline%', 'a null answer is refused');
reset role;
select is((select status from public.crew_invites where id = current_setting('t.o5_invite')::uuid), 'pending',
  'and leaves the invite pending');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b5')::text, true);
select lives_ok($$ select public.respond_crew_invite(current_setting('t.o5_invite')::uuid, false) $$,
  'the invited person declines');
reset role;
select is((select status from public.crew_invites where id = current_setting('t.o5_invite')::uuid), 'declined',
  'the invite is marked declined');
select is((select count(*)::int from public.crew_members where user_id = '00000000-0000-0000-0000-0000000000b5'), 0,
  'and nobody joined');

-- ------------------------------------------------------------------ seats drop below 2
update public.crews set seats = 1 where id = current_setting('t.crew')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select is(public.my_plan() ->> 'plan', 'free', 'with 1 seat the captain is on the free plan');
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('mate@example.com', 'C') $$,
  'the captain shares to the old crewmate');
select is((public.my_plan() ->> 'sharesLeft')::int, 0, 'that share counts now the crew is unpaid');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select lives_ok($$ insert into public.agent_shares (recipient_email, agent_name) values ('cap@example.com', 'D') $$,
  'the crewmate shares to the captain');
select is((public.my_plan() ->> 'sharesLeft')::int, 2, 'and it counts now the crew is unpaid');

select * from finish();
rollback;
