-- Mobile relay: tables, RLS and the desktop RPCs. Run with `supabase test db`.
begin;
select plan(39);

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000b1', 'mra@example.com', now(), '{}'),
  ('00000000-0000-0000-0000-0000000000b2', 'mrb@example.com', now(), '{}');

-- ------------------------------------------------------------------ pairing
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
select set_config('t.p1', (public.mobile_pair_start('desk-a', 'hash-1')::jsonb ->> 'id'), true);
select ok((public.mobile_pair_start('desk-a', 'hash-0')::jsonb ->> 'expires_at')::timestamptz > now() + interval '4 minutes',
  'pair_start returns an expiry about 5 minutes out');
reset role;
select is((select state from public.mobile_pairings where id = current_setting('t.p1')::uuid), 'expired',
  'a newer pair_start expires the older pending row');
select set_config('t.p2', (select id::text from public.mobile_pairings where code_hash = 'hash-0'), true);

-- an unclaimed row cannot be decided
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
select throws_ok($$ select public.mobile_pair_decide(current_setting('t.p2')::uuid, true) $$, 'P0002',
  'This pairing is no longer waiting.', 'deciding an unclaimed pairing raises P0002');

-- service role claims it, then the owner approves
reset role;
update public.mobile_pairings set state = 'claimed', device_name = 'Pixel', platform = 'android'
  where id = current_setting('t.p2')::uuid;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
select lives_ok($$ select public.mobile_pair_decide(current_setting('t.p2')::uuid, true) $$, 'approve a claimed pairing');
select is((select count(*)::int from public.mobile_devices where name = 'Pixel' and platform = 'android' and token_hash is null), 1,
  'approve creates one device with no token yet');
select is((select state from public.mobile_pairings where id = current_setting('t.p2')::uuid), 'approved', 'pairing is approved');
select is((select device_id from public.mobile_pairings where id = current_setting('t.p2')::uuid),
  (select id from public.mobile_devices where name = 'Pixel'), 'pairing points at the device');
select throws_ok($$ select public.mobile_pair_decide(current_setting('t.p2')::uuid, false) $$, 'P0002',
  'This pairing is no longer waiting.', 'an approved pairing cannot be decided again');

-- decline path
select set_config('t.p3', (public.mobile_pair_start('desk-a', 'hash-3')::jsonb ->> 'id'), true);
reset role;
update public.mobile_pairings set state = 'claimed', device_name = 'iPhone', platform = 'ios' where code_hash = 'hash-3';
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
select public.mobile_pair_decide(current_setting('t.p3')::uuid, false);
select is((select state from public.mobile_pairings where code_hash = 'hash-3'), 'declined', 'decline sets declined');
select is((select count(*)::int from public.mobile_devices where name = 'iPhone'), 0, 'decline creates no device');

-- an expired claim: past the 5 minute grace it cannot mint a device; inside it, it can
reset role;
insert into public.mobile_pairings (owner, desktop_id, code_hash, state, device_name, platform, expires_at) values
  ('00000000-0000-0000-0000-0000000000b1', 'desk-a', 'hash-old', 'claimed', 'Stale', 'android', now() - interval '11 minutes'),
  ('00000000-0000-0000-0000-0000000000b1', 'desk-a', 'hash-grace', 'claimed', 'Grace', 'ios', now() - interval '3 minutes');
select set_config('t.old', (select id::text from public.mobile_pairings where code_hash = 'hash-old'), true);
select set_config('t.grace', (select id::text from public.mobile_pairings where code_hash = 'hash-grace'), true);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
select throws_ok($$ select public.mobile_pair_decide(current_setting('t.old')::uuid, true) $$, 'P0002',
  'This pairing is no longer waiting.', 'a claim 11 minutes past expiry cannot be approved');
select is((select count(*)::int from public.mobile_devices where name = 'Stale'), 0, 'no device is created for the stale claim');
select lives_ok($$ select public.mobile_pair_decide(current_setting('t.grace')::uuid, true) $$, 'a claim 3 minutes past expiry is still approvable');
select is((select count(*)::int from public.mobile_devices where name = 'Grace'), 1, 'the in-grace approval creates the device');

-- ------------------------------------------------------------------ publish
select public.mobile_publish('desk-a', '{"n":1}', '[{"kind":"reply","agent":"Brody","title":"t1","body":"b","ref":"r"}]');
select public.mobile_publish('desk-a', '{"n":2}', '[{"kind":"error","agent":"Brody","title":"t2"}]');
select is((select count(*)::int from public.mobile_snapshots), 1, 'two publishes keep one snapshot row');
select is((select payload ->> 'n' from public.mobile_snapshots), '2', 'the snapshot holds the latest payload');
select is((select count(*)::int from public.mobile_events), 2, 'events are appended');

reset role;
insert into public.mobile_events (owner, desktop_id, kind, title, at)
  values ('00000000-0000-0000-0000-0000000000b1', 'desk-a', 'task', 'old', now() - interval '15 days');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
select public.mobile_publish('desk-a', '{"n":3}', '[]');
select is((select count(*)::int from public.mobile_events where title = 'old'), 0, 'an event 15 days old is pruned by the next publish');
select is((select count(*)::int from public.mobile_events), 2, 'recent events survive');

-- ------------------------------------------------------------------ commands
reset role;
select set_config('t.dev', (select id::text from public.mobile_devices where name = 'Pixel'), true);
insert into public.mobile_commands (owner, desktop_id, device_id, op_id, kind, target)
  values ('00000000-0000-0000-0000-0000000000b1', 'desk-a', current_setting('t.dev')::uuid, 'op1', 'stop', 'x');
select throws_ok($$ insert into public.mobile_commands (owner, desktop_id, device_id, op_id, kind, target)
  values ('00000000-0000-0000-0000-0000000000b1', 'desk-a', current_setting('t.dev')::uuid, 'op1', 'stop', 'x') $$,
  '23505', null, 'the same (device_id, op_id) cannot be inserted twice');
select set_config('t.cmd', (select id::text from public.mobile_commands where op_id = 'op1'), true);
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
select public.mobile_command_finish(current_setting('t.cmd')::uuid, 'done', 'ok');
select public.mobile_command_finish(current_setting('t.cmd')::uuid, 'rejected', 'late');
select is((select state || '/' || result from public.mobile_commands where id = current_setting('t.cmd')::uuid), 'done/ok',
  'finishing a done command changes nothing');

-- ------------------------------------------------------------------ devices
select is((select count(*)::int from public.mobile_devices_list('desk-a') where name = 'Pixel'), 1, 'the device is listed');
reset role;
update public.mobile_devices set push_token = 'fcm-token' where id = current_setting('t.dev')::uuid;
insert into public.mobile_commands (owner, desktop_id, device_id, op_id, kind, target)
  values ('00000000-0000-0000-0000-0000000000b1', 'desk-a', current_setting('t.dev')::uuid, 'op-queued', 'agent.pause', 'x');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b1')::text, true);
select public.mobile_device_revoke(current_setting('t.dev')::uuid);
select is((select count(*)::int from public.mobile_devices_list('desk-a') where name = 'Pixel'), 0, 'a revoked device leaves the list');
select isnt((select revoked_at from public.mobile_devices where id = current_setting('t.dev')::uuid), null, 'revoke sets revoked_at');
select is((select state || '/' || result from public.mobile_commands where op_id = 'op-queued'), 'expired/Phone was unpaired',
  'revoke expires the commands the phone still had queued');
select is((select state from public.mobile_commands where op_id = 'op1'), 'done', 'revoke leaves finished commands alone');
select is((select push_token from public.mobile_devices where id = current_setting('t.dev')::uuid), null, 'revoke clears the push token');
select is((select count(*)::int from public.mobile_snapshots), 1, 'the snapshot stays while another phone is still paired');
select public.mobile_device_revoke((select id from public.mobile_devices where name = 'Grace'));
select is((select count(*)::int from public.mobile_snapshots) + (select count(*)::int from public.mobile_events), 0,
  'revoking the last live phone deletes the desktop''s snapshot and events');
select public.mobile_publish('desk-a', '{"n":9}', '[{"kind":"reply","agent":"Brody","title":"late"}]');
select is((select count(*)::int from public.mobile_snapshots) + (select count(*)::int from public.mobile_events), 0,
  'a publish with no live phone is a no-op and does not bring the rows back');
select throws_ok($$ select public.mobile_device_revoke_core(current_setting('t.dev')::uuid) $$, '42501', null,
  'the shared revoke function is not callable by signed-in users');

-- ------------------------------------------------------------------ isolation
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000b2')::text, true);
select is((select count(*)::int from (
  select 1 from public.mobile_pairings union all select 1 from public.mobile_devices
  union all select 1 from public.mobile_snapshots union all select 1 from public.mobile_events
  union all select 1 from public.mobile_commands) s), 0, 'B sees none of A''s rows in any of the five tables');
set local role anon;
select throws_ok($$ select count(*) from public.mobile_pairings $$, '42501', null, 'anon cannot read the relay tables');

-- ------------------------------------------------------------------ token delivery
reset role;
select set_config('t.pair', (select id::text from public.mobile_pairings where code_hash = 'hash-0'), true);
set local role service_role;
select is((public.mobile_deliver_token(current_setting('t.pair')::uuid, 'tokhash-1')::jsonb ->> 'device_id')::uuid,
  (select id from public.mobile_devices where name = 'Pixel'), 'first delivery returns the device id');
select is(public.mobile_deliver_token(current_setting('t.pair')::uuid, 'tokhash-2'), null, 'second delivery returns null');
select is((select token_hash from public.mobile_devices where name = 'Pixel'), 'tokhash-1', 'the stored hash is the first one');
select is((select token_delivered from public.mobile_pairings where id = current_setting('t.pair')::uuid), true, 'pairing is marked delivered');
select is(public.mobile_deliver_token((select id from public.mobile_pairings where code_hash = 'hash-1'), 'tokhash-3'), null,
  'a pairing that is not approved returns null');
set local role authenticated;
select throws_ok($$ select public.mobile_deliver_token(current_setting('t.pair')::uuid, 'x') $$, '42501', null,
  'an authenticated user cannot execute it');
reset role;

select * from finish();
rollback;
