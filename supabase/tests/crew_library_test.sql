-- Crew library: shelf rows, publish RPCs and storage rules. Run with `supabase test db`.
begin;
select plan(54);

-- ------------------------------------------------------------------ people
-- cap   captain of "Night shift" (2 seats)     mate  crewmate in it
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

-- The Storage API sets this before deleting; RLS still decides.
select set_config('storage.allow_delete_query', 'true', true);

-- ------------------------------------------------------------------ begin a first publish
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select set_config('t.r1', public.library_begin_publish(null, 'Researcher', '{}', 10)::text, true);
select is((current_setting('t.r1')::jsonb ->> 'version')::int, 1, 'a new entry starts at version 1');
select set_config('t.entry', current_setting('t.r1')::jsonb ->> 'id', true);
select set_config('t.dir', '00000000-0000-0000-0000-00000000c001/' || current_setting('t.entry') || '/', true);
select is((select count(*)::int from public.crew_library), 1, 'the publisher sees their unfinished entry');

reset role;
select is((select publisher_email from public.crew_library where id = current_setting('t.entry')::uuid),
  'mate@example.com', 'the publisher''s email is stamped from auth.users, lowercase');
select is((select publisher_name from public.crew_library where id = current_setting('t.entry')::uuid),
  'Mate Person', 'the publisher''s name is stamped from auth.users');
select is((select version from public.crew_library where id = current_setting('t.entry')::uuid), 0,
  'the entry is version 0 until finished');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select is((select count(*)::int from public.crew_library), 0, 'the captain does not see an unfinished entry');

-- ------------------------------------------------------------------ upload and finish
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ select public.library_finish_publish(current_setting('t.entry')::uuid, 1) $$,
  '55000', null, 'finishing before the upload is refused');
select lives_ok($$ insert into storage.objects (bucket_id, name)
  values ('crew-library', current_setting('t.dir') || 'v1.json.gz') $$, 'the publisher uploads v1');
select throws_ok($$ insert into storage.objects (bucket_id, name)
  values ('crew-library', current_setting('t.dir') || 'x/v1.json.gz') $$,
  '42501', null, 'the publisher cannot upload into a deeper folder');
select throws_ok($$ select public.library_finish_publish(current_setting('t.entry')::uuid, 2) $$,
  '55000', null, 'finishing a version that is not pending is refused');
select lives_ok($$ select public.library_finish_publish(current_setting('t.entry')::uuid, 1) $$, 'the publisher finishes v1');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select is((select version from public.crew_library where id = current_setting('t.entry')::uuid), 1,
  'the captain sees the finished entry at version 1');
select is((select count(*)::int from storage.objects where bucket_id = 'crew-library'), 1,
  'the captain can read the current file');

reset role;
select is((select pending_version from public.crew_library where id = current_setting('t.entry')::uuid), null,
  'finishing clears the pending version');

-- ------------------------------------------------------------------ outsiders and direct writes
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a3')::text, true);
select is((select count(*)::int from public.crew_library), 0, 'an outsider sees no entries');
select throws_ok($$ insert into storage.objects (bucket_id, name)
  values ('crew-library', current_setting('t.dir') || 'v2.json.gz') $$, '42501', null, 'an outsider cannot upload');
select is((select count(*)::int from storage.objects where bucket_id = 'crew-library'), 0,
  'an outsider cannot read v1');
select throws_ok($$ select public.library_begin_publish(current_setting('t.entry')::uuid, 'Mine', '{}', 1) $$,
  'P0002', null, 'an outsider cannot see another crew''s entry to update it');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ update public.crew_library set agent_name = 'Hacked' $$, '42501', null, 'no direct updates');
select throws_ok($$ insert into public.crew_library (crew_id, publisher_id, publisher_email, agent_name)
  values ('00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000a2', 'x@example.com', 'X') $$,
  '42501', null, 'no direct inserts');
select throws_ok($$ delete from public.crew_library $$, '42501', null, 'no direct deletes');

-- ------------------------------------------------------------------ only the publisher updates
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.library_begin_publish(current_setting('t.entry')::uuid, 'Mine', '{}', 1) $$,
  '42501', 'Only the crewmate who published this agent can update it.', 'the captain cannot publish an update');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select throws_ok($$ select public.library_begin_publish(null, '', '{}', 1) $$, '22023', null, 'an empty name is refused');
select throws_ok($$ select public.library_begin_publish(null, 'Big', '{}', 52428801) $$,
  '22023', null, 'a package over 50 MB is refused');
select is((public.library_begin_publish(current_setting('t.entry')::uuid, 'Researcher 2', '{"skills": 1}', 20) ->> 'version')::int,
  2, 'a first update begins version 2');
select is((public.library_begin_publish(current_setting('t.entry')::uuid, 'Researcher 3', '{"skills": 2}', 30) ->> 'version')::int,
  3, 'a retry without finishing begins version 3');
select throws_ok($$ insert into storage.objects (bucket_id, name)
  values ('crew-library', current_setting('t.dir') || 'v2.json.gz') $$,
  '42501', null, 'uploading v2 is refused once v3 is pending');
select is((select agent_name from public.crew_library where id = current_setting('t.entry')::uuid), 'Researcher',
  'crewmates still see version 1 while version 3 is pending');

-- ------------------------------------------------------------------ reading and deleting files
select is((select count(*)::int from storage.objects where name = current_setting('t.dir') || 'v1.json.gz'), 1,
  'the crewmate reads the current v1');
delete from storage.objects where name = current_setting('t.dir') || 'v1.json.gz';
reset role;
select is((select count(*)::int from storage.objects where name = current_setting('t.dir') || 'v1.json.gz'), 1,
  'the current file cannot be deleted');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select lives_ok($$ insert into storage.objects (bucket_id, name)
  values ('crew-library', current_setting('t.dir') || 'v3.json.gz') $$, 'the publisher uploads v3');
select lives_ok($$ select public.library_finish_publish(current_setting('t.entry')::uuid, 3) $$, 'the publisher finishes v3');
select is((select agent_name || '/' || size_bytes || '/' || (summary ->> 'skills') from public.crew_library
  where id = current_setting('t.entry')::uuid), 'Researcher 3/30/2', 'finishing makes the pending details current');
select is((select count(*)::int from storage.objects where name = current_setting('t.dir') || 'v1.json.gz'), 1,
  'the publisher can still see the old v1 (to delete it)');
delete from storage.objects where name = current_setting('t.dir') || 'v1.json.gz';
reset role;
select is((select count(*)::int from storage.objects where name = current_setting('t.dir') || 'v1.json.gz'), 0,
  'the publisher deletes the old v1');

-- ------------------------------------------------------------------ crew stops paying
-- First the crewmate begins v4 and uploads it (pending, not current).
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select public.library_begin_publish(current_setting('t.entry')::uuid, 'Researcher 4', '{}', 40);
insert into storage.objects (bucket_id, name) values ('crew-library', current_setting('t.dir') || 'v4.json.gz');
reset role;
update public.crews set seats = 0 where id = '00000000-0000-0000-0000-00000000c001';
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select is((select count(*)::int from storage.objects where bucket_id = 'crew-library'), 0,
  'the captain of an unpaid crew sees no files, not even a pending one');
delete from storage.objects where name = current_setting('t.dir') || 'v4.json.gz';
reset role;
select is((select count(*)::int from storage.objects where name = current_setting('t.dir') || 'v4.json.gz'), 1,
  'the captain of an unpaid crew cannot delete a pending file');
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select is((select count(*)::int from public.crew_library), 0, 'nobody sees the shelf of an unpaid crew');
select is((select count(*)::int from storage.objects where name = current_setting('t.dir') || 'v3.json.gz'), 0,
  'nobody reads the current file of an unpaid crew');
reset role;
update public.crews set seats = 2 where id = '00000000-0000-0000-0000-00000000c001';

-- ------------------------------------------------------------------ the publisher leaves
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000a2')::text, true);
select lives_ok($$ select public.leave_crew() $$, 'the crewmate leaves');
select is((select count(*)::int from storage.objects where name = current_setting('t.dir') || 'v3.json.gz'), 0,
  'an ex-member cannot read the file');
select is((select count(*)::int from public.crew_library), 0, 'an ex-member sees no entries');

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select is((select count(*)::int from public.crew_library), 1, 'the crew keeps the entry after its publisher leaves');

-- ------------------------------------------------------------------ the captain removes it
select lives_ok($$ select public.library_remove(current_setting('t.entry')::uuid) $$, 'the captain removes the entry');
select is((select count(*)::int from public.crew_library), 0, 'the entry is gone');
delete from storage.objects where name like current_setting('t.dir') || '%';
reset role;
select is((select count(*)::int from storage.objects where bucket_id = 'crew-library'), 0,
  'the captain deletes the files of a removed entry');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.library_begin_publish(current_setting('t.entry')::uuid, 'Again', '{}', 1) $$,
  'P0002', 'This agent isn''t in the crew library any more.', 'updating a removed entry says it is gone');

-- ------------------------------------------------------------------ unfinished cap
-- The captain begins entry e101 and 4 more, then a 6th is refused.
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select set_config('t.e101', public.library_begin_publish(null, 'One too many', '{}', 1) ->> 'id', true);
select set_config('t.u2', public.library_begin_publish(null, 'Unfinished 2', '{}', 1) ->> 'id', true);
select lives_ok($$ select public.library_begin_publish(null, 'Unfinished ' || g, '{}', 1) from generate_series(3, 5) g $$,
  'a publisher may have 5 unfinished entries');
select throws_ok($$ select public.library_begin_publish(null, 'Unfinished 6', '{}', 1) $$,
  '54000', 'Finish or remove your unfinished library uploads first.', 'a 6th unfinished entry is refused');
select lives_ok($$ select public.library_begin_publish(current_setting('t.u2')::uuid, 'Unfinished 2', '{}', 1) $$,
  'retrying one of the 5 unfinished entries is still allowed');
select lives_ok($$ insert into storage.objects (bucket_id, name)
  values ('crew-library', '00000000-0000-0000-0000-00000000c001/' || current_setting('t.e101') || '/v1.json.gz') $$,
  'the captain uploads entry e101');

-- ------------------------------------------------------------------ 100 entries
reset role;
insert into public.crew_library (crew_id, publisher_id, publisher_email, agent_name, version)
  select '00000000-0000-0000-0000-00000000c001', '00000000-0000-0000-0000-0000000000a3', 'out@example.com', 'Agent ' || g, 1
  from generate_series(1, 100) g;

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000c1')::text, true);
select throws_ok($$ select public.library_finish_publish(current_setting('t.e101')::uuid, 1) $$,
  '54000', 'The crew library is full (100 agents).', 'the 101st agent cannot be finished');
select lives_ok($$ select public.library_remove(current_setting('t.u2')::uuid) $$,
  'the captain removes one unfinished entry (now 4)');
select throws_ok($$ select public.library_begin_publish(null, 'Another', '{}', 1) $$,
  '54000', 'The crew library is full (100 agents).', 'a new entry is refused early when the library is full');

select * from finish();
rollback;
