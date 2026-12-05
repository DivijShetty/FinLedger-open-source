-- F02-M-A: make auth provisioning match real GoTrue behaviour.
--
-- API-level testing against the official local Supabase stack exposed two
-- issues that the plain-PostgreSQL harness could not:
--   1. GoTrue inserts the auth.users row with email_confirmed_at NULL and sets
--      it in a follow-up statement, so the insert-time confirmation gate in
--      provision_user() correctly refuses and no profile is created.
--   2. The auth trigger executes as GoTrue's database role. EXECUTE must be
--      granted to that role explicitly; F02-M only revoked it from PUBLIC.
--
-- Both fixes are additive. Existing policy, ownership and ledger behaviour is
-- unchanged. The guarded DO block keeps plain-PostgreSQL replays (no Supabase
-- auth role) valid.

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function private.handle_new_user() to supabase_auth_admin';
  end if;
end $$;

create or replace function private.handle_confirmed_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform private.provision_user(new.id);
  exception when others then
    raise warning 'FinLedger provisioning deferred for %: %', new.id, sqlerrm;
  end;
  return new;
end; $$;
revoke execute on function private.handle_confirmed_user() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function private.handle_confirmed_user() to supabase_auth_admin';
  end if;
end $$;

drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed
  after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function private.handle_confirmed_user();
