-- Mobile relay: the push trigger on mobile_events. Run with `supabase test db`.
-- pg_net queues each call in net.http_request_queue until its worker sends it; the worker cannot see
-- uncommitted rows, so inside this transaction the queue shows exactly what the trigger enqueued.
begin;
select plan(10);

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'mpush@example.com', now(), '{}');
-- publishing only stores rows while the desktop has a live phone
insert into public.mobile_devices (owner, desktop_id, name, platform)
  values ('00000000-0000-0000-0000-0000000000c1', 'desk-p', 'Pixel', 'android');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);

-- no vault secrets yet: the insert (and mobile_publish) must still succeed, and nothing is queued
select lives_ok($$ select public.mobile_publish('desk-p', '{}'::jsonb,
  '[{"kind":"needs-you","agent":"Scout","title":"Needs a look","body":"PRIVATE BODY","ref":"t1"}]'::jsonb) $$,
  'publishing a needs-you event works with no vault secrets');
select is((select count(*)::int from public.mobile_events where owner = '00000000-0000-0000-0000-0000000000c1' and kind = 'needs-you'), 1,
  'the event was stored');
reset role;
select is((select count(*)::int from net.http_request_queue), 0, 'no secrets, no request queued');

-- with both secrets, a needs-you event queues one request
select vault.create_secret('https://example.test/functions/v1/mobile-push', 'mobile_push_url');
select vault.create_secret('hook-secret-1', 'mobile_push_secret');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.mobile_publish('desk-p', '{}'::jsonb,
  '[{"kind":"needs-you","agent":"Scout","title":"Needs a look","body":"PRIVATE BODY","ref":"t2"}]'::jsonb);
reset role;
select is((select count(*)::int from net.http_request_queue where url = 'https://example.test/functions/v1/mobile-push'), 1,
  'a needs-you event queues one request');
select is((select headers ->> 'x-push-secret' from net.http_request_queue limit 1), 'hook-secret-1', 'the request carries x-push-secret');
select is((select convert_from(body, 'utf8')::jsonb -> 'record' ->> 'agent' from net.http_request_queue limit 1), 'Scout',
  'the request carries the event record');
select ok((select convert_from(body, 'utf8') from net.http_request_queue limit 1) not like '%PRIVATE BODY%',
  'the event body is not sent to the function');

-- error and routine queue; reply and task do not
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.mobile_publish('desk-p', '{}'::jsonb,
  '[{"kind":"error","agent":"Scout","title":"Failed","body":"b","ref":"t3"},{"kind":"routine","agent":"Scout","title":"Done","body":"b","ref":"t4"}]'::jsonb);
reset role;
select is((select count(*)::int from net.http_request_queue), 3, 'error and routine events queue requests');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select public.mobile_publish('desk-p', '{}'::jsonb,
  '[{"kind":"reply","agent":"Scout","title":"Hi","body":"b","ref":"t5"},{"kind":"task","agent":"Scout","title":"Task","body":"b","ref":"t6"}]'::jsonb);
reset role;
select is((select count(*)::int from net.http_request_queue), 3, 'reply and task events queue nothing');

-- the trigger function is not callable by app roles
select is((select has_function_privilege('authenticated', 'public.mobile_events_push()', 'execute')), false,
  'authenticated cannot execute the trigger function');

select * from finish();
rollback;
