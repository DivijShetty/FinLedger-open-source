
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

alter function public.is_allowed() set schema private;
alter function public.claim_allowlist() set schema private;
alter function public.handle_new_user() set schema private;
revoke execute on function private.claim_allowlist() from authenticated;

-- Guard: authenticated clients may change the ledger only through FinLedger functions
create or replace function private.ledger_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated' and coalesce(current_setting('finledger.ledger_write', true), '') <> 'on' then
    raise exception 'Ledger changes must go through FinLedger functions';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end; $$;
create trigger transactions_guard before insert or update or delete on public.transactions
  for each row execute function private.ledger_guard();
create trigger transaction_entries_guard before insert or update or delete on public.transaction_entries
  for each row execute function private.ledger_guard();

-- Invariant check for one transaction
create or replace function private.check_transaction(p_id uuid) returns void
language plpgsql set search_path = public as $$
declare
  t public.transactions%rowtype;
  n int; s bigint; nacc int;
  ck public.category_kind;
  local_date date;
  e record;
begin
  select * into t from public.transactions where id = p_id;
  if not found then return; end if;

  select count(*), coalesce(sum(amount_paise), 0), count(distinct account_id)
    into n, s, nacc from public.transaction_entries where transaction_id = p_id;
  if t.category_id is not null then
    select kind into ck from public.categories where id = t.category_id;
  end if;
  local_date := (t.occurred_at at time zone 'Asia/Kolkata')::date;

  if t.refund_of_id is not null and t.type <> 'refund' then
    raise exception 'Only refunds can reference another transaction';
  end if;

  if t.type <> 'opening_balance' and exists (
      select 1 from public.transaction_entries te join public.accounts a on a.id = te.account_id
      where te.transaction_id = p_id and local_date < a.opening_date) then
    raise exception 'Transaction date is before the account opening date';
  end if;

  case t.type
    when 'expense' then
      if n <> 1 or s >= 0 or ck is distinct from 'expense' then
        raise exception 'An expense needs one outgoing amount and an expense category'; end if;
    when 'income' then
      if n <> 1 or s <= 0 or ck is distinct from 'income' then
        raise exception 'Income needs one incoming amount and an income category'; end if;
    when 'refund' then
      if n <> 1 or s <= 0 or ck is distinct from 'expense' then
        raise exception 'A refund needs one incoming amount and the expense category it reverses'; end if;
      if t.refund_of_id is not null and not exists (
          select 1 from public.transactions o where o.id = t.refund_of_id and o.type = 'expense') then
        raise exception 'A refund can only reference an expense'; end if;
    when 'adjustment' then
      if n <> 1 or t.category_id is not null then
        raise exception 'An adjustment needs exactly one amount and no category'; end if;
    when 'opening_balance' then
      if n <> 1 or t.category_id is not null then
        raise exception 'An opening balance needs exactly one amount and no category'; end if;
      for e in select te.account_id, a.opening_date from public.transaction_entries te
               join public.accounts a on a.id = te.account_id where te.transaction_id = p_id loop
        if local_date <> e.opening_date then
          raise exception 'An opening balance must be dated on the account opening date'; end if;
        if t.status = 'posted' and exists (
            select 1 from public.transaction_entries x join public.transactions y on y.id = x.transaction_id
            where x.account_id = e.account_id and y.type = 'opening_balance' and y.status = 'posted' and y.id <> p_id) then
          raise exception 'This account already has an opening balance'; end if;
      end loop;
    else
      -- transfer, loan_repayment, investment_contribution, investment_withdrawal: balanced two-leg moves
      if n <> 2 or s <> 0 or nacc <> 2 or t.category_id is not null then
        raise exception 'A % needs two different accounts whose amounts cancel out and no category', t.type; end if;
      if t.type = 'loan_repayment' and not exists (
          select 1 from public.transaction_entries te join public.accounts a on a.id = te.account_id
          where te.transaction_id = p_id and a.type = 'loan' and te.amount_paise > 0) then
        raise exception 'A loan repayment must pay into a loan account'; end if;
      if t.type = 'investment_contribution' and not exists (
          select 1 from public.transaction_entries te join public.accounts a on a.id = te.account_id
          where te.transaction_id = p_id and a.type = 'investment' and te.amount_paise > 0) then
        raise exception 'An investment contribution must pay into an investment account'; end if;
      if t.type = 'investment_withdrawal' and not exists (
          select 1 from public.transaction_entries te join public.accounts a on a.id = te.account_id
          where te.transaction_id = p_id and a.type = 'investment' and te.amount_paise < 0) then
        raise exception 'An investment withdrawal must come out of an investment account'; end if;
  end case;
end; $$;

create or replace function private.trg_check_transaction() returns trigger
language plpgsql set search_path = public as $$
begin perform private.check_transaction(new.id); return null; end; $$;

create or replace function private.trg_check_entry() returns trigger
language plpgsql set search_path = public as $$
begin
  perform private.check_transaction(case when tg_op = 'DELETE' then old.transaction_id else new.transaction_id end);
  return null;
end; $$;

create constraint trigger transactions_invariants after insert or update on public.transactions
  deferrable initially deferred for each row execute function private.trg_check_transaction();
create constraint trigger transaction_entries_invariants after insert or update or delete on public.transaction_entries
  deferrable initially deferred for each row execute function private.trg_check_entry();

-- Lock account type / opening date once the account has entries
create or replace function private.account_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.type is distinct from old.type or new.opening_date is distinct from old.opening_date)
     and exists (select 1 from public.transaction_entries where account_id = old.id) then
    raise exception 'Account type and opening date cannot change once the account has transactions';
  end if;
  return new;
end; $$;
create trigger accounts_lock before update on public.accounts for each row execute function private.account_lock();

-- Audit trail
create or replace function private.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' and current_user <> 'authenticated' then return null; end if; -- cascades on account removal
  insert into public.audit_logs(user_id, table_name, row_id, action, before, after)
  values (case when tg_op = 'DELETE' then old.user_id else new.user_id end, tg_table_name,
          case when tg_op = 'DELETE' then old.id else new.id end, tg_op,
          case when tg_op = 'INSERT' then null else to_jsonb(old) end,
          case when tg_op = 'DELETE' then null else to_jsonb(new) end);
  return null;
end; $$;
revoke execute on function private.audit_row() from public, anon, authenticated;
create trigger accounts_audit after insert or update or delete on public.accounts for each row execute function private.audit_row();
create trigger categories_audit after insert or update or delete on public.categories for each row execute function private.audit_row();
create trigger transactions_audit after insert or update or delete on public.transactions for each row execute function private.audit_row();
create trigger transaction_entries_audit after insert or update or delete on public.transaction_entries for each row execute function private.audit_row();

grant execute on function private.ledger_guard(), private.check_transaction(uuid), private.trg_check_transaction(),
  private.trg_check_entry(), private.account_lock() to authenticated, service_role;

-- Onboarding completion marker (only the caller's own row)
create or replace function private.mark_onboarded(p_display_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles
     set onboarding_completed_at = now(),
         display_name = coalesce(nullif(left(btrim(p_display_name), 80), ''), display_name)
   where id = auth.uid() and onboarding_completed_at is null;
  if not found then raise exception 'Onboarding already completed'; end if;
end; $$;
revoke execute on function private.mark_onboarded(text) from public, anon, authenticated;

-- Wrapper so onboarding can claim the allowlist without exposing it via the API
create or replace function private.claim_for_onboarding() returns text
language sql security definer set search_path = public as $$ select private.claim_allowlist(); $$;
revoke execute on function private.claim_for_onboarding() from public, anon;
grant execute on function private.claim_for_onboarding() to authenticated;
grant execute on function private.mark_onboarded(text) to authenticated;

-- Public API: post / update / void
create or replace function public.post_transaction(
  p_type public.txn_type, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null,
  p_description text default null, p_tags text[] default '{}', p_refund_of_id uuid default null
) returns uuid
language plpgsql security invoker set search_path = public as $$
declare v_uid uuid := auth.uid(); v_id uuid; e jsonb;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  if p_type = 'opening_balance' then raise exception 'Opening balances are set during onboarding'; end if;
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'At least one entry is required'; end if;
  perform set_config('finledger.ledger_write', 'on', true);
  insert into public.transactions(user_id, type, occurred_at, category_id, merchant, payment_method, description, tags, refund_of_id, source)
  values (v_uid, p_type, p_occurred_at, p_category_id, p_merchant, p_payment_method, p_description, coalesce(p_tags, '{}'), p_refund_of_id, 'manual')
  returning id into v_id;
  for e in select value from jsonb_array_elements(p_entries) loop
    insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise)
    values (v_id, v_uid, (e ->> 'account_id')::uuid, (e ->> 'amount_paise')::bigint);
  end loop;
  perform set_config('finledger.ledger_write', 'off', true);
  return v_id;
end; $$;

create or replace function public.update_transaction(
  p_id uuid, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null,
  p_description text default null, p_tags text[] default '{}'
) returns void
language plpgsql security invoker set search_path = public as $$
declare v_uid uuid := auth.uid(); e jsonb;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'At least one entry is required'; end if;
  perform set_config('finledger.ledger_write', 'on', true);
  update public.transactions
     set occurred_at = p_occurred_at, category_id = p_category_id, merchant = p_merchant,
         payment_method = p_payment_method, description = p_description, tags = coalesce(p_tags, '{}')
   where id = p_id and user_id = v_uid and status = 'posted';
  if not found then raise exception 'Transaction not found or already voided'; end if;
  delete from public.transaction_entries where transaction_id = p_id and user_id = v_uid;
  for e in select value from jsonb_array_elements(p_entries) loop
    insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise)
    values (p_id, v_uid, (e ->> 'account_id')::uuid, (e ->> 'amount_paise')::bigint);
  end loop;
  perform set_config('finledger.ledger_write', 'off', true);
end; $$;

create or replace function public.void_transaction(p_id uuid) returns void
language plpgsql security invoker set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  perform set_config('finledger.ledger_write', 'on', true);
  update public.transactions set status = 'void' where id = p_id and user_id = auth.uid() and status = 'posted';
  if not found then raise exception 'Transaction not found or already voided'; end if;
  perform set_config('finledger.ledger_write', 'off', true);
end; $$;

-- Public API: atomic onboarding
create or replace function public.complete_onboarding(p_display_name text, p_accounts jsonb) returns void
language plpgsql security invoker set search_path = public as $$
declare
  v_uid uuid := auth.uid(); a jsonb; v_acc uuid; v_type public.account_type; v_open date; v_amt bigint;
  v_txn uuid; v_default uuid;
begin
  if v_uid is null then raise exception 'Not signed in'; end if;
  perform private.claim_for_onboarding();
  if exists (select 1 from public.profiles where id = v_uid and onboarding_completed_at is not null) then
    raise exception 'Onboarding already completed'; end if;
  if jsonb_typeof(p_accounts) is distinct from 'array' or jsonb_array_length(p_accounts) = 0 then
    raise exception 'Add at least one account'; end if;
  if jsonb_array_length(p_accounts) > 30 then raise exception 'Too many accounts'; end if;

  perform set_config('finledger.ledger_write', 'on', true);
  for a in select value from jsonb_array_elements(p_accounts) loop
    v_type := (a ->> 'type')::public.account_type;
    v_open := (a ->> 'opening_date')::date;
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
  perform set_config('finledger.ledger_write', 'off', true);

  if v_default is not null then
    update public.user_preferences set default_account_id = v_default where user_id = v_uid;
  end if;
  perform private.mark_onboarded(p_display_name);
end; $$;

revoke execute on function public.post_transaction(public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid) from public, anon;
revoke execute on function public.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]) from public, anon;
revoke execute on function public.void_transaction(uuid) from public, anon;
revoke execute on function public.complete_onboarding(text, jsonb) from public, anon;
grant execute on function public.post_transaction(public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid) to authenticated;
grant execute on function public.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]) to authenticated;
grant execute on function public.void_transaction(uuid) to authenticated;
grant execute on function public.complete_onboarding(text, jsonb) to authenticated;
