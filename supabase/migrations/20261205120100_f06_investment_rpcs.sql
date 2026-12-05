-- F06: privileged investment operations, SIP posting and transaction guards.
-- Local development migration; production application requires separate approval.

-- 1. Unit tracking -------------------------------------------------------------
-- Units are optional for deposits and other manual holdings, but a partial
-- redemption needs them: without units the released cost cannot be derived.
create or replace function private.investment_units(p_investment_id uuid)
returns table (units numeric, complete boolean)
language plpgsql stable security definer set search_path = public as $$
declare u numeric := 0; comp boolean := true; op record;
begin
  for op in select o.kind, o.units, o.is_full_redemption from public.investment_operations o
             where o.investment_id = p_investment_id and o.status = 'posted'
             order by o.occurred_at, o.created_at, o.id loop
    if op.kind = 'withdrawal' and op.is_full_redemption then
      u := 0;
    elsif op.units is null then
      if op.kind = 'contribution' then comp := false; end if;
    elsif op.kind = 'contribution' then
      u := u + op.units;
    else
      u := u - op.units;
    end if;
  end loop;
  units := greatest(u, 0);
  complete := comp;
  return next;
end; $$;
revoke execute on function private.investment_units(uuid) from public, anon, authenticated;
grant execute on function private.investment_units(uuid) to service_role;

-- 2. Creating a holding ---------------------------------------------------------
create or replace function private.create_investment(
  p_request_id uuid, p_name text, p_kind public.investment_kind, p_institution text,
  p_identifier text, p_opened_on date, p_account_id uuid, p_account_name text,
  p_value_paise bigint, p_valued_on date, p_note text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; v_today date;
  v_account uuid; v_inv uuid; v_name text; v_valued date := p_valued_on;
  v_payload jsonb := jsonb_build_object('name', p_name, 'kind', p_kind, 'institution', p_institution,
    'identifier', p_identifier, 'opened', p_opened_on, 'account', p_account_id,
    'account_name', p_account_name, 'value', p_value_paise, 'valued', p_valued_on, 'note', p_note);
begin
  if p_request_id is null then raise exception 'A request id is required'; end if;
  select * into c from private.claim_request(v_uid, p_request_id, 'create_investment', null, v_payload);
  if c.seen then return c.result_id; end if;
  v_today := (now() at time zone private.user_tz(v_uid))::date;
  v_name := btrim(coalesce(p_name, ''));
  if v_name = '' then raise exception 'Give this holding a name'; end if;
  if char_length(v_name) > 100 then raise exception 'Keep the name under 100 characters'; end if;
  if p_opened_on is null or p_opened_on > v_today then
    raise exception 'The opening date is required and cannot be in the future';
  end if;
  if p_value_paise is not null and p_value_paise < 0 then
    raise exception 'The current value cannot be negative';
  end if;
  if p_value_paise is not null then
    v_valued := coalesce(p_valued_on, v_today);
    if v_valued > v_today then raise exception 'A valuation cannot be dated in the future'; end if;
    if v_valued < p_opened_on then
      raise exception 'A valuation cannot be dated before the holding was opened';
    end if;
  elsif p_valued_on is not null then
    raise exception 'Enter the value measured on that date';
  end if;

  v_account := p_account_id;
  if v_account is null then
    v_account := private.create_account(
      private.stable_uuid(p_request_id::text || ':account'),
      coalesce(nullif(btrim(p_account_name), ''), v_name), 'investment', p_opened_on, 0,
      nullif(btrim(p_institution), ''), null, null, null);
  else
    perform 1 from public.accounts a
     where a.id = v_account and a.user_id = v_uid and a.type = 'investment' and a.archived_at is null
     for update;
    if not found then raise exception 'Choose one of your active investment accounts'; end if;
    if exists (select 1 from public.investments i where i.account_id = v_account) then
      raise exception 'That account is already linked to a holding';
    end if;
  end if;

  insert into public.investments(user_id, account_id, name, kind, institution, identifier,
      opened_on, note)
  values (v_uid, v_account, v_name, coalesce(p_kind, 'other'), nullif(btrim(p_institution), ''),
      nullif(btrim(p_identifier), ''), p_opened_on, nullif(btrim(p_note), ''))
  returning id into v_inv;

  if p_value_paise is not null then
    insert into public.investment_valuations(user_id, investment_id, value_paise, as_of, note)
    values (v_uid, v_inv, p_value_paise, v_valued, 'Opening valuation');
  end if;
  perform private.finish_request(v_uid, p_request_id, 'create_investment', null, v_payload, v_inv);
  return v_inv;
end; $$;

-- 3. Contributions and redemptions ------------------------------------------------
create or replace function private.record_investment_operation(
  p_request_id uuid, p_investment_id uuid, p_kind public.investment_op_kind,
  p_counter_account_id uuid, p_amount_paise bigint, p_units numeric, p_full_redemption boolean,
  p_occurred_at timestamptz, p_note text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; inv public.investments%rowtype;
  v_target public.accounts%rowtype; v_counter public.accounts%rowtype; v_txn uuid; v_op uuid;
  v_units numeric; v_complete boolean; v_full boolean := coalesce(p_full_redemption, false);
  v_type public.txn_type; v_entries jsonb;
  v_payload jsonb := jsonb_build_object('investment', p_investment_id, 'kind', p_kind,
    'counter', p_counter_account_id, 'amount', p_amount_paise, 'units', p_units,
    'full', p_full_redemption, 'at', p_occurred_at, 'note', p_note);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'record_investment_operation', p_investment_id, v_payload);
  if c.seen then return c.result_id; end if;
  if p_kind not in ('contribution','withdrawal') then raise exception 'Choose a contribution or a redemption'; end if;
  if p_amount_paise is null or p_amount_paise <= 0 then raise exception 'Enter an amount greater than zero'; end if;
  if p_occurred_at is null then raise exception 'Choose when the money moved'; end if;
  if p_occurred_at > now() then raise exception 'An investment entry cannot be in the future'; end if;
  if char_length(coalesce(p_note, '')) > 200 then raise exception 'Keep the note under 200 characters'; end if;
  if p_kind <> 'withdrawal' and v_full then
    raise exception 'Only a redemption can close the whole holding';
  end if;
  if p_units is not null and p_units <= 0 then raise exception 'Units must be greater than zero'; end if;
  select * into inv from public.investments where id = p_investment_id and user_id = v_uid for update;
  if not found then raise exception 'This holding was not found'; end if;
  if inv.status <> 'active' then raise exception 'This holding is closed or archived'; end if;
  select * into v_target from public.accounts where id = inv.account_id and user_id = v_uid;
  if not found or v_target.archived_at is not null then
    raise exception 'Restore the holding''s account before recording a movement';
  end if;
  select * into v_counter from public.accounts where id = p_counter_account_id and user_id = v_uid;
  if not found then
    raise exception 'Choose the account the money %', case when p_kind = 'contribution' then 'came from' else 'went to' end;
  end if;
  if v_counter.archived_at is not null then raise exception 'Restore that account before recording a movement'; end if;
  if v_counter.id = inv.account_id then
    raise exception 'Choose an account other than the holding''s own account';
  end if;
  if v_counter.type in ('loan','investment') then
    raise exception 'Choose a bank, cash, wallet or deposit account';
  end if;

  if p_kind = 'withdrawal' then
    if v_full then
      if p_units is not null then
        raise exception 'Leave units empty for a full redemption';
      end if;
    else
      if p_units is null then
        raise exception 'Enter the units sold, or redeem everything';
      end if;
      select units, complete into v_units, v_complete from private.investment_units(inv.id);
      if not v_complete then
        raise exception 'Add the missing units to earlier entries before redeeming part of this holding';
      end if;
      if p_units > coalesce(v_units, 0) then
        raise exception 'You hold % units of this investment', coalesce(v_units, 0);
      end if;
    end if;
    v_type := 'investment_withdrawal';
    v_entries := jsonb_build_array(
      jsonb_build_object('account_id', inv.account_id, 'amount_paise', -p_amount_paise),
      jsonb_build_object('account_id', v_counter.id, 'amount_paise', p_amount_paise));
  else
    v_type := 'investment_contribution';
    v_entries := jsonb_build_array(
      jsonb_build_object('account_id', v_counter.id, 'amount_paise', -p_amount_paise),
      jsonb_build_object('account_id', inv.account_id, 'amount_paise', p_amount_paise));
  end if;

  v_txn := private.post_transaction(
    private.stable_uuid(p_request_id::text || ':transfer'), v_type, p_occurred_at,
    v_entries, null, null, null,
    coalesce(nullif(btrim(p_note), ''), inv.name || case when p_kind = 'contribution'
      then ' — contribution' else ' — redemption' end),
    '{}'::text[], null, 'manual', 'exact');
  insert into public.investment_operations(investment_id, user_id, kind, transaction_id,
      amount_paise, units, is_full_redemption, occurred_at, note, source, status)
  values (inv.id, v_uid, p_kind, v_txn, p_amount_paise, p_units, v_full, p_occurred_at,
      nullif(btrim(p_note), ''), 'manual', 'posted')
  returning id into v_op;
  perform private.finish_request(v_uid, p_request_id, 'record_investment_operation', p_investment_id, v_payload, v_op);
  return v_op;
end; $$;

create or replace function private.void_investment_operation(p_request_id uuid, p_operation_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; op public.investment_operations%rowtype;
  v_payload jsonb := jsonb_build_object('operation', p_operation_id);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'void_investment_operation', p_operation_id, v_payload);
  if c.seen then return c.result_id; end if;
  select * into op from public.investment_operations
   where id = p_operation_id and user_id = v_uid for update;
  if not found then raise exception 'This investment entry was not found'; end if;
  if op.status = 'void' then raise exception 'This investment entry is already voided'; end if;
  -- The cash movement and the metadata are retired together; both stay visible
  -- for audit as voided rows.
  update public.transactions set status = 'void'
   where id = op.transaction_id and user_id = v_uid and status = 'posted';
  update public.investment_operations set status = 'void' where id = op.id;
  perform private.finish_request(v_uid, p_request_id, 'void_investment_operation', p_operation_id, v_payload, op.id);
  return op.id;
end; $$;

create or replace function private.update_investment_operation_units(
  p_request_id uuid, p_operation_id uuid, p_units numeric
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; op public.investment_operations%rowtype;
  v_payload jsonb := jsonb_build_object('operation', p_operation_id, 'units', p_units);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'update_investment_operation', p_operation_id, v_payload);
  if c.seen then return c.result_id; end if;
  if p_units is null or p_units <= 0 then raise exception 'Units must be greater than zero'; end if;
  select * into op from public.investment_operations
   where id = p_operation_id and user_id = v_uid for update;
  if not found then raise exception 'This investment entry was not found'; end if;
  if op.status <> 'posted' then raise exception 'This investment entry is voided'; end if;
  if op.kind <> 'contribution' then raise exception 'Units are entered when recording a sale, not after it'; end if;
  if op.units is not null then raise exception 'Units are already recorded for this entry'; end if;
  update public.investment_operations set units = p_units where id = op.id;
  perform private.finish_request(v_uid, p_request_id, 'update_investment_operation', p_operation_id, v_payload, op.id);
  return op.id;
end; $$;

-- 4. SIP schedules ------------------------------------------------------------------
create or replace function private.create_investment_sip_rule(
  p_request_id uuid, p_investment_id uuid, p_source_account_id uuid, p_amount_paise bigint,
  p_frequency public.recurrence_frequency, p_start_date date, p_auto_post boolean, p_category_id uuid
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; inv public.investments%rowtype;
  v_src public.accounts%rowtype; v_cat uuid := p_category_id; v_today date;
  v_rule public.recurrence_rules%rowtype; v_rule_id uuid;
  v_payload jsonb := jsonb_build_object('investment', p_investment_id, 'source', p_source_account_id,
    'amount', p_amount_paise, 'frequency', p_frequency, 'start', p_start_date,
    'auto', p_auto_post, 'category', p_category_id);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'create_investment_sip_rule', p_investment_id, v_payload);
  if c.seen then return c.result_id; end if;
  v_today := (now() at time zone private.user_tz(v_uid))::date;
  select * into inv from public.investments where id = p_investment_id and user_id = v_uid for update;
  if not found then raise exception 'This holding was not found'; end if;
  if inv.status <> 'active' then raise exception 'This holding is closed or archived'; end if;
  if exists (select 1 from public.recurrence_rules r
             where r.investment_id = p_investment_id and r.user_id = v_uid and r.status <> 'ended') then
    raise exception 'This holding already has a SIP schedule';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then raise exception 'Enter the SIP amount'; end if;
  if p_frequency not in ('weekly','monthly','quarterly','yearly') then
    raise exception 'Choose a weekly, monthly, quarterly or yearly schedule';
  end if;
  if p_start_date is null then raise exception 'Choose the first contribution date'; end if;
  if p_start_date < v_today then raise exception 'The first contribution cannot be in the past'; end if;
  if p_start_date < inv.opened_on then raise exception 'The contribution cannot be before the holding opened'; end if;
  select * into v_src from public.accounts where id = p_source_account_id and user_id = v_uid;
  if not found then raise exception 'Choose the account the SIP is paid from'; end if;
  if v_src.archived_at is not null then raise exception 'Restore the source account first'; end if;
  if v_src.id = inv.account_id then
    raise exception 'Choose a source account different from the investment account';
  end if;
  if v_src.type in ('loan','investment') then
    raise exception 'Choose a bank, cash, wallet or deposit account';
  end if;
  if v_cat is null then
    select ct.id into v_cat from public.categories ct
     where ct.user_id = v_uid and ct.kind = 'expense' and ct.archived_at is null
     order by (ct.name = 'Investments') desc, ct.name limit 1;
  end if;
  if v_cat is null then raise exception 'Add an expense category for investment schedules'; end if;
  if not exists (select 1 from public.categories ct where ct.id = v_cat
                 and ct.user_id = v_uid and ct.kind = 'expense' and ct.archived_at is null) then
    raise exception 'Choose one of your expense categories';
  end if;

  insert into public.recurrence_rules(user_id, type, frequency, interval_count, start_date,
      local_time, timezone, amount_paise, is_variable, account_id, category_id,
      description, auto_post, investment_id, request_id)
  values (v_uid, 'expense', p_frequency, 1, p_start_date, '09:00', private.user_tz(v_uid),
      p_amount_paise, false, v_src.id, v_cat, 'SIP — ' || inv.name,
      coalesce(p_auto_post, false), inv.id, p_request_id)
  returning * into v_rule;
  v_rule_id := v_rule.id;
  perform private.recurrence_generate(v_uid, v_rule, v_today + 366);
  perform private.finish_request(v_uid, p_request_id, 'create_investment_sip_rule', p_investment_id, v_payload, v_rule_id);
  return v_rule_id;
end; $$;

-- 5. Scheduled SIP contributions post only when confirmed ---------------------------
create or replace function private.post_occurrence(
  p_uid uuid, p_request_id uuid, p_occ_id uuid, p_amount_paise bigint, p_occurred_at timestamptz,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text
) returns uuid language plpgsql security definer set search_path = public as $$
declare o public.recurrence_occurrences%rowtype; r public.recurrence_rules%rowtype;
  l public.loans%rowtype; inv public.investments%rowtype;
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
  elsif r.investment_id is not null then
    select * into inv from public.investments where id = r.investment_id and user_id = p_uid;
    if not found then raise exception 'The holding for this schedule was not found'; end if;
    if inv.status <> 'active' then
      raise exception 'This holding is closed or archived. End the SIP schedule first';
    end if;
    if inv.account_id = r.account_id then
      raise exception 'The source account cannot be the investment account';
    end if;
    if exists (select 1 from public.accounts a where a.id = inv.account_id
               and a.user_id = p_uid and a.archived_at is not null) then
      raise exception 'The investment account is archived. Restore it to post';
    end if;
    v_entries := jsonb_build_array(
      jsonb_build_object('account_id', r.account_id, 'amount_paise', -v_amt),
      jsonb_build_object('account_id', inv.account_id, 'amount_paise', v_amt));
    v_txn := private.post_transaction(
      private.stable_uuid(p_request_id::text || ':contribution'), 'investment_contribution', v_at,
      v_entries, null, coalesce(p_merchant, r.merchant), coalesce(p_payment_method, r.payment_method),
      coalesce(p_description, r.description, 'SIP — ' || inv.name), '{}'::text[], null, 'recurring', v_prec);
    insert into public.investment_operations(investment_id, user_id, kind, transaction_id,
        amount_paise, units, is_full_redemption, occurred_at, note, source, status)
    values (inv.id, p_uid, 'contribution', v_txn, v_amt, null, false, v_at,
        'Scheduled SIP; units not yet entered', 'recurring', 'posted')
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

create or replace view public.recurring_upcoming with (security_invoker = true) as
select o.id as occurrence_id, o.rule_id, o.user_id, o.local_date, o.postponed_to,
       coalesce(o.postponed_to, o.local_date) as scheduled_date,
       o.due_at, o.status, o.last_error, o.transaction_id, o.posted_at,
       coalesce(o.amount_paise, r.amount_paise) as amount_paise, r.is_variable,
       r.type, r.status as rule_status, r.auto_post, r.frequency, r.interval_count, r.anchor_day,
       r.start_date, r.end_date, r.local_time, r.timezone, r.merchant, r.description, r.payment_method,
       r.category_id, c.name as category_name, r.account_id, a.name as account_name, a.archived_at as account_archived_at,
       r.amount_paise as rule_amount_paise,
       r.loan_id, l.name as loan_name, l.account_id as loan_account_id,
       r.investment_id, i.name as investment_name, i.account_id as investment_account_id
from public.recurrence_occurrences o
join public.recurrence_rules r on r.id = o.rule_id and r.user_id = o.user_id
join public.accounts a on a.id = r.account_id and a.user_id = r.user_id
left join public.categories c on c.id = r.category_id and c.user_id = r.user_id
left join public.loans l on l.id = r.loan_id and l.user_id = r.user_id
left join public.investments i on i.id = r.investment_id and i.user_id = r.user_id;
revoke all on public.recurring_upcoming from anon, authenticated;
grant select on public.recurring_upcoming to authenticated, service_role;

-- 6. Generic transaction edits cannot break an investment link ----------------------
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
  if exists (select 1 from public.investment_operations io where io.user_id = v_uid
             and io.transaction_id = p_id) then
    raise exception 'This entry belongs to an investment. Change it from the holding instead';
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
  if exists (select 1 from public.investment_operations io where io.user_id = v_uid
             and io.transaction_id = p_id) then
    raise exception 'This entry belongs to an investment. Void it from the holding instead';
  end if;
  if t.type = 'expense' and exists (select 1 from public.transactions where refund_of_id = p_id and status = 'posted') then
    raise exception 'Void the refunds linked to this expense first'; end if;
  update public.transactions set status = 'void' where id = p_id;
  perform private.finish_request(v_uid, p_request_id, 'void', p_id, '{}'::jsonb, p_id);
  return p_id;
end; $$;
revoke execute on function private.void_transaction(uuid, uuid) from public, anon, authenticated;
grant execute on function private.void_transaction(uuid, uuid) to authenticated, service_role;

-- 7. Public invoker wrappers ---------------------------------------------------------
create or replace function public.create_investment(
  p_request_id uuid, p_name text, p_kind public.investment_kind default 'other',
  p_institution text default null, p_identifier text default null, p_opened_on date default null,
  p_account_id uuid default null, p_account_name text default null,
  p_value_paise bigint default null, p_valued_on date default null, p_note text default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.create_investment(p_request_id, p_name, p_kind, p_institution, p_identifier,
    p_opened_on, p_account_id, p_account_name, p_value_paise, p_valued_on, p_note);
$$;
create or replace function public.record_investment_operation(
  p_request_id uuid, p_investment_id uuid, p_kind public.investment_op_kind,
  p_counter_account_id uuid, p_amount_paise bigint, p_units numeric default null,
  p_full_redemption boolean default false, p_occurred_at timestamptz default null, p_note text default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.record_investment_operation(p_request_id, p_investment_id, p_kind,
    p_counter_account_id, p_amount_paise, p_units, p_full_redemption, p_occurred_at, p_note);
$$;
create or replace function public.void_investment_operation(p_request_id uuid, p_operation_id uuid)
returns uuid language sql security invoker set search_path = public as $$
  select private.void_investment_operation(p_request_id, p_operation_id);
$$;
create or replace function public.update_investment_operation_units(
  p_request_id uuid, p_operation_id uuid, p_units numeric
) returns uuid language sql security invoker set search_path = public as $$
  select private.update_investment_operation_units(p_request_id, p_operation_id, p_units);
$$;
create or replace function public.create_investment_sip_rule(
  p_request_id uuid, p_investment_id uuid, p_source_account_id uuid, p_amount_paise bigint,
  p_frequency public.recurrence_frequency, p_start_date date, p_auto_post boolean default false,
  p_category_id uuid default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.create_investment_sip_rule(p_request_id, p_investment_id, p_source_account_id,
    p_amount_paise, p_frequency, p_start_date, p_auto_post, p_category_id);
$$;

-- 8. Privileges ----------------------------------------------------------------------
revoke execute on function
  private.create_investment(uuid, text, public.investment_kind, text, text, date, uuid, text, bigint, date, text),
  private.record_investment_operation(uuid, uuid, public.investment_op_kind, uuid, bigint, numeric, boolean, timestamptz, text),
  private.void_investment_operation(uuid, uuid),
  private.update_investment_operation_units(uuid, uuid, numeric),
  private.create_investment_sip_rule(uuid, uuid, uuid, bigint, public.recurrence_frequency, date, boolean, uuid)
  from public, anon, authenticated;
grant execute on function
  private.create_investment(uuid, text, public.investment_kind, text, text, date, uuid, text, bigint, date, text),
  private.record_investment_operation(uuid, uuid, public.investment_op_kind, uuid, bigint, numeric, boolean, timestamptz, text),
  private.void_investment_operation(uuid, uuid),
  private.update_investment_operation_units(uuid, uuid, numeric),
  private.create_investment_sip_rule(uuid, uuid, uuid, bigint, public.recurrence_frequency, date, boolean, uuid)
  to authenticated, service_role;

revoke execute on function
  public.create_investment(uuid, text, public.investment_kind, text, text, date, uuid, text, bigint, date, text),
  public.record_investment_operation(uuid, uuid, public.investment_op_kind, uuid, bigint, numeric, boolean, timestamptz, text),
  public.void_investment_operation(uuid, uuid),
  public.update_investment_operation_units(uuid, uuid, numeric),
  public.create_investment_sip_rule(uuid, uuid, uuid, bigint, public.recurrence_frequency, date, boolean, uuid)
  from public, anon;
grant execute on function
  public.create_investment(uuid, text, public.investment_kind, text, text, date, uuid, text, bigint, date, text),
  public.record_investment_operation(uuid, uuid, public.investment_op_kind, uuid, bigint, numeric, boolean, timestamptz, text),
  public.void_investment_operation(uuid, uuid),
  public.update_investment_operation_units(uuid, uuid, numeric),
  public.create_investment_sip_rule(uuid, uuid, uuid, bigint, public.recurrence_frequency, date, boolean, uuid)
  to authenticated;
