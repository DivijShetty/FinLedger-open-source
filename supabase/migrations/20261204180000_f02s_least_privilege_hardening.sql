-- F02-S: least-privilege hardening ---------------------------------------------
-- The Supabase platform seeds ALTER DEFAULT PRIVILEGES so every new object in
-- public grants broad rights to anon and authenticated. RLS already blocked
-- row access, but the roles still held table-wide TRUNCATE / TRIGGER /
-- REFERENCES, anonymous DML grants, sequence rights, direct ledger mutations
-- on some tables and PUBLIC EXECUTE on internal functions.
--
-- This migration narrows current objects and the defaults used for future
-- objects created by the migration-owner role (current_user at apply time,
-- postgres on Supabase). RLS policies, composite ownership FKs, SECURITY
-- DEFINER implementations and the SECURITY INVOKER RPC surface are unchanged.
-- Supabase-managed schemas (auth, storage, realtime, ...) are not touched.
--
-- Every statement is guarded so the pre-F02-M replay used by the rollback
-- harness stays valid when F02-M objects are absent.

-- 1. Client roles lose every direct grant on administrative tables. ------------
revoke all on table public.ledger_requests from anon, authenticated;
revoke insert, update, delete on table public.ledger_requests from anon, authenticated;

revoke all on table public.audit_logs from anon;
revoke truncate, trigger, references on table public.audit_logs from authenticated;
revoke insert, update, delete on table public.audit_logs from authenticated;

do $$
begin
  if to_regclass('public.app_config') is not null then
    execute 'revoke all on table public.app_config from anon, authenticated';
  end if;
  if to_regclass('public.app_memberships') is not null then
    execute 'revoke all on table public.app_memberships from anon, authenticated';
  end if;
  if to_regclass('public.invites') is not null then
    execute 'revoke all on table public.invites from anon, authenticated';
  end if;
end $$;

-- 2. Identity tables keep only the column-level edits the UI performs. --------
revoke all on table public.profiles from anon;
revoke truncate, trigger, references on table public.profiles from authenticated;
revoke insert, update, delete on table public.profiles from authenticated;

revoke all on table public.user_preferences from anon;
revoke truncate, trigger, references on table public.user_preferences from authenticated;
revoke insert, update, delete on table public.user_preferences from authenticated;

-- A table-level REVOKE also drops matching column grants, so restore exactly
-- the two column-level edits the settings UI performs.
grant update (display_name, avatar_url) on table public.profiles to authenticated;
grant update (theme, default_account_id) on table public.user_preferences to authenticated;

-- 3. Accounts and categories keep intended mutations, lose bulk/relational rights.
revoke all on table public.accounts from anon;
revoke truncate, trigger, references on table public.accounts from authenticated;

revoke all on table public.categories from anon;
revoke truncate, trigger, references on table public.categories from authenticated;

-- 4. Ledger tables are read-only for clients; writes go through RPCs only. -----
revoke all on table public.transactions from anon, authenticated;
grant select on table public.transactions to authenticated;

revoke all on table public.transaction_entries from anon, authenticated;
grant select on table public.transaction_entries to authenticated;

-- 5. Derived balance view: select only for signed-in users. --------------------
revoke all on table public.account_balances from anon, authenticated;
grant select on table public.account_balances to authenticated;

-- 6. Sequences are only advanced by DEFINER code owned by the migration owner.
revoke all on all sequences in schema public from anon, authenticated;

-- 7. Function execution ---------------------------------------------------------
-- Strip PUBLIC and anon from every FinLedger function. PUBLIC EXECUTE is the
-- PostgreSQL default and would make every future helper callable anonymously.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as signature
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
  loop
    execute format('revoke execute on function %s from public, anon', f.signature);
  end loop;
end $$;

-- Keep authenticated execution only where the app legitimately needs it. All of
-- these are called from RLS policies or from SECURITY INVOKER public wrappers.
-- Everything else stays executable by the owner only (plus explicit grants to
-- service_role / supabase_auth_admin below).
do $$
declare signature text;
begin
  foreach signature in array array[
    'public.set_updated_at()',
    'private.access_granted()',
    'private.account_lock()',
    'private.audit_row()',
    'private.can_register(uuid)',
    'private.category_selection_guard()',
    'private.check_refs(uuid,uuid,uuid)',
    'private.claim_request(uuid,uuid,text,uuid,jsonb)',
    'private.finish_request(uuid,uuid,text,uuid,jsonb,uuid)',
    'private.handle_confirmed_user()',
    'private.handle_new_user()',
    'private.ledger_guard()',
    'private.provision_user(uuid)',
    'private.registration_mode()',
    'private.refunded_total(uuid)',
    'private.request_fingerprint(jsonb)',
    'private.require_owner()',
    'private.trg_check_entry()',
    'private.trg_check_transaction()',
    'private.write_entries(uuid,uuid,jsonb,uuid[])'
  ] loop
    if to_regprocedure(signature) is not null then
      execute format('revoke execute on function %s from authenticated', signature);
    end if;
  end loop;
end $$;

-- Deferred invariant triggers are evaluated at COMMIT in the caller's context,
-- so the two helpers they invoke must stay executable by authenticated. The
-- trigger functions themselves are not privilege-checked at fire time.
grant execute on function private.check_refund_cap(uuid) to authenticated, service_role;

-- 8. Future objects created by the migration-owner role -------------------------
-- The hidden platform default grants are what produced the exposure above.
-- Narrow them so a forgotten explicit GRANT fails closed instead of open:
--   * no anon privileges at all;
--   * authenticated keeps ordinary DML on tables (RLS still scopes rows) but
--     never TRUNCATE / TRIGGER / REFERENCES;
--   * no client sequence rights;
--   * no PUBLIC / anon / authenticated EXECUTE on new functions;
--   * service_role defaults stay intact for administrative tooling.
do $$
begin
  execute format(
    'alter default privileges for role %I in schema public revoke all on tables from anon',
    current_user);
  execute format(
    'alter default privileges for role %I in schema public revoke truncate, trigger, references on tables from authenticated',
    current_user);
  execute format(
    'alter default privileges for role %I in schema public revoke all on sequences from anon, authenticated',
    current_user);
  execute format(
    'alter default privileges for role %I in schema public revoke execute on functions from public, anon, authenticated',
    current_user);
  -- If every entry were revoked the pg_default_acl row would disappear, the
  -- new function's ACL would be NULL, and PostgreSQL would restore the
  -- built-in PUBLIC EXECUTE. Keep service_role's default entry so the intent
  -- stays recorded (the event trigger below enforces it either way).
  execute format(
    'alter default privileges for role %I in schema public grant execute on functions to service_role',
    current_user);
end $$;

-- 8b. Creation-time guard for future functions. ALTER DEFAULT PRIVILEGES
-- cannot remove the built-in PUBLIC EXECUTE default on functions (revoking the
-- last entry deletes the pg_default_acl row and the built-in default returns),
-- so strip client execution whenever a routine is created in the app schemas.
-- Migrations must grant explicitly whatever a new function legitimately needs.
create or replace function private.harden_new_functions() returns event_trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare obj record;
begin
  for obj in
    select objid from pg_event_trigger_ddl_commands()
     where object_type in ('function', 'procedure')
       and schema_name in ('public', 'private')
  loop
    execute format('revoke execute on routine %s from public, anon, authenticated',
                   obj.objid::regprocedure);
  end loop;
end $$;
revoke all on function private.harden_new_functions() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = current_user and rolsuper) then
    begin
      execute 'drop event trigger if exists finledger_function_hardening';
      execute $et$
        create event trigger finledger_function_hardening on ddl_command_end
        when tag in ('CREATE FUNCTION', 'CREATE PROCEDURE')
        execute function private.harden_new_functions()
      $et$;
    exception when insufficient_privilege then
      raise warning 'F02-S: event trigger skipped (insufficient privilege); new functions must revoke client EXECUTE explicitly';
    end;
  else
    raise warning 'F02-S: migration owner is not superuser; new functions must revoke client EXECUTE explicitly';
  end if;
end $$;

-- 9. GoTrue still needs EXECUTE to fire the provisioning triggers. --------------
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    if to_regprocedure('private.handle_new_user()') is not null then
      execute 'grant execute on function private.handle_new_user() to supabase_auth_admin';
    end if;
    if to_regprocedure('private.handle_confirmed_user()') is not null then
      execute 'grant execute on function private.handle_confirmed_user() to supabase_auth_admin';
    end if;
  end if;
end $$;
