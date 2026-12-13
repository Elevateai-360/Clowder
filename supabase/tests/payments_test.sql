-- Payments: subscriptions, paid grants, refunds, personal credits and the service RPCs. Run with `supabase test db`.
begin;
select plan(151);

-- cap captain of crew A   m1 crewmate of A   out captain of crew B   buyer has no crew
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'cap@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a2', 'm1@example.com',    now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a3', 'out@example.com',   now(), '{}'),
  ('00000000-0000-0000-0000-0000000000a4', 'buyer@example.com', now(), '{}');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.a', public.create_crew('Night shift')::text, true);
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select set_config('t.b', public.create_crew('Day shift')::text, true);
reset role;
select set_config('request.jwt.claims', '{}', true);
update public.crews set seats = 5 where id = current_setting('t.a')::uuid;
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
-- crew A starts unpaid (the subscription turns it on); crew B is comped by hand
update public.crews set seats = 0 where id = current_setting('t.a')::uuid;
update public.crews set seats = 5 where id = current_setting('t.b')::uuid;
select set_config('t.gone', gen_random_uuid()::text, true);

-- ------------------------------------------------------------------ the tables exist
select has_table('public', 'crew_subscriptions', 'crew_subscriptions exists');
select has_table('public', 'user_credit_grants', 'user_credit_grants exists');
select has_table('private', 'user_credit_keys', 'user_credit_keys exists');
select has_table('private', 'user_credit_sync', 'user_credit_sync exists');
select has_table('private', 'paddle_customers', 'paddle_customers exists');
select has_table('private', 'paddle_checkouts', 'paddle_checkouts exists');
select has_table('private', 'paddle_events', 'paddle_events exists');

-- ------------------------------------------------------------------ clients are locked out
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.billing_state('00000000-0000-0000-0000-0000000000c1') $$, '42501', null, 'authenticated: billing_state denied');
select throws_ok($$ select public.billing_record_checkout('t', 'my_credits', '00000000-0000-0000-0000-0000000000c1', null, 10, null) $$,
  '42501', null, 'authenticated: billing_record_checkout denied');
select throws_ok($$ select * from public.billing_unapplied('00000000-0000-0000-0000-0000000000c1') $$, '42501', null, 'authenticated: billing_unapplied denied');
select throws_ok($$ select public.paddle_event_done('e') $$, '42501', null, 'authenticated: paddle_event_done denied');
select throws_ok($$ select public.paddle_event_mark('e') $$, '42501', null, 'authenticated: paddle_event_mark denied');
select throws_ok($$ select public.paddle_grant('t', 'my_credits', '00000000-0000-0000-0000-0000000000c1', null, 1000, null) $$,
  '42501', null, 'authenticated: paddle_grant denied');
select throws_ok($$ select public.paddle_subscription('s', current_setting('t.a')::uuid, null, 'active', 3, null, false, now()) $$,
  '42501', null, 'authenticated: paddle_subscription denied');
select throws_ok($$ select public.paddle_crew_for_subscription('s') $$, '42501', null, 'authenticated: paddle_crew_for_subscription denied');
select throws_ok($$ select public.paddle_grant_for_txn('t') $$, '42501', null, 'authenticated: paddle_grant_for_txn denied');
select throws_ok($$ select public.paddle_pool('user', '00000000-0000-0000-0000-0000000000c1') $$, '42501', null, 'authenticated: paddle_pool denied');
select throws_ok($$ select public.paddle_refund('a', 't', 100) $$, '42501', null, 'authenticated: paddle_refund denied');
select throws_ok($$ select public.user_credits_state('00000000-0000-0000-0000-0000000000c1') $$, '42501', null, 'authenticated: user_credits_state denied');
select throws_ok($$ select public.user_credits_save_key('00000000-0000-0000-0000-0000000000c1', 'h', 's', '2026-12', 0) $$,
  '42501', null, 'authenticated: user_credits_save_key denied');
select throws_ok($$ select public.user_credits_set_disabled('00000000-0000-0000-0000-0000000000c1', true) $$,
  '42501', null, 'authenticated: user_credits_set_disabled denied');
select throws_ok($$ select public.user_credits_set_month('00000000-0000-0000-0000-0000000000c1', '2026-12', 1) $$,
  '42501', null, 'authenticated: user_credits_set_month denied');
select throws_ok($$ select public.user_credits_take_lease('00000000-0000-0000-0000-0000000000c1') $$, '42501', null, 'authenticated: user_credits_take_lease denied');
select throws_ok($$ select public.user_credits_release_lease('00000000-0000-0000-0000-0000000000c1', gen_random_uuid()) $$,
  '42501', null, 'authenticated: user_credits_release_lease denied');
select throws_ok($$ select private.add_user_credits('00000000-0000-0000-0000-0000000000c1', 100) $$, '42501', null, 'authenticated: add_user_credits denied');
select throws_ok($$ select * from private.paddle_checkouts $$, '42501', null, 'authenticated: paddle_checkouts unreadable');
select throws_ok($$ select * from private.paddle_customers $$, '42501', null, 'authenticated: paddle_customers unreadable');
select throws_ok($$ select * from private.paddle_events $$, '42501', null, 'authenticated: paddle_events unreadable');
select throws_ok($$ select * from private.user_credit_keys $$, '42501', null, 'authenticated: user_credit_keys unreadable');
select throws_ok($$ insert into public.crew_subscriptions (crew_id, paddle_subscription_id, status, seats, last_occurred_at)
  values (current_setting('t.a')::uuid, 'x', 'active', 3, now()) $$, '42501', null, 'a client cannot write crew_subscriptions');
reset role;
set local role anon;
select throws_ok($$ select public.paddle_grant('t', 'my_credits', '00000000-0000-0000-0000-0000000000c1', null, 1000, null) $$,
  '42501', null, 'anon: paddle_grant denied');
select throws_ok($$ select * from public.crew_subscriptions $$, '42501', null, 'anon: crew_subscriptions unreadable');
reset role;
select set_config('request.jwt.claims', '{}', true);

-- ------------------------------------------------------------------ subscriptions
set local role service_role;
select is(public.paddle_subscription('sub_A', current_setting('t.a')::uuid, 'ctm_1', 'active', 3, '2027-01-01 00:00+00', false, '2026-12-01 10:00+00'),
  'applied', 'a new subscription is applied');
select is(public.paddle_crew_for_subscription('sub_A'), current_setting('t.a')::uuid, 'the subscription finds its crew');
select is(public.paddle_crew_for_subscription('sub_nope'), null, 'an unknown subscription finds none');
reset role;
select is((select seats from public.crews where id = current_setting('t.a')::uuid), 3, 'the crew now has 3 seats');
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'plan_started'), 1, 'plan_started is logged');
select is((select actor_name || '/' || coalesce(actor_id::text, 'none') from public.crew_events
  where crew_id = current_setting('t.a')::uuid and kind = 'plan_started'), 'Clowder/none', 'plan_started reads as Clowder');
select is((select detail ->> 'seats' from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'plan_started'), '3', 'plan_started holds the seats');

set local role service_role;
select is(public.paddle_subscription('sub_A', null, null, 'active', 4, '2027-01-01 00:00+00', true, '2026-12-02 10:00+00'),
  'applied', 'an update by subscription alone is applied');
select is(public.paddle_subscription('sub_A', null, null, 'canceled', 0, null, false, '2026-12-01 09:00+00'), 'stale', 'an older event is stale');
select is(public.paddle_subscription('sub_A', null, null, 'canceled', 0, null, false, '2026-12-02 10:00+00'), 'stale', 'an event at the same time is stale');
reset role;
select is((select seats from public.crews where id = current_setting('t.a')::uuid), 4, 'a stale event changes no seats');
select is((select status from public.crew_subscriptions where crew_id = current_setting('t.a')::uuid), 'active', 'a stale event changes no status');
select is((select seats from public.crew_subscriptions where crew_id = current_setting('t.a')::uuid), 4, 'the row holds the new seats');
select is((select cancel_at_period_end from public.crew_subscriptions where crew_id = current_setting('t.a')::uuid), true, 'the row holds cancel_at_period_end');
select is((select paddle_customer_id from public.crew_subscriptions where crew_id = current_setting('t.a')::uuid), 'ctm_1', 'the customer id survives an update without one');
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'seats_changed' and detail ->> 'to' = '4'), 1,
  'the seat change is logged once');

set local role service_role;
select is(public.paddle_subscription('sub_other', current_setting('t.a')::uuid, null, 'active', 2, null, false, '2026-12-05 10:00+00'), 'conflict',
  'a different live subscription on the crew is a conflict');
select is(public.paddle_subscription('sub_Z', current_setting('t.gone')::uuid, null, 'active', 2, null, false, '2026-12-05 10:00+00'), 'no_crew',
  'an unknown crew is no_crew');
select is(public.paddle_subscription('sub_B', current_setting('t.b')::uuid, null, 'active', 3, null, false, '2026-12-05 10:00+00'), 'conflict',
  'a comped crew is a conflict');
reset role;
select is((select seats from public.crews where id = current_setting('t.b')::uuid), 5, 'a comped crew keeps its seats');
select is((select count(*)::int from public.crew_subscriptions where crew_id = current_setting('t.b')::uuid), 0, 'and gets no row');

-- ------------------------------------------------------------------ reading subscriptions
insert into public.crew_subscriptions (crew_id, paddle_subscription_id, status, seats, last_occurred_at)
  values (current_setting('t.b')::uuid, 'sub_Bhand', 'active', 3, now());
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is((select array_agg(paddle_subscription_id) from public.crew_subscriptions), array['sub_A'], 'a crewmate reads their own crew''s row only');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select is((select array_agg(paddle_subscription_id) from public.crew_subscriptions), array['sub_Bhand'], 'the other crew reads theirs, not A''s');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a4')::text, true);
select is((select count(*)::int from public.crew_subscriptions), 0, 'someone with no crew reads none');
reset role;
select set_config('request.jwt.claims', '{}', true);
delete from public.crew_subscriptions where paddle_subscription_id = 'sub_Bhand';

-- ------------------------------------------------------------------ paid grants
set local role service_role;
select lives_ok($$ select public.billing_record_checkout('txn_plan1', 'crew_plan', '00000000-0000-0000-0000-0000000000c1', current_setting('t.a')::uuid, null, 3) $$,
  'record a checkout');
select lives_ok($$ select public.billing_record_checkout('txn_plan1', 'crew_plan', '00000000-0000-0000-0000-0000000000c1', current_setting('t.a')::uuid, null, 3) $$,
  'recording the same checkout again is harmless');
select is((select count(*)::int from public.billing_unapplied('00000000-0000-0000-0000-0000000000c1')), 1, 'the checkout is unapplied');
select is((select count(*)::int from public.billing_unapplied('00000000-0000-0000-0000-0000000000a4')), 0, 'unapplied is per user');
select is(public.paddle_grant('txn_plan1', 'crew_plan', '00000000-0000-0000-0000-0000000000c1', current_setting('t.a')::uuid, 1000, 'ctm_1'),
  'crew', 'a plan payment goes to the crew');
select is((select count(*)::int from public.billing_unapplied('00000000-0000-0000-0000-0000000000c1')), 0, 'the checkout is now applied');
select is(public.billing_state('00000000-0000-0000-0000-0000000000c1') ->> 'paddle_customer_id', 'ctm_1', 'the customer id was recorded');
select is(public.paddle_grant('txn_plan1', 'crew_plan', '00000000-0000-0000-0000-0000000000c1', current_setting('t.a')::uuid, 1000, null),
  'duplicate', 'the same transaction again is a duplicate');
select is(public.paddle_grant_for_txn('txn_plan1'), jsonb_build_object('pool', 'crew', 'id', current_setting('t.a')::uuid, 'cents', 1000),
  'the grant is found by its transaction');
select is(public.paddle_grant_for_txn('txn_none'), null, 'an unknown transaction has no grant');
reset role;
select is((select sum(cents)::int from public.crew_credit_grants where crew_id = current_setting('t.a')::uuid), 1000, 'the crew holds 1000 once');
select is((select detail ->> 'source' from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'credits_added'), 'paddle',
  'credits_added is marked paddle');
select is((select (detail ->> 'cents')::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'credits_added'), 1000,
  'credits_added holds the cents');
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'credits_added'), 1, 'one credits_added only');
select private.add_crew_credits(current_setting('t.a')::uuid, 50);
select is((select detail ? 'source' from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'credits_added' order by id desc limit 1), false,
  'a hand grant carries no source');
delete from public.crew_credit_grants where cents = 50;
delete from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'credits_added' and not (detail ? 'source');

set local role service_role;
select lives_ok($$ select public.billing_record_checkout('txn_c2', 'crew_credits', '00000000-0000-0000-0000-0000000000a4', current_setting('t.gone')::uuid, 10, null) $$,
  'record a crew-credits checkout');
select is(public.paddle_grant('txn_c2', 'crew_credits', '00000000-0000-0000-0000-0000000000a4', current_setting('t.gone')::uuid, 1000, null),
  'user', 'crew credits for a deleted crew go to the buyer');
select lives_ok($$ select public.billing_record_checkout('txn_p2', 'crew_plan', '00000000-0000-0000-0000-0000000000a4', current_setting('t.gone')::uuid, null, 3) $$,
  'record a plan checkout');
select is(public.paddle_grant('txn_p2', 'crew_plan', '00000000-0000-0000-0000-0000000000a4', current_setting('t.gone')::uuid, 1000, null),
  'no_target', 'a plan payment for a deleted crew has no target');
select is((select count(*)::int from public.billing_unapplied('00000000-0000-0000-0000-0000000000a4')), 1, 'a no_target checkout stays unapplied');
select is(public.paddle_grant('txn_c3', 'crew_credits', '00000000-0000-0000-0000-0000000000a4', current_setting('t.a')::uuid, 2500, null),
  'crew', 'crew credits go to a live crew');
select is(public.paddle_grant('txn_m1', 'my_credits', '00000000-0000-0000-0000-0000000000c1', null, 2500, null), 'user', 'my credits go to the buyer');
select is(public.paddle_grant('txn_x', 'my_credits', gen_random_uuid(), null, 100, null), 'no_target', 'an unknown user has no target');
reset role;
select is((select sum(cents)::int from public.user_credit_grants where user_id = '00000000-0000-0000-0000-0000000000a4'), 1000, 'the buyer''s own sum went up by 1000');
select is((select sum(cents)::int from public.crew_credit_grants where crew_id = current_setting('t.a')::uuid), 3500, 'the crew holds both payments');
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'credits_added'), 2, 'personal grants are not logged to a crew');
select is((select count(*)::int from private.paddle_checkouts where applied_at is not null), 2, 'only applied checkouts are marked');

-- ------------------------------------------------------------------ refunds
set local role service_role;
select is(public.paddle_refund('adj_1', 'txn_plan1', 300), 300, 'a refund removes the cents');
select is(public.paddle_refund('adj_1', 'txn_plan1', 300), 0, 'the same adjustment again removes nothing');
select is(public.paddle_refund('adj_2', 'txn_none', 100), 0, 'a refund of an unknown transaction removes nothing');
select is(public.paddle_refund('adj_3', 'txn_plan1', 0), 0, 'a refund of nothing removes nothing');
select is(public.paddle_refund('adj_u', 'txn_m1', 500), 500, 'a personal refund removes the cents');
select is(public.paddle_pool('crew', current_setting('t.a')::uuid) ->> 'granted_cents', '3200', 'the crew pool is reduced');
select is(public.paddle_pool('user', '00000000-0000-0000-0000-0000000000c1') ->> 'granted_cents', '2000', 'the personal pool is reduced');
reset role;
select is((select count(*)::int from public.crew_credit_grants where paddle_adjustment_id = 'adj_1'), 1, 'one refund row per adjustment');
select is((select cents from public.crew_credit_grants where paddle_adjustment_id = 'adj_1'), -300, 'the refund row is negative');
select is((select (detail ->> 'cents')::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'credits_refunded'), 300,
  'credits_refunded is logged');
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'credits_added'), 2,
  'a refund row logs no credits_added');
select throws_ok($$ insert into public.crew_credit_grants (crew_id, cents) values (current_setting('t.a')::uuid, -5) $$,
  '23514', null, 'a negative crew grant needs an adjustment id');
select throws_ok($$ insert into public.user_credit_grants (user_id, cents) values ('00000000-0000-0000-0000-0000000000c1', -5) $$,
  '23514', null, 'a negative personal grant needs an adjustment id');
select throws_ok($$ insert into public.user_credit_grants (user_id, cents) values ('00000000-0000-0000-0000-0000000000c1', 0) $$,
  '23514', null, 'a zero personal grant is refused');
select ok(private.add_user_credits('00000000-0000-0000-0000-0000000000a3', 700, 'gift', 'admin@example.com') > 0, 'add_user_credits returns the grant id');
select is((select granted_by from public.user_credit_grants where cents = 700), 'admin@example.com', 'add_user_credits records who granted it');

-- ------------------------------------------------------------------ events
set local role service_role;
select is(public.paddle_event_done('evt_1'), false, 'a new event is not done');
select lives_ok($$ select public.paddle_event_mark('evt_1') $$, 'mark an event done');
select is(public.paddle_event_done('evt_1'), true, 'a marked event is done');
select lives_ok($$ select public.paddle_event_mark('evt_1') $$, 'marking twice is harmless');

-- ------------------------------------------------------------------ billing_state and the pool
select is(public.billing_state('00000000-0000-0000-0000-0000000000c1') ->> 'role', 'owner', 'billing_state reads the role');
select is((public.billing_state('00000000-0000-0000-0000-0000000000c1') ->> 'members')::int, 2, 'members is a count');
select is((public.billing_state('00000000-0000-0000-0000-0000000000c1') ->> 'seats')::int, 4, 'billing_state reads the seats');
select is(public.billing_state('00000000-0000-0000-0000-0000000000c1') -> 'subscription' ->> 'paddle_subscription_id', 'sub_A', 'billing_state reads the subscription');
select is((public.billing_state('00000000-0000-0000-0000-0000000000c1') ->> 'comped')::boolean, false, 'a subscribed crew is not comped');
select is((public.billing_state('00000000-0000-0000-0000-0000000000a3') ->> 'comped')::boolean, true, 'a crew with seats and no subscription is comped');
select is(public.billing_state('00000000-0000-0000-0000-0000000000a3') -> 'subscription', 'null'::jsonb, 'a comped crew has no subscription');
select is(public.billing_state('00000000-0000-0000-0000-0000000000a4') -> 'crew_id', 'null'::jsonb, 'someone with no crew has crew_id null');
select is(public.billing_state('00000000-0000-0000-0000-0000000000a4') ->> 'paddle_customer_id', null, 'and no customer yet');
select public.credits_save_key(current_setting('t.a')::uuid, '00000000-0000-0000-0000-0000000000a2', 'hashm1', 'sk-or-m1', '2026-12', 0);
select is(jsonb_array_length(public.paddle_pool('crew', current_setting('t.a')::uuid) -> 'keys'), 1, 'the crew pool lists the crew keys');
select is(public.paddle_pool('crew', current_setting('t.a')::uuid)::text like '%sk-or-m1%', false, 'the pool never carries a secret');

-- ------------------------------------------------------------------ personal credits
select is(public.user_credits_state('00000000-0000-0000-0000-0000000000c1') ->> 'granted_cents', '2000', 'user state holds the granted cents');
select is(public.user_credits_state('00000000-0000-0000-0000-0000000000c1') -> 'key', 'null'::jsonb, 'no personal key yet');
select lives_ok($$ select public.user_credits_save_key('00000000-0000-0000-0000-0000000000c1', 'uh1', 'sk-or-u1', '2026-12', 1.5) $$, 'save a personal key');
select is(public.user_credits_state('00000000-0000-0000-0000-0000000000c1') ->> 'my_key_secret', 'sk-or-u1', 'the owner reads their secret');
select is(public.user_credits_state('00000000-0000-0000-0000-0000000000c1') -> 'key' ->> 'key_hash', 'uh1', 'the key metadata is listed');
select is(public.user_credits_state('00000000-0000-0000-0000-0000000000c1') -> 'key' ? 'key_secret', false, 'the key metadata carries no secret');
select is(jsonb_array_length(public.paddle_pool('user', '00000000-0000-0000-0000-0000000000c1') -> 'keys'), 1, 'the user pool lists the one key');
select public.user_credits_set_disabled('00000000-0000-0000-0000-0000000000c1', true);
select is((public.user_credits_state('00000000-0000-0000-0000-0000000000c1') -> 'key' ->> 'disabled')::boolean, true, 'a personal key is disabled');
select public.user_credits_save_key('00000000-0000-0000-0000-0000000000c1', 'uh2', 'sk-or-u2', '2026-12', 2);
select is((public.user_credits_state('00000000-0000-0000-0000-0000000000c1') -> 'key' ->> 'disabled')::boolean, false, 'saving re-enables');
select public.user_credits_set_month('00000000-0000-0000-0000-0000000000c1', '2027-01', 9.25);
select is((public.user_credits_state('00000000-0000-0000-0000-0000000000c1') -> 'key' ->> 'month_start_usage')::numeric, 9.25, 'set_month moves the start usage');
select throws_ok($$ select public.user_credits_save_key(gen_random_uuid(), 'h', 's', '2026-12', 0) $$, '42501', null, 'a key for an unknown user is refused');
select set_config('t.l1', public.user_credits_take_lease('00000000-0000-0000-0000-0000000000c1')::text, true);
select ok(current_setting('t.l1') <> '', 'the first personal lease returns a token');
select is(public.user_credits_take_lease('00000000-0000-0000-0000-0000000000c1'), null, 'a second lease is refused');
select public.user_credits_release_lease('00000000-0000-0000-0000-0000000000c1', gen_random_uuid());
select is(public.user_credits_take_lease('00000000-0000-0000-0000-0000000000c1'), null, 'a wrong token does not release');
select public.user_credits_release_lease('00000000-0000-0000-0000-0000000000c1', current_setting('t.l1')::uuid);
select ok(public.user_credits_take_lease('00000000-0000-0000-0000-0000000000c1', 5) is not null, 'a released lease can be retaken');
reset role;

-- ------------------------------------------------------------------ users read only their own personal grants
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select is((select array_agg(cents order by id) from public.user_credit_grants), array[2500, -500], 'a user reads only their own grants');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a4')::text, true);
select is((select array_agg(cents) from public.user_credit_grants), array[1000], 'another user reads theirs');
reset role;
select set_config('request.jwt.claims', '{}', true);

-- ------------------------------------------------------------------ my_plan
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select is((public.my_plan() ->> 'own_credits')::boolean, true, 'my_plan: own_credits when the caller has personal grants');
select is(public.my_plan() -> 'crew' -> 'billing' ->> 'status', 'active', 'my_plan: billing status');
select is((public.my_plan() -> 'crew' -> 'billing' ->> 'seats')::int, 4, 'my_plan: billing seats');
select is((public.my_plan() -> 'crew' -> 'billing' ->> 'cancel_at_period_end')::boolean, true, 'my_plan: billing cancel_at_period_end');
select is((public.my_plan() -> 'crew' ->> 'comped')::boolean, false, 'my_plan: a subscribed crew is not comped');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select is((public.my_plan() -> 'crew' ->> 'comped')::boolean, true, 'my_plan: a crew with seats and no subscription is comped');
select is(public.my_plan() -> 'crew' -> 'billing', 'null'::jsonb, 'my_plan: a comped crew has no billing');
select is((public.my_plan() ->> 'own_credits')::boolean, true, 'my_plan: a hand grant counts as own credits');
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is((public.my_plan() ->> 'own_credits')::boolean, false, 'my_plan: no own credits without grants');
reset role;
select set_config('request.jwt.claims', '{}', true);

-- ------------------------------------------------------------------ delete_crew with a live subscription
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.delete_crew() $$, '42501',
  'Cancel the Crew plan in Manage billing first. You can delete the crew once it ends.', 'an active subscription blocks deleting the crew');
reset role;
select is((select count(*)::int from public.crews where id = current_setting('t.a')::uuid), 1, 'the crew is still there');

set local role service_role;
select is(public.paddle_subscription('sub_A', null, null, 'canceled', 4, null, false, '2026-12-10 10:00+00'), 'applied', 'a cancel is applied');
reset role;
select is((select seats from public.crews where id = current_setting('t.a')::uuid), 0, 'a canceled subscription switches the plan off');
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'plan_ended'), 1, 'plan_ended is logged');
select is((select count(*)::int from public.crew_events where crew_id = current_setting('t.a')::uuid and kind = 'plan_started'), 1, 'plan_started was logged once');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select lives_ok($$ select public.delete_crew() $$, 'after the plan ends the captain deletes the crew');
reset role;
select is((select count(*)::int from public.crews where id = current_setting('t.a')::uuid), 0, 'the crew is deleted');
select is((select count(*)::int from public.crew_subscriptions where paddle_subscription_id = 'sub_A'), 0, 'and its subscription row goes with it');

reset role;
select is(public.paddle_grant('txn_nouid', 'crew_plan', null, current_setting('t.b')::uuid, 1000, null), 'crew', 'a plan payment needs no buyer id');
select is(public.paddle_grant('txn_nouid2', 'my_credits', null, null, 1000, null), 'no_target', 'a credit pack still needs a buyer');

select * from finish();
rollback;
