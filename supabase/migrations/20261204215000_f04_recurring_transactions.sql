-- F04: accurate time precision and the recurring transaction engine.
-- Local development migration; production application requires separate approval.

-- 1. Time precision -------------------------------------------------------------
-- Legacy rows were written at an artificial local noon, so they are date-only.
alter table public.transactions
  add column time_precision text not null default 'date'
    check (time_precision in ('date', 'exact'));
alter table public.transactions alter column time_precision set default 'exact';

-- 2. Server-side timezone helpers ----------------------------------------------
create or replace function private.user_tz(p_uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select p.timezone from public.user_preferences p
      join pg_timezone_names z on z.name = p.timezone
     where p.user_id = p_uid),
    'Asia/Kolkata');
$$;

-- Re-declare invariant checks against the owner's timezone instead of IST.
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

-- Onboarding and account creation must use the owner's timezone and date-only precision.
create or replace function private.complete_onboarding(p_display_name text, p_accounts jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := private.require_owner(); a jsonb; v_acc uuid; v_type public.account_type; v_open date; v_amt bigint;
  v_txn uuid; v_default uuid; v_done timestamptz; v_tz text := private.user_tz(v_uid);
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
    if v_open is null or v_open > (now() at time zone v_tz)::date then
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
      insert into public.transactions(user_id, type, occurred_at, source, description, time_precision)
      values (v_uid, 'opening_balance', (v_open::timestamp at time zone v_tz), 'onboarding', 'Opening balance', 'date')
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

create or replace function private.create_account(
  p_request_id uuid, p_name text, p_type public.account_type, p_opening_date date, p_opening_balance_paise bigint,
  p_institution text, p_last4 text, p_color text, p_icon text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; v_acc uuid; v_txn uuid; v_tz text := private.user_tz(v_uid);
  v_payload jsonb := jsonb_build_object('name', p_name, 'type', p_type, 'open', p_opening_date, 'amt', p_opening_balance_paise,
    'inst', p_institution, 'last4', p_last4, 'color', p_color, 'icon', p_icon);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'create_account', null, v_payload);
  if c.seen then return c.result_id; end if;
  if p_opening_date is null or p_opening_date > (now() at time zone v_tz)::date then
    raise exception 'Opening date is required and cannot be in the future'; end if;
  if p_type in ('credit_card','loan') and coalesce(p_opening_balance_paise, 0) > 0 then
    raise exception 'Amounts owed on credit cards and loans are stored as negative balances'; end if;
  if p_type not in ('credit_card','loan','other') and coalesce(p_opening_balance_paise, 0) < 0 then
    raise exception 'Opening balance for this account type cannot be negative'; end if;
  if (select count(*) from public.accounts where user_id = v_uid) >= 100 then raise exception 'Too many accounts'; end if;
  insert into public.accounts(user_id, name, type, institution, last4, opening_date, color, icon)
  values (v_uid, btrim(p_name), p_type, nullif(btrim(p_institution), ''), nullif(p_last4, ''), p_opening_date, nullif(p_color, ''), nullif(p_icon, ''))
  returning id into v_acc;
  if coalesce(p_opening_balance_paise, 0) <> 0 then
    insert into public.transactions(user_id, type, occurred_at, source, description, time_precision)
    values (v_uid, 'opening_balance', (p_opening_date::timestamp at time zone v_tz), 'manual', 'Opening balance', 'date')
    returning id into v_txn;
    insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise) values (v_txn, v_uid, v_acc, p_opening_balance_paise);
  end if;
  perform private.finish_request(v_uid, p_request_id, 'create_account', null, v_payload, v_acc);
  return v_acc;
end; $$;

-- 3. Post/update gain source and time precision --------------------------------
drop function if exists public.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid);
drop function if exists private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid);

create function private.post_transaction(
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
  if p_type in ('opening_balance', 'adjustment') then raise exception 'This transaction type cannot be posted here'; end if;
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

drop function if exists public.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[]);
drop function if exists private.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[]);

create function private.update_transaction(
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

create function public.post_transaction(
  p_request_id uuid, p_type public.txn_type, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null,
  p_description text default null, p_tags text[] default '{}', p_refund_of_id uuid default null,
  p_source public.txn_source default 'manual', p_time_precision text default 'exact'
) returns uuid language sql security invoker set search_path = public as $$
  select private.post_transaction(p_request_id, p_type, p_occurred_at, p_entries, p_category_id, p_merchant, p_payment_method, p_description, p_tags, p_refund_of_id, p_source, p_time_precision);
$$;

create function public.update_transaction(
  p_request_id uuid, p_id uuid, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null,
  p_description text default null, p_tags text[] default '{}', p_time_precision text default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.update_transaction(p_request_id, p_id, p_occurred_at, p_entries, p_category_id, p_merchant, p_payment_method, p_description, p_tags, p_time_precision);
$$;

revoke execute on function
  private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid, public.txn_source, text),
  private.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[], text),
  private.complete_onboarding(text, jsonb),
  private.create_account(uuid, text, public.account_type, date, bigint, text, text, text, text),
  private.user_tz(uuid)
  from public, anon, authenticated;
revoke execute on function
  public.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid, public.txn_source, text),
  public.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[], text)
  from public, anon;

grant execute on function
  private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid, public.txn_source, text),
  private.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[], text),
  private.complete_onboarding(text, jsonb),
  private.create_account(uuid, text, public.account_type, date, bigint, text, text, text, text),
  public.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid, public.txn_source, text),
  public.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[], text)
  to authenticated;

-- user_tz is called by deferred invariant triggers at COMMIT in the caller's context.
grant execute on function private.user_tz(uuid) to authenticated, service_role;

-- 4. Recurrence model -----------------------------------------------------------
create type public.recurrence_frequency as enum ('daily', 'weekly', 'monthly', 'quarterly', 'yearly');
create type public.recurrence_status as enum ('active', 'paused', 'ended');
create type public.occurrence_status as enum ('upcoming', 'posted', 'skipped');

create table public.recurrence_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type public.txn_type not null check (type in ('expense', 'income')),
  status public.recurrence_status not null default 'active',
  frequency public.recurrence_frequency not null,
  interval_count int not null default 1 check (interval_count between 1 and 24),
  start_date date not null,
  end_date date,
  anchor_day int check (anchor_day between 1 and 31),
  local_time time not null default '09:00',
  timezone text not null,
  amount_paise bigint check (amount_paise is null or amount_paise > 0),
  is_variable boolean not null default false,
  account_id uuid not null,
  category_id uuid not null,
  merchant text check (char_length(merchant) <= 120),
  description text check (char_length(description) <= 500),
  payment_method text check (char_length(payment_method) <= 40),
  auto_post boolean not null default false,
  paused_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  constraint recurrence_rules_window check (end_date is null or end_date >= start_date),
  constraint recurrence_rules_paused check ((status = 'paused') = (paused_at is not null)),
  constraint recurrence_rules_ended check ((status = 'ended') = (ended_at is not null)),
  constraint recurrence_rules_amount check (is_variable or amount_paise is not null),
  foreign key (account_id, user_id) references public.accounts(id, user_id) on delete restrict,
  foreign key (category_id, user_id) references public.categories(id, user_id) on delete restrict
);
create index recurrence_rules_user_status_idx on public.recurrence_rules(user_id, status);

create table public.recurrence_occurrences (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid not null,
  user_id uuid not null,
  local_date date not null,
  postponed_to date,
  due_at timestamptz not null,
  status public.occurrence_status not null default 'upcoming',
  amount_paise bigint check (amount_paise is null or amount_paise > 0),
  transaction_id uuid,
  posted_at timestamptz,
  skipped_at timestamptz,
  last_error text check (char_length(last_error) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  unique (rule_id, local_date),
  unique (transaction_id),
  constraint recurrence_occurrences_posted check ((status = 'posted') = (posted_at is not null)),
  constraint recurrence_occurrences_skipped check ((status = 'skipped') = (skipped_at is not null)),
  constraint recurrence_occurrences_needs_txn check (status <> 'posted' or transaction_id is not null),
  foreign key (rule_id, user_id) references public.recurrence_rules(id, user_id) on delete cascade,
  foreign key (transaction_id, user_id) references public.transactions(id, user_id) on delete set null (transaction_id)
);
create index recurrence_occurrences_user_due_idx on public.recurrence_occurrences(user_id, status, due_at);
create index recurrence_occurrences_rule_idx on public.recurrence_occurrences(rule_id);

alter table public.recurrence_rules enable row level security;
alter table public.recurrence_occurrences enable row level security;

create policy "Users read own recurrence rules" on public.recurrence_rules for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users create own recurrence rules" on public.recurrence_rules for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users update own recurrence rules" on public.recurrence_rules for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()))
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users delete own recurrence rules" on public.recurrence_rules for delete to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));

create policy "Users read own occurrences" on public.recurrence_occurrences for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));

revoke all on public.recurrence_rules, public.recurrence_occurrences from anon, authenticated;
grant select, insert, update, delete on public.recurrence_rules to authenticated;
grant select on public.recurrence_occurrences to authenticated;
grant all on public.recurrence_rules, public.recurrence_occurrences to service_role;

create trigger recurrence_rules_updated_at before update on public.recurrence_rules
  for each row execute function public.set_updated_at();
create trigger recurrence_occurrences_updated_at before update on public.recurrence_occurrences
  for each row execute function public.set_updated_at();
create trigger recurrence_rules_audit after insert or update or delete on public.recurrence_rules
  for each row execute function private.audit_row();

-- 5. Schedule math --------------------------------------------------------------
-- Day-of-month keeps the original anchor: 31 Jan -> 28 Feb -> 31 Mar.
create or replace function private.recurrence_local_date(
  p_frequency public.recurrence_frequency, p_interval int, p_start date, p_anchor_day int, p_index int
) returns date language sql immutable set search_path = public as $$
  select case p_frequency
    when 'daily' then p_start + (p_interval * p_index)
    when 'weekly' then p_start + (7 * p_interval * p_index)
    else (
      select (m.month_start + (least(p_anchor_day, extract(day from m.month_last)::int) - 1))::date
      from (
        select (date_trunc('month', p_start)::date
                 + (n.months || ' months')::interval)::date as month_start,
               (date_trunc('month', p_start)::date
                 + (n.months || ' months')::interval + interval '1 month - 1 day')::date as month_last
        from (select case p_frequency
                       when 'monthly' then p_interval * p_index
                       when 'quarterly' then 3 * p_interval * p_index
                       else 12 * p_interval * p_index end as months) n
      ) m
    )
  end;
$$;

-- DST policy: PostgreSQL shifts nonexistent local times forward and resolves
-- ambiguous times to standard time. Both are deterministic and documented.
create or replace function private.zoned_instant(p_date date, p_time time, p_tz text)
returns timestamptz language sql stable set search_path = public as $$
  select (p_date + p_time) at time zone p_tz;
$$;

create or replace function private.stable_uuid(p_text text) returns uuid
language sql immutable as $$
  select (substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3)
          || '-8' || substr(h, 18, 3) || '-' || substr(h, 21, 12))::uuid
  from (select md5(p_text) as h) x;
$$;

-- 6. Rule validation ------------------------------------------------------------
create or replace function private.recurrence_rule_defaults() returns trigger
language plpgsql set search_path = public as $$
begin
  new.merchant := nullif(btrim(coalesce(new.merchant, '')), '');
  new.description := nullif(btrim(coalesce(new.description, '')), '');
  new.payment_method := nullif(btrim(coalesce(new.payment_method, '')), '');
  if new.timezone is null or btrim(new.timezone) = '' then
    select timezone into new.timezone from public.user_preferences where user_id = new.user_id;
  end if;
  if new.timezone is null then new.timezone := 'Asia/Kolkata'; end if;
  if not exists (select 1 from pg_timezone_names where name = new.timezone) then
    raise exception 'Unknown time zone %', new.timezone;
  end if;
  new.anchor_day := coalesce(new.anchor_day, extract(day from new.start_date)::int);
  if not exists (select 1 from public.categories c where c.id = new.category_id and c.user_id = new.user_id
                 and c.kind = new.type::text::public.category_kind) then
    raise exception 'Choose a % category', new.type;
  end if;
  if exists (select 1 from public.accounts a where a.id = new.account_id and a.user_id = new.user_id and a.archived_at is not null) then
    raise exception 'Restore this account before using it in a recurring rule';
  end if;
  return new;
end; $$;

create or replace function private.recurrence_rule_changed() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.frequency, new.interval_count, new.start_date, new.anchor_day, new.end_date, new.local_time, new.timezone)
     is distinct from
     (old.frequency, old.interval_count, old.start_date, old.anchor_day, old.end_date, old.local_time, old.timezone) then
    delete from public.recurrence_occurrences where rule_id = new.id and status = 'upcoming';
  end if;
  return null;
end; $$;

create trigger recurrence_rules_defaults before insert or update on public.recurrence_rules
  for each row execute function private.recurrence_rule_defaults();
create trigger recurrence_rules_changed after update on public.recurrence_rules
  for each row execute function private.recurrence_rule_changed();

-- 7. Generation and posting -----------------------------------------------------
create or replace function private.recurrence_generate(p_uid uuid, p_rule public.recurrence_rules, p_through date)
returns int language plpgsql security definer set search_path = public as $$
declare v_date date; k int := 0; n int := 0; v_rows int;
begin
  if p_rule.status = 'ended' then return 0; end if;
  loop
    v_date := private.recurrence_local_date(p_rule.frequency, p_rule.interval_count, p_rule.start_date,
                                            coalesce(p_rule.anchor_day, extract(day from p_rule.start_date)::int), k);
    exit when v_date > least(p_through, coalesce(p_rule.end_date, '9999-12-31'::date));
    exit when k > 5000;
    insert into public.recurrence_occurrences(rule_id, user_id, local_date, due_at)
    values (p_rule.id, p_uid, v_date, private.zoned_instant(v_date, p_rule.local_time, p_rule.timezone))
    on conflict (rule_id, local_date) do nothing;
    get diagnostics v_rows = row_count;
    n := n + v_rows;
    k := k + 1;
  end loop;
  return n;
end; $$;

create or replace function private.post_occurrence(
  p_uid uuid, p_request_id uuid, p_occ_id uuid, p_amount_paise bigint, p_occurred_at timestamptz,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text
) returns uuid language plpgsql security definer set search_path = public as $$
declare o public.recurrence_occurrences%rowtype; r public.recurrence_rules%rowtype;
  v_amt bigint; v_at timestamptz; v_txn uuid; v_entries jsonb; v_prec text; v_acct record;
begin
  select * into o from public.recurrence_occurrences where id = p_occ_id and user_id = p_uid;
  if not found then raise exception 'This scheduled item was not found'; end if;
  -- Lock order is always rule then occurrence, matching the lifecycle operations.
  select * into r from public.recurrence_rules where id = o.rule_id and user_id = p_uid for update;
  select * into o from public.recurrence_occurrences where id = p_occ_id and user_id = p_uid for update;
  if not found then raise exception 'This scheduled item was not found'; end if;
  if o.status = 'posted' then
    if o.transaction_id is not null then return o.transaction_id; end if;
    raise exception 'This item was already posted';
  end if;
  if o.status <> 'upcoming' then raise exception 'This item was skipped; nothing to post'; end if;
  v_amt := coalesce(p_amount_paise, o.amount_paise, r.amount_paise);
  if v_amt is null or v_amt <= 0 then raise exception 'Enter the amount for this occurrence'; end if;
  select a.id, a.archived_at into v_acct from public.accounts a where a.id = r.account_id and a.user_id = p_uid;
  if v_acct.archived_at is not null then
    raise exception 'The account for this rule is archived. Restore it to post';
  end if;
  v_at := coalesce(p_occurred_at, private.zoned_instant(coalesce(o.postponed_to, o.local_date), r.local_time, r.timezone));
  -- A scheduled time is expected activity, not a verified payment time.
  v_prec := case when p_occurred_at is null then 'date' else 'exact' end;
  v_entries := jsonb_build_array(jsonb_build_object('account_id', r.account_id,
    'amount_paise', case when r.type = 'expense' then -v_amt else v_amt end));
  v_txn := private.post_transaction(p_request_id, r.type, v_at, v_entries,
    coalesce(p_category_id, r.category_id), coalesce(p_merchant, r.merchant), coalesce(p_payment_method, r.payment_method),
    coalesce(p_description, r.description), '{}'::text[], null, 'recurring', v_prec);
  update public.recurrence_occurrences
     set status = 'posted', transaction_id = v_txn, posted_at = now(), amount_paise = v_amt, last_error = null
   where id = o.id and status = 'upcoming';
  return v_txn;
end; $$;

revoke execute on function private.post_occurrence(uuid, uuid, uuid, bigint, timestamptz, uuid, text, text, text) from public, anon, authenticated;

-- 8. Client-facing operations ---------------------------------------------------
create or replace function private.confirm_occurrence(
  p_request_id uuid, p_occ_id uuid, p_amount_paise bigint default null, p_occurred_at timestamptz default null,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null, p_description text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner();
begin
  return private.post_occurrence(v_uid, p_request_id, p_occ_id, p_amount_paise, p_occurred_at,
                                 p_category_id, p_merchant, p_payment_method, p_description);
end; $$;

create or replace function private.skip_occurrence(p_occ_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner();
begin
  update public.recurrence_occurrences
     set status = 'skipped', skipped_at = now(), last_error = null
   where id = p_occ_id and user_id = v_uid and status = 'upcoming';
  if not found then raise exception 'Only upcoming items can be skipped'; end if;
  return p_occ_id;
end; $$;

create or replace function private.postpone_occurrence(p_occ_id uuid, p_to date) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); o record; r record;
begin
  if p_to is null then raise exception 'Choose a new date'; end if;
  select o2.* into o from public.recurrence_occurrences o2 where o2.id = p_occ_id and o2.user_id = v_uid for update;
  if not found then raise exception 'This scheduled item was not found'; end if;
  select * into r from public.recurrence_rules where id = o.rule_id and user_id = v_uid;
  if o.status <> 'upcoming' then raise exception 'Only upcoming items can be postponed'; end if;
  if p_to <= o.local_date then raise exception 'Postpone to a later date'; end if;
  if r.end_date is not null and p_to > r.end_date then raise exception 'The new date is after this rule ends'; end if;
  update public.recurrence_occurrences
     set postponed_to = p_to, due_at = private.zoned_instant(p_to, r.local_time, r.timezone), last_error = null
   where id = p_occ_id;
  return p_occ_id;
end; $$;

create or replace function private.set_recurrence_status(p_id uuid, p_status public.recurrence_status) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); r public.recurrence_rules%rowtype;
begin
  select * into r from public.recurrence_rules where id = p_id and user_id = v_uid for update;
  if not found then raise exception 'This recurring rule was not found'; end if;
  if r.status = 'ended' then raise exception 'This rule has ended'; end if;
  if p_status = r.status then return; end if;
  if p_status = 'ended' then
    delete from public.recurrence_occurrences
     where rule_id = p_id and status = 'upcoming'
       and local_date > (now() at time zone r.timezone)::date;
  end if;
  update public.recurrence_rules
     set status = p_status,
         paused_at = case when p_status = 'paused' then now() else null end,
         ended_at = case when p_status = 'ended' then now() else null end
   where id = p_id;
end; $$;

create or replace function private.recurrence_catch_up(p_uid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare o record; n int := 0;
begin
  for o in
    select o2.id from public.recurrence_occurrences o2
      join public.recurrence_rules r on r.id = o2.rule_id and r.user_id = o2.user_id
     where o2.user_id = p_uid and o2.status = 'upcoming' and r.status = 'active' and r.auto_post
       and o2.due_at <= now()
     order by o2.due_at
  loop
    begin
      perform private.post_occurrence(p_uid, private.stable_uuid('auto:' || o.id::text), o.id, null, null, null, null, null, null);
      n := n + 1;
    exception when others then
      update public.recurrence_occurrences set last_error = left(sqlerrm, 200) where id = o.id;
    end;
  end loop;
  return n;
end; $$;

create or replace function private.recurrence_sync_for(p_uid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare r public.recurrence_rules%rowtype; n int := 0;
begin
  for r in select * from public.recurrence_rules where user_id = p_uid and status <> 'ended' loop
    n := n + private.recurrence_generate(p_uid, r, (now() at time zone r.timezone)::date + 366);
  end loop;
  perform private.recurrence_catch_up(p_uid);
  return n;
end; $$;

-- 9. Public invoker wrappers ----------------------------------------------------
create or replace function public.confirm_occurrence(
  p_request_id uuid, p_occurrence_id uuid, p_amount_paise bigint default null, p_occurred_at timestamptz default null,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null, p_description text default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.confirm_occurrence(p_request_id, p_occurrence_id, p_amount_paise, p_occurred_at, p_category_id, p_merchant, p_payment_method, p_description);
$$;
create or replace function public.skip_occurrence(p_occurrence_id uuid) returns uuid
language sql security invoker set search_path = public as $$ select private.skip_occurrence(p_occurrence_id); $$;
create or replace function public.postpone_occurrence(p_occurrence_id uuid, p_to date) returns uuid
language sql security invoker set search_path = public as $$ select private.postpone_occurrence(p_occurrence_id, p_to); $$;
create or replace function public.set_recurrence_status(p_rule_id uuid, p_status public.recurrence_status) returns void
language sql security invoker set search_path = public as $$ select private.set_recurrence_status(p_rule_id, p_status); $$;
create or replace function private.recurrence_sync_self() returns int
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner();
begin
  return private.recurrence_sync_for(v_uid);
end; $$;
create or replace function public.recurrence_sync() returns int
language sql security invoker set search_path = public as $$
  select private.recurrence_sync_self();
$$;

revoke execute on function
  private.confirm_occurrence(uuid, uuid, bigint, timestamptz, uuid, text, text, text),
  private.skip_occurrence(uuid), private.postpone_occurrence(uuid, date),
  private.set_recurrence_status(uuid, public.recurrence_status),
  private.recurrence_generate(uuid, public.recurrence_rules, date),
  private.recurrence_catch_up(uuid), private.recurrence_sync_for(uuid), private.recurrence_sync_self(),
  private.recurrence_rule_defaults(), private.recurrence_rule_changed(),
  private.stable_uuid(text), private.zoned_instant(date, time, text),
  private.recurrence_local_date(public.recurrence_frequency, int, date, int, int)
  from public, anon, authenticated;
revoke execute on function
  public.confirm_occurrence(uuid, uuid, bigint, timestamptz, uuid, text, text, text),
  public.skip_occurrence(uuid), public.postpone_occurrence(uuid, date),
  public.set_recurrence_status(uuid, public.recurrence_status), public.recurrence_sync()
  from public, anon;

grant execute on function
  private.confirm_occurrence(uuid, uuid, bigint, timestamptz, uuid, text, text, text),
  private.skip_occurrence(uuid), private.postpone_occurrence(uuid, date),
  private.set_recurrence_status(uuid, public.recurrence_status),
  private.recurrence_sync_self(),
  public.confirm_occurrence(uuid, uuid, bigint, timestamptz, uuid, text, text, text),
  public.skip_occurrence(uuid), public.postpone_occurrence(uuid, date),
  public.set_recurrence_status(uuid, public.recurrence_status), public.recurrence_sync()
  to authenticated;

-- 10. Upcoming activity view ----------------------------------------------------
create or replace view public.recurring_upcoming with (security_invoker = true) as
select o.id as occurrence_id, o.rule_id, o.user_id, o.local_date, o.postponed_to,
       coalesce(o.postponed_to, o.local_date) as scheduled_date,
       o.due_at, o.status, o.last_error, o.transaction_id, o.posted_at,
       coalesce(o.amount_paise, r.amount_paise) as amount_paise, r.is_variable,
       r.type, r.status as rule_status, r.auto_post, r.frequency, r.interval_count, r.anchor_day,
       r.start_date, r.end_date, r.local_time, r.timezone, r.merchant, r.description, r.payment_method,
       r.category_id, c.name as category_name, r.account_id, a.name as account_name, a.archived_at as account_archived_at,
       r.amount_paise as rule_amount_paise
from public.recurrence_occurrences o
join public.recurrence_rules r on r.id = o.rule_id and r.user_id = o.user_id
join public.accounts a on a.id = r.account_id and a.user_id = r.user_id
left join public.categories c on c.id = r.category_id and c.user_id = r.user_id;
revoke all on public.recurring_upcoming from anon, authenticated;
grant select on public.recurring_upcoming to authenticated, service_role;

-- 11. pg_cron auto-posting (guarded; login catch-up is the fallback) ------------
create or replace function private.run_recurring_auto() returns void
language plpgsql security definer set search_path = public as $$
declare u record;
begin
  for u in select distinct r.user_id from public.recurrence_rules r where r.status = 'active' and r.auto_post loop
    begin
      perform set_config('request.jwt.claims',
        json_build_object('sub', u.user_id, 'role', 'authenticated')::text, true);
      perform private.recurrence_sync_for(u.user_id);
    exception when others then
      -- One bad account or disabled membership must not stop other users.
      null;
    end;
  end loop;
end; $$;
revoke execute on function private.run_recurring_auto() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
    exception when others then
      raise warning 'F04: pg_cron not installed (%); login catch-up remains active', sqlerrm;
    end;
  end if;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if not exists (select 1 from cron.job where jobname = 'finledger-recurring-auto') then
      perform cron.schedule('finledger-recurring-auto', '7 * * * *', 'select private.run_recurring_auto();');
    end if;
  end if;
end $$;
