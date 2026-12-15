-- Mobile relay: Android push hook. After a needs-you, error or routine event lands in mobile_events, the
-- database calls the `mobile-push` Edge Function through pg_net. The function decides who gets a push.
--
-- Nothing here hardcodes the function URL or the shared secret. Create two Vault secrets at deploy time
-- (SQL editor, as postgres):
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/mobile-push', 'mobile_push_url');
--   select vault.create_secret('<same value as the MOBILE_PUSH_SECRET function secret>', 'mobile_push_secret');
-- If either is missing the trigger does nothing. It never fails the insert, so mobile_publish keeps working.

create extension if not exists pg_net with schema extensions;

create function public.mobile_events_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  hook_url text;
  hook_secret text;
begin
  if new.kind not in ('needs-you', 'error', 'routine') then
    return null;
  end if;
  begin
    select s.decrypted_secret into hook_url from vault.decrypted_secrets s where s.name = 'mobile_push_url';
    select s.decrypted_secret into hook_secret from vault.decrypted_secrets s where s.name = 'mobile_push_secret';
    if coalesce(hook_url, '') = '' or coalesce(hook_secret, '') = '' then
      return null;
    end if;
    -- The event body stays out of the request: pushes carry the agent and title only.
    perform net.http_post(
      url := hook_url,
      body := jsonb_build_object('type', 'INSERT', 'record', to_jsonb(new) - 'body'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', hook_secret)
    );
  exception when others then
    null; -- a push problem must never fail the insert
  end;
  return null;
end;
$$;

revoke all on function public.mobile_events_push() from public, anon, authenticated;

create trigger mobile_events_push
  after insert on public.mobile_events
  for each row execute function public.mobile_events_push();
