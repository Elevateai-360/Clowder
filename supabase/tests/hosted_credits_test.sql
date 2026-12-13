-- Hosted credits: grants, member key records, the sync lease and the service RPCs. Run with `supabase test db`.
begin;
select plan(58);

-- cap captain   m1 (named) crewmate   out outsider with no crew
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'cap@example.com', now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a2', 'm1@example.com',  now(), '{"full_name": "Mia One"}'),
  ('00000000-0000-0000-0000-0000000000a3', 'out@example.com', now(), '{}');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.crew', public.create_crew('Night shift')::text, true);
reset role;
select set_config('request.jwt.claims', '{}', true);
update public.crews set seats = 5 where id = current_setting('t.crew')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.invite_crewmate('m1@example.com');
reset role;
select set_config('t.i_m1', (select id::text from public.crew_invites where email = 'm1@example.com'), true);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select public.respond_crew_invite(current_setting('t.i_m1')::uuid, true);
reset role;
select set_config('request.jwt.claims', '{}', true);

-- ------------------------------------------------------------------ grants and the audit event
select has_table('public', 'crew_credit_grants', 'grants table exists');
select is((select count(*)::int from public.crew_events where kind = 'credits_added'), 0, 'no credits event yet');
select ok(private.add_crew_credits(current_setting('t.crew')::uuid, 2000, 'launch') > 0, 'add_crew_credits returns the grant id');
select private.add_crew_credits(current_setting('t.crew')::uuid, 500);
select is((select sum(cents)::int from public.crew_credit_grants where crew_id = current_setting('t.crew')::uuid),
  2500, 'grants sum per crew');
select is((select array_agg((detail ->> 'cents')::int order by id) from public.crew_events
  where kind = 'credits_added' and crew_id = current_setting('t.crew')::uuid),
  array[2000, 500], 'credits_added is logged with the cents');
select is((select actor_name || '/' || coalesce(actor_id::text, 'none') from public.crew_events
  where kind = 'credits_added' order by id limit 1), 'Clowder/none', 'credits_added reads as Clowder');
select throws_ok($$ select private.add_crew_credits(current_setting('t.crew')::uuid, 0) $$, '23514', null, 'zero cents is refused');
select throws_ok($$ select private.add_crew_credits(current_setting('t.crew')::uuid, -5) $$, '23514', null, 'negative cents are refused');
select ok(private.add_crew_credits(current_setting('t.crew')::uuid, 300, 'top-up', 'admin@example.com') > 0, 'add_crew_credits takes who granted it');
select is((select granted_by from public.crew_credit_grants where cents = 300), 'admin@example.com', 'granted_by is recorded');
select is((select count(*)::int from public.crew_credit_grants where granted_by is null), 2, 'granted_by defaults to null');

-- ------------------------------------------------------------------ clients are locked out
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select * from public.crew_credit_grants $$, '42501', null, 'a client cannot read grants');
select throws_ok($$ select private.add_crew_credits(current_setting('t.crew')::uuid, 100) $$, '42501', null, 'a client cannot add credits');
select throws_ok($$ select public.credits_state('00000000-0000-0000-0000-0000000000c1') $$, '42501', null, 'authenticated: credits_state denied');
select throws_ok($$ select public.credits_save_key(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000c1', 'h', 's', '2026-12', 0) $$,
  '42501', null, 'authenticated: credits_save_key denied');
select throws_ok($$ select public.credits_set_disabled(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000c1', true) $$,
  '42501', null, 'authenticated: credits_set_disabled denied');
select throws_ok($$ select public.credits_set_month(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000c1', '2026-12', 1) $$,
  '42501', null, 'authenticated: credits_set_month denied');
select throws_ok($$ select public.credits_take_lease(current_setting('t.crew')::uuid) $$, '42501', null, 'authenticated: credits_take_lease denied');
select throws_ok($$ select public.credits_release_lease(current_setting('t.crew')::uuid, gen_random_uuid()) $$, '42501', null, 'authenticated: credits_release_lease denied');
select throws_ok($$ select * from public.credits_orphan_keys() $$, '42501', null, 'authenticated: credits_orphan_keys denied');
reset role;
set local role anon;
select throws_ok($$ select public.credits_state('00000000-0000-0000-0000-0000000000c1') $$, '42501', null, 'anon: credits_state denied');
select throws_ok($$ select public.credits_save_key(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000c1', 'h', 's', '2026-12', 0) $$,
  '42501', null, 'anon: credits_save_key denied');
select throws_ok($$ select public.credits_set_disabled(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000c1', true) $$,
  '42501', null, 'anon: credits_set_disabled denied');
select throws_ok($$ select public.credits_set_month(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000c1', '2026-12', 1) $$,
  '42501', null, 'anon: credits_set_month denied');
select throws_ok($$ select public.credits_take_lease(current_setting('t.crew')::uuid) $$, '42501', null, 'anon: credits_take_lease denied');
select throws_ok($$ select public.credits_release_lease(current_setting('t.crew')::uuid, gen_random_uuid()) $$, '42501', null, 'anon: credits_release_lease denied');
select throws_ok($$ select * from public.credits_orphan_keys() $$, '42501', null, 'anon: credits_orphan_keys denied');
reset role;

-- ------------------------------------------------------------------ the service role
set local role service_role;
select is(public.credits_state('00000000-0000-0000-0000-0000000000a3') -> 'crew_id', 'null'::jsonb, 'a non-member gets crew_id null');
select is((public.credits_state('00000000-0000-0000-0000-0000000000c1')) ->> 'role', 'owner', 'the captain reads role owner');
select is((public.credits_state('00000000-0000-0000-0000-0000000000a2')) ->> 'role', 'member', 'a crewmate reads role member');
select is((public.credits_state('00000000-0000-0000-0000-0000000000a2') ->> 'granted_cents')::int, 2800, 'state holds the granted cents');
select is((public.credits_state('00000000-0000-0000-0000-0000000000a2') ->> 'paid')::boolean, true, 'a paid crew reads paid');
select is((select jsonb_agg(m ->> 'name' order by m ->> 'email') from jsonb_array_elements(
  public.credits_state('00000000-0000-0000-0000-0000000000c1') -> 'members') m),
  '["cap@example.com", "Mia One"]'::jsonb, 'members carry names from the agent name rule');
select is(public.credits_state('00000000-0000-0000-0000-0000000000a2') -> 'my_key_secret', 'null'::jsonb, 'no key yet');

select lives_ok($$ select public.credits_save_key(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000a2', 'hash1', 'sk-or-secret1', '2026-12', 1.5) $$,
  'save a key');
select is(public.credits_state('00000000-0000-0000-0000-0000000000a2') ->> 'my_key_secret', 'sk-or-secret1', 'a member reads only their own secret');
select is(public.credits_state('00000000-0000-0000-0000-0000000000c1') -> 'my_key_secret', 'null'::jsonb, 'the captain does not read it');
select is((public.credits_state('00000000-0000-0000-0000-0000000000c1') -> 'keys' -> 0) ?& array['user_id','key_hash','disabled','month','month_start_usage'],
  true, 'keys list the metadata');
select is(public.credits_state('00000000-0000-0000-0000-0000000000c1')::text like '%sk-or-secret1%', false, 'the secret is not in anyone else''s state');

select public.credits_set_disabled(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000a2', true);
select is((public.credits_state('00000000-0000-0000-0000-0000000000c1') -> 'keys' -> 0 ->> 'disabled')::boolean, true, 'a key is disabled');
select public.credits_save_key(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000a2', 'hash2', 'sk-or-secret2', '2026-12', 2);
select is((public.credits_state('00000000-0000-0000-0000-0000000000c1') -> 'keys' -> 0 ->> 'disabled')::boolean, false, 'saving re-enables');
select public.credits_set_month(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000a2', '2027-01', 9.25);
select is((public.credits_state('00000000-0000-0000-0000-0000000000c1') -> 'keys' -> 0 ->> 'month_start_usage')::numeric, 9.25, 'set_month moves the start usage');

select set_config('t.lease1', public.credits_take_lease(current_setting('t.crew')::uuid)::text, true);
select ok(current_setting('t.lease1') <> '', 'the first lease returns a token');
select is(public.credits_take_lease(current_setting('t.crew')::uuid), null, 'a second lease is refused (null)');
select public.credits_release_lease(current_setting('t.crew')::uuid, gen_random_uuid());
select is(public.credits_take_lease(current_setting('t.crew')::uuid), null, 'a wrong token does not release');
reset role;
update private.crew_credit_sync set lease_until = now() - interval '1 second';
set local role service_role;
select set_config('t.lease2', public.credits_take_lease(current_setting('t.crew')::uuid)::text, true);
select ok(current_setting('t.lease2') <> '' and current_setting('t.lease2') <> current_setting('t.lease1'),
  'an expired lease can be retaken with a new token');
select public.credits_release_lease(current_setting('t.crew')::uuid, current_setting('t.lease1')::uuid);
select is(public.credits_take_lease(current_setting('t.crew')::uuid), null, 'the old holder cannot release the new lease');
select public.credits_release_lease(current_setting('t.crew')::uuid, current_setting('t.lease2')::uuid);
select ok(public.credits_take_lease(current_setting('t.crew')::uuid, 5) is not null, 'a released lease can be retaken');
select is((select count(*)::int from public.credits_orphan_keys()), 0, 'a healthy crew has no orphan keys');
reset role;

-- ------------------------------------------------------------------ a lapsed crew
update public.crews set seats = 1 where id = current_setting('t.crew')::uuid;
set local role service_role;
select is((public.credits_state('00000000-0000-0000-0000-0000000000a2') ->> 'paid')::boolean, false, 'a lapsed crew reads paid=false');
select is((select array_agg(o.user_id) from public.credits_orphan_keys() o),
  array['00000000-0000-0000-0000-0000000000a2'::uuid], 'a lapsed crew''s key is an orphan');
reset role;
update public.crews set seats = 5 where id = current_setting('t.crew')::uuid;

-- ------------------------------------------------------------------ a removed member
delete from public.crew_members where user_id = '00000000-0000-0000-0000-0000000000a2';
set local role service_role;
select is((select array_agg(o.key_hash) from public.credits_orphan_keys() o), array['hash2'], 'a removed member''s key is an orphan');
select public.credits_set_disabled(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000a2', true);
select is((select count(*)::int from public.credits_orphan_keys()), 0, 'after disabling, it no longer shows');
select public.credits_save_key(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000c1', 'hashc', 'sk-or-c', '2026-12', 0);
reset role;

-- ------------------------------------------------------------------ the crew is deleted
delete from public.crews where id = current_setting('t.crew')::uuid;
select is((select count(*)::int from public.crew_credit_grants), 0, 'deleting the crew removes grants');
select is((select count(*)::int from private.crew_credit_sync), 0, 'and the lease');
select is((select count(*)::int from private.crew_credit_keys), 2, 'but the key records stay as tombstones');
set local role service_role;
select is((select array_agg(o.key_hash) from public.credits_orphan_keys() o), array['hashc'], 'a deleted crew''s live key is an orphan');
select public.credits_set_disabled(current_setting('t.crew')::uuid, '00000000-0000-0000-0000-0000000000c1', true);
select is((select count(*)::int from public.credits_orphan_keys()), 0, 'a tombstone can be disabled');
reset role;

select * from finish();
rollback;
