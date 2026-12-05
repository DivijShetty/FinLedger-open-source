-- F05-A: pending loan allocations must not be counted as principal.
--
-- A repayment is recorded the moment cash leaves the source account, but until
-- the lender's split is known nothing is assumed about principal, interest or
-- fees. The cash movement is a single-entry `loan_payment_pending` transaction:
-- the loan account is untouched, so no unverified principal reduction is
-- presented as confirmed. Allocation voids the pending row and posts the
-- confirmed principal transfer and interest/fee expenses. The pending amount is
-- reported separately and any outstanding estimate is labelled unconfirmed.

-- 1. Pending payments are one outgoing entry with no category -------------------
create or replace function private.check_transaction(p_id uuid) returns void
language plpgsql set search_path = public as $$
declare
  t public.transactions%rowtype; n int; s bigint; nacc int; ck public.category_kind; local_date date; e record;
begin
  select * into t from public.transactions where id = p_id;
  if not found then return; end if;
  select count(*), coalesce(sum(amount_paise), 0), count(distinct account_id)
    into n, s, nacc from public.transaction_entries where transaction_id = p_id;
  if t.category_id is not null then select kind into ck from public.categories where id = t.category_id; end if;
  local_date := (t.occurred_at at time zone private.user_tz(t.user_id))::date;

  if t.refund_of_id is not null and t.type <> 'refund' then
    raise exception 'Only refunds can reference another transaction'; end if;
  if t.type <> 'opening_balance' and exists (
      select 1 from public.transaction_entries te join public.accounts a on a.id = te.account_id
      where te.transaction_id = p_id and local_date < a.opening_date) then
    raise exception 'Transaction date is before the account opening date'; end if;

  case t.type
    when 'expense' then
      if n <> 1 or s >= 0 or ck is distinct from 'expense' then
        raise exception 'An expense needs one outgoing amount and an expense category'; end if;
      if t.status = 'posted' and exists (select 1 from public.transactions r where r.refund_of_id = t.id and r.status = 'posted'
          and (r.occurred_at at time zone private.user_tz(t.user_id))::date < local_date) then
        raise exception 'An expense cannot be dated after its refunds'; end if;
    when 'income' then
      if n <> 1 or s <= 0 or ck is distinct from 'income' then
        raise exception 'Income needs one incoming amount and an income category'; end if;
    when 'refund' then
      if n <> 1 or s <= 0 or ck is distinct from 'expense' then
        raise exception 'A refund needs one incoming amount and the expense category it reverses'; end if;
      if t.refund_of_id is not null then
        if not exists (select 1 from public.transactions o where o.id = t.refund_of_id and o.type = 'expense') then
          raise exception 'A refund can only reference an expense'; end if;
        if t.status = 'posted' and exists (select 1 from public.transactions o where o.id = t.refund_of_id
            and (o.occurred_at at time zone private.user_tz(t.user_id))::date > local_date) then
          raise exception 'A refund cannot be dated before its original expense'; end if;
      end if;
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
    when 'loan_payment_pending' then
      if n <> 1 or s >= 0 or t.category_id is not null then
        raise exception 'A pending loan payment needs one outgoing amount, no category and no loan credit'; end if;
    else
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
revoke execute on function private.check_transaction(uuid) from public, anon;
grant execute on function private.check_transaction(uuid) to authenticated, service_role;

-- The generic composer must not create pending rows; only the loan workflow does.
create or replace function private.post_transaction(
  p_request_id uuid, p_type public.txn_type, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text, p_tags text[], p_refund_of_id uuid,
  p_source public.txn_source default 'manual', p_time_precision text default 'exact'
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); v_id uuid; c record; v_src public.txn_source := coalesce(p_source, 'manual');
  v_prec text := coalesce(p_time_precision, 'exact');
  v_payload jsonb := jsonb_build_object('type', p_type, 'at', p_occurred_at, 'entries', p_entries, 'cat', p_category_id,
    'merchant', p_merchant, 'pm', p_payment_method, 'desc', p_description, 'tags', coalesce(p_tags, '{}'), 'refund_of', p_refund_of_id,
    'src', v_src, 'prec', v_prec);
begin
  if p_type in ('opening_balance', 'adjustment', 'loan_payment_pending') then
    raise exception 'This transaction type cannot be posted here'; end if;
  if v_prec not in ('date', 'exact') then raise exception 'Unknown time precision'; end if;
  if coalesce(array_length(p_tags, 1), 0) > 20 then raise exception 'Too many tags'; end if;
  select * into c from private.claim_request(v_uid, p_request_id, 'post', null, v_payload);
  if c.seen then return c.result_id; end if;
  -- legacy idempotency column (pre-F02 posts)
  select id into v_id from public.transactions where user_id = v_uid and client_request_id = p_request_id;
  if found then raise exception 'This request ID was already used for a different operation'; end if;
  if p_category_id is not null and not exists (select 1 from public.categories where id = p_category_id and user_id = v_uid) then
    raise exception 'Unknown category'; end if;
  if p_refund_of_id is not null then
    perform 1 from public.transactions where id = p_refund_of_id and user_id = v_uid and type = 'expense' and status = 'posted' for update;
    if not found then raise exception 'The original expense was not found or is voided'; end if;
  end if;
  insert into public.transactions(user_id, type, occurred_at, category_id, merchant, payment_method, description, tags, refund_of_id, source, client_request_id, time_precision)
  values (v_uid, p_type, p_occurred_at, p_category_id, nullif(btrim(p_merchant), ''), nullif(btrim(p_payment_method), ''),
          nullif(btrim(p_description), ''), coalesce(p_tags, '{}'), p_refund_of_id, v_src, p_request_id, v_prec)
  returning id into v_id;
  perform private.write_entries(v_uid, v_id, p_entries);
  perform private.finish_request(v_uid, p_request_id, 'post', null, v_payload, v_id);
  return v_id;
end; $$;
revoke execute on function private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid, public.txn_source, text)
  from public, anon, authenticated;
grant execute on function private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid, public.txn_source, text)
  to authenticated, service_role;

-- 2. Repayment metadata: an explicit pending amount ------------------------------
alter table public.loan_repayments
  drop constraint loan_repayments_check,
  drop constraint loan_repayments_check1,
  drop constraint loan_repayments_check4,
  add column unallocated_paise bigint not null default 0,
  add constraint loan_repayments_unallocated_paise_check check (unallocated_paise >= 0);

-- Convert earlier rows that were stored as principal-before-allocation: restore
-- the loan account and re-record the cash movement as a pending payment.
do $$
declare rep public.loan_repayments%rowtype; v_txn uuid; v_at timestamptz; v_desc text;
  v_src public.txn_source; v_prec text; v_old record;
begin
  for rep in select * from public.loan_repayments where status = 'unallocated' loop
    v_at := rep.paid_at; v_desc := coalesce(rep.note, 'Loan repayment — split pending');
    v_src := rep.source; v_prec := rep.time_precision;
    if rep.transaction_id is not null then
      select description, source, time_precision, occurred_at into v_old
        from public.transactions where id = rep.transaction_id;
      if v_old.description is not null then v_desc := v_old.description; end if;
      v_at := coalesce(v_old.occurred_at, v_at);
      v_src := coalesce(v_old.source, v_src);
      v_prec := coalesce(v_old.time_precision, v_prec);
      update public.transactions set status = 'void'
       where id = rep.transaction_id and status = 'posted';
    end if;
    insert into public.transactions(user_id, type, occurred_at, description, source, time_precision)
    values (rep.user_id, 'loan_payment_pending', v_at, v_desc, v_src, v_prec)
    returning id into v_txn;
    insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise)
    values (v_txn, rep.user_id, rep.account_id, -rep.amount_paise);
    update public.loan_repayments
       set transaction_id = v_txn, principal_paise = 0, unallocated_paise = rep.amount_paise
     where id = rep.id;
  end loop;
end $$;

alter table public.loan_repayments
  add constraint loan_repayments_split_check
    check (principal_paise + interest_paise + fee_paise + unallocated_paise = amount_paise),
  add constraint loan_repayments_pending_shape_check
    check (status <> 'unallocated' or (principal_paise = 0 and interest_paise = 0 and fee_paise = 0
           and unallocated_paise = amount_paise)),
  add constraint loan_repayments_allocated_shape_check
    check (status <> 'allocated' or unallocated_paise = 0),
  add constraint loan_repayments_leg_check
    check ((transaction_id is not null) = (status = 'unallocated' or principal_paise > 0));

-- 3. Posting pending payments ------------------------------------------------------
create or replace function private.post_pending_loan_payment(
  p_request_id uuid, p_source_account_id uuid, p_amount_paise bigint, p_occurred_at timestamptz,
  p_description text, p_source public.txn_source default 'manual', p_time_precision text default 'exact'
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); v_acc public.accounts%rowtype; v_txn uuid;
begin
  select * into v_acc from public.accounts
   where id = p_source_account_id and user_id = v_uid for update;
  if not found then raise exception 'Choose the account the repayment came from'; end if;
  if v_acc.archived_at is not null then
    raise exception 'Restore the source account before recording a repayment'; end if;
  if v_acc.type = 'loan' then raise exception 'A repayment cannot come from a loan account'; end if;
  insert into public.transactions(user_id, type, occurred_at, description, source, client_request_id, time_precision)
  values (v_uid, 'loan_payment_pending', p_occurred_at, nullif(btrim(p_description), ''),
          coalesce(p_source, 'manual'), p_request_id, coalesce(p_time_precision, 'exact'))
  returning id into v_txn;
  insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise)
  values (v_txn, v_uid, v_acc.id, -p_amount_paise);
  return v_txn;
end; $$;
revoke execute on function private.post_pending_loan_payment(uuid, uuid, bigint, timestamptz, text, public.txn_source, text)
  from public, anon, authenticated;

-- 4. Scheduled installments also post a pending payment, never a loan credit -------
create or replace function private.post_occurrence(
  p_uid uuid, p_request_id uuid, p_occ_id uuid, p_amount_paise bigint, p_occurred_at timestamptz,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text
) returns uuid language plpgsql security definer set search_path = public as $$
declare o public.recurrence_occurrences%rowtype; r public.recurrence_rules%rowtype;
  l public.loans%rowtype;
  v_amt bigint; v_at timestamptz; v_txn uuid; v_entries jsonb; v_prec text; v_acct record;
begin
  select * into o from public.recurrence_occurrences where id = p_occ_id and user_id = p_uid;
  if not found then raise exception 'This scheduled item was not found'; end if;
  select * into r from public.recurrence_rules where id = o.rule_id and user_id = p_uid for update;
  select * into o from public.recurrence_occurrences where id = p_occ_id and user_id = p_uid for update;
  if not found then raise exception 'This scheduled item was not found'; end if;
  if o.status = 'posted' then
    if o.transaction_id is not null then return o.transaction_id; end if;
    raise exception 'This item was already posted';
  end if;
  if o.status <> 'upcoming' then raise exception 'This item was skipped; nothing to post'; end if;
  if o.due_at > now() then
    if p_occurred_at is null then
      raise exception 'This item is not due yet. Use Record now if you already paid or received it';
    end if;
    if p_occurred_at > now() then
      raise exception 'The actual date and time cannot be in the future';
    end if;
  end if;
  v_amt := coalesce(p_amount_paise, o.amount_paise, r.amount_paise);
  if v_amt is null or v_amt <= 0 then raise exception 'Enter the amount for this occurrence'; end if;
  select a.id, a.archived_at into v_acct from public.accounts a where a.id = r.account_id and a.user_id = p_uid;
  if v_acct.archived_at is not null then
    raise exception 'The account for this rule is archived. Restore it to post';
  end if;
  v_at := coalesce(p_occurred_at, private.zoned_instant(coalesce(o.postponed_to, o.local_date), r.local_time, r.timezone));
  -- Scheduled posting is date-precision; early recording keeps the actual time.
  v_prec := case when p_occurred_at is null then 'date' else 'exact' end;
  if r.loan_id is not null then
    select * into l from public.loans where id = r.loan_id and user_id = p_uid;
    if not found then raise exception 'The loan for this schedule was not found'; end if;
    if l.status = 'closed' then
      raise exception 'This loan is closed. End the repayment schedule first';
    end if;
    if l.account_id = r.account_id then
      raise exception 'The repayment account cannot be the loan account';
    end if;
    if exists (select 1 from public.accounts a where a.id = l.account_id
               and a.user_id = p_uid and a.archived_at is not null) then
      raise exception 'The loan account is archived. Restore it to post';
    end if;
    v_txn := private.post_pending_loan_payment(
      private.stable_uuid(p_request_id::text || ':pending'), r.account_id, v_amt, v_at,
      coalesce(p_description, r.description, l.name || ' repayment — split pending'), 'recurring', v_prec);
    insert into public.loan_repayments(loan_id, user_id, account_id, transaction_id, amount_paise,
        principal_paise, unallocated_paise, status, note, paid_at, source, time_precision)
    values (l.id, p_uid, r.account_id, v_txn, v_amt, 0, v_amt, 'unallocated',
        'Scheduled repayment; principal and interest not yet allocated', v_at, 'recurring', v_prec)
    on conflict (transaction_id) do nothing;
  else
    v_entries := jsonb_build_array(jsonb_build_object('account_id', r.account_id,
      'amount_paise', case when r.type = 'expense' then -v_amt else v_amt end));
    v_txn := private.post_transaction(p_request_id, r.type, v_at, v_entries,
      coalesce(p_category_id, r.category_id), coalesce(p_merchant, r.merchant), coalesce(p_payment_method, r.payment_method),
      coalesce(p_description, r.description), '{}'::text[], null, 'recurring', v_prec);
  end if;
  update public.recurrence_occurrences
     set status = 'posted', transaction_id = v_txn, posted_at = now(), amount_paise = v_amt, last_error = null
   where id = o.id and status = 'upcoming';
  return v_txn;
end; $$;
revoke execute on function private.post_occurrence(uuid, uuid, uuid, bigint, timestamptz, uuid, text, text, text)
  from public, anon, authenticated;

-- 5. Recording and allocating repayments -------------------------------------------
create or replace function private.record_loan_repayment(
  p_request_id uuid, p_loan_id uuid, p_source_account_id uuid, p_amount_paise bigint,
  p_occurred_at timestamptz, p_note text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; l public.loans%rowtype;
  v_src public.accounts%rowtype; v_txn uuid; v_rep uuid;
  v_payload jsonb := jsonb_build_object('loan', p_loan_id, 'source', p_source_account_id,
    'amount', p_amount_paise, 'at', p_occurred_at, 'note', p_note);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'record_loan_repayment', p_loan_id, v_payload);
  if c.seen then return c.result_id; end if;
  if p_amount_paise is null or p_amount_paise <= 0 then raise exception 'Enter a repayment amount'; end if;
  if p_occurred_at is null then raise exception 'Choose when the repayment was paid'; end if;
  if p_occurred_at > now() then raise exception 'A repayment cannot be recorded in the future'; end if;
  if char_length(coalesce(p_note, '')) > 200 then raise exception 'Keep the note under 200 characters'; end if;
  select * into l from public.loans where id = p_loan_id and user_id = v_uid for update;
  if not found then raise exception 'This loan was not found'; end if;
  if l.status = 'closed' then raise exception 'This loan is closed'; end if;
  select * into v_src from public.accounts where id = p_source_account_id and user_id = v_uid;
  if not found then raise exception 'Choose the account the repayment came from'; end if;
  if v_src.archived_at is not null then raise exception 'Restore the source account before recording a repayment'; end if;
  if v_src.type = 'loan' then raise exception 'A repayment cannot come from a loan account'; end if;
  if v_src.id = l.account_id then raise exception 'The source and loan accounts must differ'; end if;

  v_txn := private.post_pending_loan_payment(
    private.stable_uuid(p_request_id::text || ':pending'), v_src.id, p_amount_paise, p_occurred_at,
    coalesce(nullif(btrim(p_note), ''), 'Loan repayment — ' || l.name || ' (split pending)'),
    'manual', 'exact');
  insert into public.loan_repayments(loan_id, user_id, account_id, transaction_id, amount_paise,
      principal_paise, unallocated_paise, status, note, paid_at, source, time_precision)
  values (l.id, v_uid, v_src.id, v_txn, p_amount_paise, 0, p_amount_paise, 'unallocated',
      nullif(btrim(p_note), ''), p_occurred_at, 'manual', 'exact')
  returning id into v_rep;
  perform private.finish_request(v_uid, p_request_id, 'record_loan_repayment', p_loan_id, v_payload, v_rep);
  return v_rep;
end; $$;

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

  -- The pending cash row or a previous split no longer describes the repayment,
  -- so it is voided before the confirmed legs are posted. Voided rows stay for audit.
  if rep.transaction_id is not null and exists (select 1 from public.transactions
      where id = rep.transaction_id and status = 'posted') then
    perform private.void_transaction(private.stable_uuid(p_request_id::text || ':void-pending'), rep.transaction_id);
  end if;
  if rep.interest_txn_id is not null and exists (select 1 from public.transactions
      where id = rep.interest_txn_id and status = 'posted') then
    perform private.void_transaction(private.stable_uuid(p_request_id::text || ':void-interest'), rep.interest_txn_id);
  end if;
  if rep.fee_txn_id is not null and exists (select 1 from public.transactions
      where id = rep.fee_txn_id and status = 'posted') then
    perform private.void_transaction(private.stable_uuid(p_request_id::text || ':void-fee'), rep.fee_txn_id);
  end if;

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

revoke execute on function private.record_loan_repayment(uuid, uuid, uuid, bigint, timestamptz, text),
  private.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text)
  from public, anon, authenticated;
grant execute on function private.record_loan_repayment(uuid, uuid, uuid, bigint, timestamptz, text),
  private.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text),
  private.post_pending_loan_payment(uuid, uuid, bigint, timestamptz, text, public.txn_source, text)
  to service_role;
