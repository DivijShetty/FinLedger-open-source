-- F02-M emergency rollback / recovery (test and staging only).
-- NEVER run this against the operational Supabase project without explicit
-- owner approval and a verified backup. It restores the pre-F02-M
-- allowlist-only authorization model and drops every F02-M object.
--
-- Financial data is untouched: no ledger, account, category, audit or request
-- table is dropped or rewritten. Users admitted after F02-M keep their data but
-- lose access, because access reverts to app_allowlist membership.
--
-- Forward recovery: re-apply supabase/migrations/20261204143000_*.sql and
-- 20261204160000_*.sql in order, then 20261204180000_*.sql (F02-S). The backfill
-- re-admits every profile as an active 'migration' membership, the confirmation
-- trigger is recreated, and the F02-S privilege hardening is restored. The
-- rollback below intentionally does not reverse F02-S: on a database that
-- already applied it, that migration stays forward-only and must be re-run last.

begin;

-- 0. Remove the F02-M-A confirmation trigger before its function can be
--    dropped (the trigger depends on it). Also restore the trigger-function
--    grant for GoTrue's role so post-rollback signups keep provisioning.
drop trigger if exists on_auth_user_confirmed on auth.users;
drop function if exists private.handle_confirmed_user();
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    execute 'grant execute on function private.handle_new_user() to supabase_auth_admin';
  end if;
end $$;

-- 1. Client-facing RPC first (depends on private.access_state).
drop function if exists public.access_state();

-- 2. Authorization helpers introduced by F02-M.
drop function if exists private.access_state();

-- 3. F02-M tables. Dropping app_memberships also drops its audit trigger;
--    dropping app_config also drops its updated_at trigger. Audit history rows
--    already written to public.audit_logs are retained.
drop table if exists public.invites;
drop table if exists public.app_memberships;
drop table if exists public.app_config;

-- 4. Restore the migration-3 allowlist-only authorization body. CREATE OR
--    REPLACE keeps the OID, so all existing RLS policies bind to this body.
create or replace function private.is_allowed() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (
    select 1 from auth.users u
    join public.app_allowlist a on a.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null
  );
$$;
revoke execute on function private.is_allowed() from public, anon;
grant execute on function private.is_allowed() to authenticated, service_role;

-- 5. Restore the migration-3 provisioning chain (no lock, no membership).
create or replace function private.provision_user(p_uid uuid) returns boolean
language plpgsql security definer set search_path = public, auth as $$
declare u record;
begin
  select id, lower(email) as email, email_confirmed_at, raw_user_meta_data into u from auth.users where id = p_uid;
  if not found or u.email_confirmed_at is null
     or not exists (select 1 from public.app_allowlist where email = u.email) then
    return false;
  end if;
  if exists (select 1 from public.profiles where id = p_uid) then return true; end if;
  insert into public.profiles(id, email, display_name, avatar_url)
  values (p_uid, u.email,
          left(coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'), 80),
          left(u.raw_user_meta_data ->> 'avatar_url', 500));
  insert into public.user_preferences(user_id) values (p_uid);
  insert into public.categories(user_id, name, kind, is_living_expense)
  select p_uid, c.name, 'expense', c.living from (values
    ('Food & Groceries', true), ('Transport', true), ('Shopping', true), ('Entertainment', true),
    ('Subscriptions', true), ('Mobile & Internet', true), ('Healthcare', true), ('Education', true),
    ('Career', true), ('Family', true), ('Rent', true), ('Utilities', true),
    ('Loan Interest', false), ('Other', true)) as c(name, living);
  insert into public.categories(user_id, name, kind)
  select p_uid, n, 'income' from unnest(array['Salary','Freelance','Business','Interest','Gifts','Other']) as n;
  return true;
end; $$;
revoke execute on function private.provision_user(uuid) from public, anon, authenticated;

create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform private.provision_user(new.id); return new; end; $$;
revoke execute on function private.handle_new_user() from public, anon, authenticated;

commit;
