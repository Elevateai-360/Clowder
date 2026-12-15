-- public.rls_auto_enable() is the SECURITY DEFINER event-trigger function behind Supabase's
-- "automatically enable RLS" setting (event trigger ensure_rls). It is created by the platform, not by
-- these migrations, and like every new function it was executable by PUBLIC, so the linter reports it
-- as callable through /rest/v1/rpc by anon and signed-in users. Nobody needs to call it directly: an
-- event trigger fires without an EXECUTE grant. Guarded so local stacks without the function still apply.
do $$
begin
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'rls_auto_enable' and p.pronargs = 0
  ) then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end;
$$;
