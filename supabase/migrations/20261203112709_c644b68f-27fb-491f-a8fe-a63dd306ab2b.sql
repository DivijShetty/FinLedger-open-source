
-- 1. Fail-closed owner allowlist ------------------------------------------------
drop function if exists public.complete_onboarding(text, jsonb);
drop function if exists private.claim_for_onboarding();
drop function if exists private.claim_allowlist();

drop policy if exists "Allowed users see their own allowlist entry" on public.app_allowlist;
revoke all on public.app_allowlist from anon, authenticated;
grant all on public.app_allowlist to service_role;
comment on table public.app_allowlist is 'Owner allowlist. Managed only by an administrator in the Supabase dashboard. Empty = nobody has access.';

-- Trusted identity: confirmed email from auth.users, never JWT/user metadata.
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

-- Provisioning only for allowlisted, confirmed users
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

create or replace function private.provision_self() returns boolean
language sql security definer set search_path = public as $$ select private.provision_user(auth.uid()); $$;
revoke execute on function private.provision_self() from public, anon;
grant execute on function private.provision_self() to authenticated;

create or replace function public.ensure_profile() returns boolean
language sql security invoker set search_path = public as $$ select private.provision_self(); $$;
revoke execute on function public.ensure_profile() from public, anon;
grant execute on function public.ensure_profile() to authenticated;

-- 2. No direct ledger writes for clients ----------------------------------------
revoke insert, update, delete on public.transactions from authenticated, anon;
revoke insert, update, delete on public.transaction_entries from authenticated, anon;
drop policy if exists "Users create own transactions" on public.transactions;
drop policy if exists "Users update own transactions" on public.transactions;
drop policy if exists "Users create own entries" on public.transaction_entries;
drop policy if exists "Users delete own entries" on public.transaction_entries;

-- Guard no longer trusts any session variable: client roles can never write.
create or replace function private.ledger_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'Ledger changes must go through FinLedger functions';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end; $$;

drop function if exists public.post_transaction(public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid);
drop function if exists public.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]);
drop function if exists public.void_transaction(uuid);
drop function if exists private.mark_onboarded(text);

-- Idempotency key
alter table public.transactions add column client_request_id uuid;
create unique index transactions_user_request_uidx on public.transactions(user_id, client_request_id) where client_request_id is not null;

-- Audit: skip only cascades from a removed profile, audit everything else
create or replace function private.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.profiles where id = old.user_id) then return null; end if;
  insert into public.audit_logs(user_id, table_name, row_id, action, before, after)
  values (case when tg_op = 'DELETE' then old.user_id else new.user_id end, tg_table_name,
          case when tg_op = 'DELETE' then old.id else new.id end, tg_op,
          case when tg_op = 'INSERT' then null else to_jsonb(old) end,
          case when tg_op = 'DELETE' then null else to_jsonb(new) end);
  return null;
end; $$;
revoke execute on function private.audit_row() from public, anon, authenticated;

-- 3. Refund cap inside the invariant check --------------------------------------
create or replace function private.check_refund_cap(p_id uuid) returns void
language plpgsql set search_path = public as $$
declare t public.transactions%rowtype; orig bigint; refunded bigint;
begin
  select * into t from public.transactions where id = p_id;
  if not found or t.type <> 'refund' or t.refund_of_id is null then return; end if;
  select -coalesce(sum(e.amount_paise), 0) into orig
    from public.transaction_entries e join public.transactions o on o.id = e.transaction_id
    where o.id = t.refund_of_id and o.status = 'posted';
  select coalesce(sum(e.amount_paise), 0) into refunded
    from public.transaction_entries e join public.transactions r on r.id = e.transaction_id
    where r.refund_of_id = t.refund_of_id and r.type = 'refund' and r.status = 'posted';
  if refunded > orig then
    raise exception 'Refunds (%) exceed the original expense (%)', refunded, orig;
  end if;
end; $$;

create or replace function private.trg_check_transaction() returns trigger
language plpgsql set search_path = public as $$
begin perform private.check_transaction(new.id); perform private.check_refund_cap(new.id); return null; end; $$;

create or replace function private.trg_check_entry() returns trigger
language plpgsql set search_path = public as $$
declare v uuid := case when tg_op = 'DELETE' then old.transaction_id else new.transaction_id end;
begin perform private.check_transaction(v); perform private.check_refund_cap(v); return null; end; $$;

grant execute on function private.check_refund_cap(uuid) to service_role;

-- 4. Privileged implementations (private, not exposed) --------------------------
create or replace function private.require_owner() returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v uuid := auth.uid();
begin
  if v is null or not private.is_allowed() then raise exception 'Not authorized'; end if;
  return v;
end; $$;

create or replace function private.write_entries(p_uid uuid, p_txn uuid, p_entries jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare e jsonb; ids uuid[]; n_locked int;
begin
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) = 0 or jsonb_array_length(p_entries) > 4 then
    raise exception 'Between one and four entries are required'; end if;
  for e in select value from jsonb_array_elements(p_entries) loop
    if jsonb_typeof(e -> 'amount_paise') is distinct from 'number' or (e ->> 'amount_paise') !~ '^-?[0-9]{1,15}$' then
      raise exception 'Amounts must be whole paise'; end if;
  end loop;
  select array_agg(distinct (value ->> 'account_id')::uuid) into ids from jsonb_array_elements(p_entries);
  -- Lock the involved accounts (serialises concurrent writes) and confirm ownership.
  select count(*) into n_locked from (
    select 1 from public.accounts where id = any(ids) and user_id = p_uid and archived_at is null for update) x;
  if n_locked <> coalesce(array_length(ids, 1), 0) then raise exception 'Unknown or archived account'; end if;
  for e in select value from jsonb_array_elements(p_entries) loop
    insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise)
    values (p_txn, p_uid, (e ->> 'account_id')::uuid, (e ->> 'amount_paise')::bigint);
  end loop;
end; $$;

create or replace function private.check_refs(p_uid uuid, p_category_id uuid, p_refund_of_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_category_id is not null and not exists (select 1 from public.categories where id = p_category_id and user_id = p_uid) then
    raise exception 'Unknown category'; end if;
  if p_refund_of_id is not null then
    perform 1 from public.transactions where id = p_refund_of_id and user_id = p_uid for update;
    if not found then raise exception 'Unknown original transaction'; end if;
  end if;
end; $$;

create or replace function private.post_transaction(
  p_request_id uuid, p_type public.txn_type, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text, p_tags text[], p_refund_of_id uuid
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); v_id uuid;
begin
  if p_request_id is null then raise exception 'A request id is required'; end if;
  if p_type = 'opening_balance' then raise exception 'Opening balances are set during onboarding'; end if;
  if coalesce(array_length(p_tags, 1), 0) > 20 then raise exception 'Too many tags'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_request_id::text, 0));
  select id into v_id from public.transactions where user_id = v_uid and client_request_id = p_request_id;
  if found then return v_id; end if; -- duplicate request: return the original
  perform private.check_refs(v_uid, p_category_id, p_refund_of_id);
  insert into public.transactions(user_id, type, occurred_at, category_id, merchant, payment_method, description, tags, refund_of_id, source, client_request_id)
  values (v_uid, p_type, p_occurred_at, p_category_id, p_merchant, p_payment_method, p_description, coalesce(p_tags, '{}'), p_refund_of_id, 'manual', p_request_id)
  returning id into v_id;
  perform private.write_entries(v_uid, v_id, p_entries);
  return v_id;
end; $$;

create or replace function private.update_transaction(
  p_id uuid, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text, p_tags text[]
) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); t public.transactions%rowtype;
begin
  select * into t from public.transactions where id = p_id and user_id = v_uid for update;
  if not found or t.status <> 'posted' then raise exception 'Transaction not found or already voided'; end if;
  if t.type = 'opening_balance' then raise exception 'Correct opening balances with an adjustment'; end if;
  perform private.check_refs(v_uid, p_category_id, null);
  update public.transactions
     set occurred_at = p_occurred_at, category_id = p_category_id, merchant = p_merchant,
         payment_method = p_payment_method, description = p_description, tags = coalesce(p_tags, '{}')
   where id = p_id;
  delete from public.transaction_entries where transaction_id = p_id;
  perform private.write_entries(v_uid, p_id, p_entries);
end; $$;

create or replace function private.void_transaction(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner();
begin
  update public.transactions set status = 'void' where id = p_id and user_id = v_uid and status = 'posted';
  if not found then raise exception 'Transaction not found or already voided'; end if;
end; $$;

create or replace function private.complete_onboarding(p_display_name text, p_accounts jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := private.require_owner(); a jsonb; v_acc uuid; v_type public.account_type; v_open date; v_amt bigint;
  v_txn uuid; v_default uuid; v_done timestamptz;
begin
  select onboarding_completed_at into v_done from public.profiles where id = v_uid for update;
  if not found then raise exception 'Profile missing'; end if;
  if v_done is not null then raise exception 'Onboarding already completed'; end if;
  if jsonb_typeof(p_accounts) is distinct from 'array' or jsonb_array_length(p_accounts) = 0 then
    raise exception 'Add at least one account'; end if;
  if jsonb_array_length(p_accounts) > 30 then raise exception 'Too many accounts'; end if;

  for a in select value from jsonb_array_elements(p_accounts) loop
    v_type := (a ->> 'type')::public.account_type;
    v_open := (a ->> 'opening_date')::date;
    if a ? 'opening_balance_paise' and (a ->> 'opening_balance_paise') !~ '^-?[0-9]{1,15}$' then
      raise exception 'Amounts must be whole paise'; end if;
    v_amt := coalesce((a ->> 'opening_balance_paise')::bigint, 0);
    if v_open is null or v_open > (now() at time zone 'Asia/Kolkata')::date then
      raise exception 'Opening date is required and cannot be in the future'; end if;
    if v_type in ('credit_card','loan') and v_amt > 0 then
      raise exception 'Amounts owed on credit cards and loans are stored as negative balances'; end if;
    if v_type not in ('credit_card','loan','other') and v_amt < 0 then
      raise exception 'Opening balance for this account type cannot be negative'; end if;

    insert into public.accounts(user_id, name, type, institution, last4, opening_date)
    values (v_uid, btrim(a ->> 'name'), v_type, nullif(btrim(a ->> 'institution'), ''), nullif(a ->> 'last4', ''), v_open)
    returning id into v_acc;
    if v_default is null and v_type in ('bank_savings','bank_current','cash','wallet') then v_default := v_acc; end if;

    if v_amt <> 0 then
      insert into public.transactions(user_id, type, occurred_at, source, description)
      values (v_uid, 'opening_balance', (v_open::timestamp at time zone 'Asia/Kolkata'), 'onboarding', 'Opening balance')
      returning id into v_txn;
      insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise)
      values (v_txn, v_uid, v_acc, v_amt);
    end if;
  end loop;

  if v_default is not null then
    update public.user_preferences set default_account_id = v_default where user_id = v_uid;
  end if;
  update public.profiles
     set onboarding_completed_at = now(),
         display_name = coalesce(nullif(left(btrim(p_display_name), 80), ''), display_name)
   where id = v_uid;
end; $$;

revoke execute on function private.require_owner(), private.write_entries(uuid, uuid, jsonb), private.check_refs(uuid, uuid, uuid)
  from public, anon, authenticated;
revoke execute on function private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid),
  private.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]),
  private.void_transaction(uuid), private.complete_onboarding(text, jsonb) from public, anon;
grant execute on function private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid),
  private.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]),
  private.void_transaction(uuid), private.complete_onboarding(text, jsonb) to authenticated;

-- 5. Narrow public API (invoker wrappers) ---------------------------------------
create function public.post_transaction(
  p_request_id uuid, p_type public.txn_type, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null,
  p_description text default null, p_tags text[] default '{}', p_refund_of_id uuid default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.post_transaction(p_request_id, p_type, p_occurred_at, p_entries, p_category_id, p_merchant, p_payment_method, p_description, p_tags, p_refund_of_id);
$$;
create function public.update_transaction(
  p_id uuid, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null,
  p_description text default null, p_tags text[] default '{}'
) returns void language sql security invoker set search_path = public as $$
  select private.update_transaction(p_id, p_occurred_at, p_entries, p_category_id, p_merchant, p_payment_method, p_description, p_tags);
$$;
create function public.void_transaction(p_id uuid) returns void
language sql security invoker set search_path = public as $$ select private.void_transaction(p_id); $$;
create function public.complete_onboarding(p_display_name text, p_accounts jsonb) returns void
language sql security invoker set search_path = public as $$ select private.complete_onboarding(p_display_name, p_accounts); $$;

revoke execute on function public.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid),
  public.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]),
  public.void_transaction(uuid), public.complete_onboarding(text, jsonb) from public, anon;
grant execute on function public.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid),
  public.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]),
  public.void_transaction(uuid), public.complete_onboarding(text, jsonb) to authenticated;

-- Default privileges: no automatic EXECUTE for anon on future functions
alter default privileges in schema public revoke execute on functions from public, anon;
