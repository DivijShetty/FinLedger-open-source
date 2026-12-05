-- F05-A: loan-generated ledger rows are only changed from the loan.
-- The generic transaction editor and voider must not silently break the link
-- between a repayment and its principal transfer, interest and fee expenses.
-- Allocation voids its own prior rows directly, inside its claimed operation.

create or replace function private.update_transaction(
  p_request_id uuid, p_id uuid, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text, p_tags text[],
  p_time_precision text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); t public.transactions%rowtype; c record; v_orig uuid; v_old uuid[]; v_new_amt bigint;
  v_payload jsonb := jsonb_build_object('at', p_occurred_at, 'entries', p_entries, 'cat', p_category_id,
    'merchant', p_merchant, 'pm', p_payment_method, 'desc', p_description, 'tags', coalesce(p_tags, '{}'), 'prec', p_time_precision);
begin
  if p_time_precision is not null and p_time_precision not in ('date', 'exact') then raise exception 'Unknown time precision'; end if;
  select * into c from private.claim_request(v_uid, p_request_id, 'update', p_id, v_payload);
  if c.seen then return c.result_id; end if;
  select refund_of_id into v_orig from public.transactions where id = p_id and user_id = v_uid;
  if v_orig is not null then perform 1 from public.transactions where id = v_orig and user_id = v_uid for update; end if;
  select * into t from public.transactions where id = p_id and user_id = v_uid for update;
  if not found or t.status <> 'posted' then raise exception 'Transaction not found or already voided'; end if;
  if t.type in ('opening_balance', 'adjustment') then raise exception 'Opening balances and adjustments cannot be edited here'; end if;
  if exists (select 1 from public.loan_repayments lr where lr.user_id = v_uid
             and (lr.transaction_id = p_id or lr.interest_txn_id = p_id or lr.fee_txn_id = p_id)) then
    raise exception 'This entry belongs to a loan repayment. Edit the split from the loan instead';
  end if;
  if p_category_id is not null and not exists (select 1 from public.categories where id = p_category_id and user_id = v_uid) then
    raise exception 'Unknown category'; end if;
  if t.type = 'expense' then
    select -coalesce(sum((value ->> 'amount_paise')::bigint), 0) into v_new_amt from jsonb_array_elements(p_entries);
    if v_new_amt < private.refunded_total(p_id) then
      raise exception 'The expense cannot be less than the % already refunded', private.refunded_total(p_id); end if;
  end if;
  select array_agg(account_id) into v_old from public.transaction_entries where transaction_id = p_id;
  update public.transactions
     set occurred_at = p_occurred_at, category_id = p_category_id, merchant = nullif(btrim(p_merchant), ''),
         payment_method = nullif(btrim(p_payment_method), ''), description = nullif(btrim(p_description), ''),
         tags = coalesce(p_tags, '{}'), time_precision = coalesce(p_time_precision, time_precision)
   where id = p_id;
  delete from public.transaction_entries where transaction_id = p_id;
  perform private.write_entries(v_uid, p_id, p_entries, v_old);
  perform private.finish_request(v_uid, p_request_id, 'update', p_id, v_payload, p_id);
  return p_id;
end; $$;
revoke execute on function private.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[], text)
  from public, anon, authenticated;
grant execute on function private.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[], text)
  to authenticated, service_role;

create or replace function private.void_transaction(p_request_id uuid, p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); t public.transactions%rowtype; c record; v_orig uuid;
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'void', p_id, '{}'::jsonb);
  if c.seen then return c.result_id; end if;
  select refund_of_id into v_orig from public.transactions where id = p_id and user_id = v_uid;
  if v_orig is not null then perform 1 from public.transactions where id = v_orig and user_id = v_uid for update; end if;
  select * into t from public.transactions where id = p_id and user_id = v_uid for update;
  if not found or t.status <> 'posted' then raise exception 'Transaction not found or already voided'; end if;
  if t.type = 'opening_balance' then raise exception 'Opening balances cannot be voided'; end if;
  if exists (select 1 from public.loan_repayments lr where lr.user_id = v_uid
             and (lr.transaction_id = p_id or lr.interest_txn_id = p_id or lr.fee_txn_id = p_id)) then
    raise exception 'This entry belongs to a loan repayment. Re-allocate the repayment to change it';
  end if;
  if t.type = 'expense' and exists (select 1 from public.transactions where refund_of_id = p_id and status = 'posted') then
    raise exception 'Void the refunds linked to this expense first'; end if;
  update public.transactions set status = 'void' where id = p_id;
  perform private.finish_request(v_uid, p_request_id, 'void', p_id, '{}'::jsonb, p_id);
  return p_id;
end; $$;
revoke execute on function private.void_transaction(uuid, uuid) from public, anon, authenticated;
grant execute on function private.void_transaction(uuid, uuid) to authenticated, service_role;

-- Allocation voids its own rows directly so the customer-facing void guard
-- above cannot be bypassed and the whole reallocation stays one operation.
create or replace function private.allocate_loan_repayment(
  p_request_id uuid, p_repayment_id uuid, p_principal_paise bigint, p_interest_paise bigint,
  p_fee_paise bigint, p_expense_category_id uuid, p_note text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; rep public.loan_repayments%rowtype;
  l public.loans%rowtype; v_txn uuid; v_interest uuid; v_fee uuid; v_desc text;
  v_payload jsonb := jsonb_build_object('repayment', p_repayment_id, 'principal', p_principal_paise,
    'interest', p_interest_paise, 'fee', p_fee_paise, 'category', p_expense_category_id, 'note', p_note);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'allocate_loan_repayment', p_repayment_id, v_payload);
  if c.seen then return c.result_id; end if;
  select * into rep from public.loan_repayments
   where id = p_repayment_id and user_id = v_uid for update;
  if not found then raise exception 'This repayment was not found'; end if;
  if p_principal_paise is null or p_interest_paise is null or p_fee_paise is null then
    raise exception 'Enter how the repayment splits';
  end if;
  if p_principal_paise < 0 or p_interest_paise < 0 or p_fee_paise < 0 then
    raise exception 'Allocation amounts cannot be negative';
  end if;
  if p_principal_paise + p_interest_paise + p_fee_paise <> rep.amount_paise then
    raise exception 'Principal, interest and fees must add up to the repayment amount';
  end if;
  if p_interest_paise + p_fee_paise > 0 then
    if p_expense_category_id is null then raise exception 'Choose an expense category for interest and fees'; end if;
    if not exists (select 1 from public.categories ct where ct.id = p_expense_category_id
                   and ct.user_id = v_uid and ct.kind = 'expense' and ct.archived_at is null) then
      raise exception 'Choose one of your expense categories';
    end if;
  end if;
  if char_length(coalesce(p_note, '')) > 200 then raise exception 'Keep the note under 200 characters'; end if;
  select * into l from public.loans where id = rep.loan_id and user_id = v_uid;
  if not found then raise exception 'This loan was not found'; end if;
  if exists (select 1 from public.accounts a where a.id = l.account_id
             and a.user_id = v_uid and a.archived_at is not null) then
    raise exception 'The loan account is archived. Restore it before allocating';
  end if;
  if exists (select 1 from public.accounts a where a.id = rep.account_id
             and a.user_id = v_uid and a.archived_at is not null) then
    raise exception 'The repayment account is archived. Restore it before allocating';
  end if;

  update public.transactions set status = 'void'
   where user_id = v_uid and status = 'posted'
     and id in (rep.transaction_id, rep.interest_txn_id, rep.fee_txn_id);

  v_desc := nullif(btrim(p_note), '');
  if p_principal_paise > 0 then
    v_txn := private.post_transaction(
      private.stable_uuid(p_request_id::text || ':principal'), 'loan_repayment', rep.paid_at,
      jsonb_build_array(
        jsonb_build_object('account_id', rep.account_id, 'amount_paise', -p_principal_paise),
        jsonb_build_object('account_id', l.account_id, 'amount_paise', p_principal_paise)),
      null, null, null, coalesce(v_desc, 'Principal — ' || l.name),
      '{}'::text[], null, rep.source, rep.time_precision);
  else
    v_txn := null;
  end if;
  if p_interest_paise > 0 then
    v_interest := private.post_transaction(
      private.stable_uuid(p_request_id::text || ':interest'), 'expense', rep.paid_at,
      jsonb_build_array(jsonb_build_object('account_id', rep.account_id, 'amount_paise', -p_interest_paise)),
      p_expense_category_id, null, null, coalesce(v_desc, 'Interest — ' || l.name),
      '{}'::text[], null, rep.source, rep.time_precision);
  else
    v_interest := null;
  end if;
  if p_fee_paise > 0 then
    v_fee := private.post_transaction(
      private.stable_uuid(p_request_id::text || ':fee'), 'expense', rep.paid_at,
      jsonb_build_array(jsonb_build_object('account_id', rep.account_id, 'amount_paise', -p_fee_paise)),
      p_expense_category_id, null, null, coalesce(v_desc, 'Fees — ' || l.name),
      '{}'::text[], null, rep.source, rep.time_precision);
  else
    v_fee := null;
  end if;

  update public.loan_repayments
     set transaction_id = v_txn, interest_txn_id = v_interest, fee_txn_id = v_fee,
         principal_paise = p_principal_paise, interest_paise = p_interest_paise,
         fee_paise = p_fee_paise, unallocated_paise = 0, status = 'allocated',
         note = coalesce(v_desc, note)
   where id = rep.id;
  perform private.finish_request(v_uid, p_request_id, 'allocate_loan_repayment', p_repayment_id, v_payload, rep.id);
  return rep.id;
end; $$;
revoke execute on function private.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text)
  from public, anon, authenticated;
grant execute on function private.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text)
  to service_role;
