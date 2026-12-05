-- F05: monthly budgets and loan management.
-- Local development migration; production application requires separate approval.
--
-- Design invariants:
--   * A loan never stores a balance. Its liability is the linked loan account's
--     derived balance (account_balances); loans.account_id is unique, so a loan
--     cannot duplicate an existing liability.
--   * Principal repayments are ledger transfers into the loan account. Interest
--     and fees are ordinary expenses. All cash movements use source accounts.
--   * loan_repayments is metadata over ledger transactions. An unallocated
--     repayment treats the whole payment as principal until the split is known;
--     allocation voids that transaction and reposts transfer + expense legs.
--   * Budgets are per-month limits; spending is always derived from posted
--     expenses and refunds in the user's timezone, never stored.

-- 1. Idempotency kinds -----------------------------------------------------------
alter table public.ledger_requests drop constraint if exists ledger_requests_kind_check;
alter table public.ledger_requests add constraint ledger_requests_kind_check
  check (kind in ('post','update','void','create_account',
                  'create_loan','record_loan_repayment','allocate_loan_repayment','create_loan_emi_rule'));

-- 2. Budgets ---------------------------------------------------------------------
create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  scope text not null check (scope in ('overall','category')),
  category_id uuid,
  period_month date not null,
  amount_paise bigint not null check (amount_paise > 0),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  check (extract(day from period_month) = 1),
  check ((scope = 'category') = (category_id is not null)),
  foreign key (category_id, user_id) references public.categories(id, user_id) on delete restrict
);
-- One live limit per month and scope; archiving frees the slot for a new limit.
create unique index budgets_overall_month_uidx on public.budgets(user_id, period_month)
  where scope = 'overall' and archived_at is null;
create unique index budgets_category_month_uidx on public.budgets(user_id, period_month, category_id)
  where scope = 'category' and archived_at is null;
create index budgets_user_month_idx on public.budgets(user_id, period_month);

create or replace function private.budgets_guard() returns trigger
language plpgsql set search_path = public as $$
declare ck public.category_kind;
begin
  if tg_op = 'UPDATE' then
    if new.user_id <> old.user_id or new.scope <> old.scope
       or new.period_month <> old.period_month
       or new.category_id is distinct from old.category_id then
      raise exception 'A budget''s scope, category and month cannot change';
    end if;
  end if;
  if new.scope = 'category' then
    select kind into ck from public.categories
     where id = new.category_id and user_id = new.user_id;
    if ck is distinct from 'expense' then
      raise exception 'Choose one of your expense categories';
    end if;
  end if;
  return new;
end; $$;
create trigger budgets_guard before insert or update on public.budgets
  for each row execute function private.budgets_guard();
create trigger budgets_updated_at before update on public.budgets
  for each row execute function public.set_updated_at();
create trigger budgets_audit after insert or update or delete on public.budgets
  for each row execute function private.audit_row();

alter table public.budgets enable row level security;
create policy "Users read own budgets" on public.budgets for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users create own budgets" on public.budgets for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users update own budgets" on public.budgets for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()))
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
revoke all on public.budgets from anon, authenticated;
grant select, insert, update on public.budgets to authenticated;
grant all on public.budgets to service_role;

-- 3. Loans -----------------------------------------------------------------------
create type public.loan_kind as enum ('education','personal','vehicle','other');
create type public.loan_rate_type as enum ('fixed','floating');
create type public.loan_status as enum ('active','moratorium','repayment','closed');

create table public.loans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_id uuid not null unique,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  lender text check (char_length(lender) <= 80),
  kind public.loan_kind not null default 'other',
  scheme text check (char_length(scheme) <= 80),
  sanctioned_paise bigint check (sanctioned_paise is null or sanctioned_paise > 0),
  disbursed_paise bigint check (disbursed_paise is null or disbursed_paise >= 0),
  annual_interest_rate numeric(5,2) check (annual_interest_rate is null
    or (annual_interest_rate >= 0 and annual_interest_rate <= 100)),
  rate_type public.loan_rate_type,
  opening_date date not null,
  repayment_start_date date,
  emi_paise bigint check (emi_paise is null or emi_paise > 0),
  emi_frequency public.recurrence_frequency check (emi_frequency is null
    or emi_frequency in ('weekly','monthly','quarterly','yearly')),
  next_installment_date date,
  maturity_date date,
  prepayment_charges text check (char_length(prepayment_charges) <= 200),
  -- The lender's verified figure is a reference the ledger is reconciled
  -- against; it is never added to account balances.
  lender_outstanding_paise bigint check (lender_outstanding_paise is null
    or lender_outstanding_paise >= 0),
  lender_verified_on date,
  status public.loan_status not null default 'active',
  closed_on date,
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  check ((status = 'closed') = (closed_on is not null)),
  check ((lender_outstanding_paise is null) = (lender_verified_on is null)),
  check (repayment_start_date is null or repayment_start_date >= opening_date),
  check (maturity_date is null or maturity_date >= opening_date),
  check (disbursed_paise is null or sanctioned_paise is null or disbursed_paise <= sanctioned_paise),
  foreign key (account_id, user_id) references public.accounts(id, user_id) on delete restrict
);
create index loans_user_idx on public.loans(user_id);

create or replace function private.loans_guard() returns trigger
language plpgsql set search_path = public as $$
declare v_type public.account_type;
begin
  select type into v_type from public.accounts
   where id = new.account_id and user_id = new.user_id;
  if v_type is distinct from 'loan' then
    raise exception 'Link this loan to a liability account of type loan';
  end if;
  if tg_op = 'UPDATE' and (new.account_id <> old.account_id or new.user_id <> old.user_id) then
    raise exception 'A loan''s linked account cannot change';
  end if;
  new.name := btrim(new.name);
  return new;
end; $$;
create trigger loans_guard before insert or update on public.loans
  for each row execute function private.loans_guard();
create trigger loans_updated_at before update on public.loans
  for each row execute function public.set_updated_at();
create trigger loans_audit after insert or update or delete on public.loans
  for each row execute function private.audit_row();

alter table public.loans enable row level security;
create policy "Users read own loans" on public.loans for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users create own loans" on public.loans for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users update own loans" on public.loans for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()))
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
revoke all on public.loans from anon, authenticated;
grant select, insert, update on public.loans to authenticated;
grant all on public.loans to service_role;

-- 4. Loan repayment metadata -------------------------------------------------------
create type public.loan_repayment_state as enum ('unallocated','allocated');

create table public.loan_repayments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  loan_id uuid not null,
  account_id uuid not null,
  transaction_id uuid,
  interest_txn_id uuid,
  fee_txn_id uuid,
  amount_paise bigint not null check (amount_paise > 0),
  principal_paise bigint not null default 0 check (principal_paise >= 0),
  interest_paise bigint not null default 0 check (interest_paise >= 0),
  fee_paise bigint not null default 0 check (fee_paise >= 0),
  status public.loan_repayment_state not null default 'unallocated',
  note text check (char_length(note) <= 200),
  paid_at timestamptz not null,
  source public.txn_source not null default 'manual',
  time_precision text not null default 'exact' check (time_precision in ('date','exact')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  check (principal_paise + interest_paise + fee_paise = amount_paise),
  check ((transaction_id is not null) = (principal_paise > 0)),
  check ((interest_txn_id is not null) = (interest_paise > 0)),
  check ((fee_txn_id is not null) = (fee_paise > 0)),
  check (status = 'allocated' or principal_paise = amount_paise),
  foreign key (loan_id, user_id) references public.loans(id, user_id) on delete cascade,
  foreign key (account_id, user_id) references public.accounts(id, user_id) on delete restrict,
  foreign key (transaction_id, user_id) references public.transactions(id, user_id) on delete cascade,
  foreign key (interest_txn_id, user_id) references public.transactions(id, user_id) on delete cascade,
  foreign key (fee_txn_id, user_id) references public.transactions(id, user_id) on delete cascade
);
create unique index loan_repayments_transaction_uidx on public.loan_repayments(transaction_id);
create index loan_repayments_loan_idx on public.loan_repayments(loan_id, paid_at desc);

create trigger loan_repayments_updated_at before update on public.loan_repayments
  for each row execute function public.set_updated_at();
create trigger loan_repayments_audit after insert or update or delete on public.loan_repayments
  for each row execute function private.audit_row();

alter table public.loan_repayments enable row level security;
create policy "Users read own loan repayments" on public.loan_repayments for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
revoke all on public.loan_repayments from anon, authenticated;
grant select on public.loan_repayments to authenticated;
grant all on public.loan_repayments to service_role;

-- 5. Recurring repayments -----------------------------------------------------------
alter table public.recurrence_rules add column loan_id uuid;
alter table public.recurrence_rules add constraint recurrence_rules_loan_fkey
  foreign key (loan_id, user_id) references public.loans(id, user_id) on delete restrict;
create unique index recurrence_rules_active_loan_uidx on public.recurrence_rules(loan_id)
  where loan_id is not null and status <> 'ended';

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
  if new.loan_id is not null then
    if new.type <> 'expense' then
      raise exception 'A loan repayment schedule is an expense rule';
    end if;
    if not exists (select 1 from public.loans l where l.id = new.loan_id and l.user_id = new.user_id) then
      raise exception 'This loan was not found';
    end if;
    if exists (select 1 from public.loans l where l.id = new.loan_id and l.user_id = new.user_id
               and (l.account_id = new.account_id or l.status = 'closed')) then
      raise exception 'Choose a repayment account different from the loan account of an open loan';
    end if;
  end if;
  return new;
end; $$;

-- Loan schedules post an unallocated repayment: the whole payment reduces the
-- loan (principal) until the lender's split is known. The split is never guessed.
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
    v_entries := jsonb_build_array(
      jsonb_build_object('account_id', r.account_id, 'amount_paise', -v_amt),
      jsonb_build_object('account_id', l.account_id, 'amount_paise', v_amt));
    v_txn := private.post_transaction(p_request_id, 'loan_repayment', v_at, v_entries,
      null, coalesce(p_merchant, r.merchant), coalesce(p_payment_method, r.payment_method),
      coalesce(p_description, r.description, l.name || ' repayment'), '{}'::text[], null, 'recurring', v_prec);
    insert into public.loan_repayments(loan_id, user_id, account_id, transaction_id, amount_paise,
        principal_paise, status, note, paid_at, source, time_precision)
    values (l.id, p_uid, r.account_id, v_txn, v_amt, v_amt, 'unallocated',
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

create or replace view public.recurring_upcoming with (security_invoker = true) as
select o.id as occurrence_id, o.rule_id, o.user_id, o.local_date, o.postponed_to,
       coalesce(o.postponed_to, o.local_date) as scheduled_date,
       o.due_at, o.status, o.last_error, o.transaction_id, o.posted_at,
       coalesce(o.amount_paise, r.amount_paise) as amount_paise, r.is_variable,
       r.type, r.status as rule_status, r.auto_post, r.frequency, r.interval_count, r.anchor_day,
       r.start_date, r.end_date, r.local_time, r.timezone, r.merchant, r.description, r.payment_method,
       r.category_id, c.name as category_name, r.account_id, a.name as account_name, a.archived_at as account_archived_at,
       r.amount_paise as rule_amount_paise,
       r.loan_id, l.name as loan_name, l.account_id as loan_account_id
from public.recurrence_occurrences o
join public.recurrence_rules r on r.id = o.rule_id and r.user_id = o.user_id
join public.accounts a on a.id = r.account_id and a.user_id = r.user_id
left join public.categories c on c.id = r.category_id and c.user_id = r.user_id
left join public.loans l on l.id = r.loan_id and l.user_id = r.user_id;
revoke all on public.recurring_upcoming from anon, authenticated;
grant select on public.recurring_upcoming to authenticated, service_role;

-- 6. Privileged loan operations ------------------------------------------------------
create or replace function private.create_loan(
  p_request_id uuid, p_name text, p_lender text, p_kind public.loan_kind, p_scheme text,
  p_sanctioned_paise bigint, p_disbursed_paise bigint, p_annual_interest_rate numeric,
  p_rate_type public.loan_rate_type, p_opening_date date, p_repayment_start_date date,
  p_emi_paise bigint, p_emi_frequency public.recurrence_frequency, p_next_installment_date date,
  p_maturity_date date, p_prepayment_charges text, p_lender_outstanding_paise bigint,
  p_lender_verified_on date, p_account_id uuid, p_account_name text, p_note text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; v_today date;
  v_outstanding bigint := p_lender_outstanding_paise;
  v_verified date := p_lender_verified_on;
  v_status public.loan_status; v_account uuid; v_loan uuid; v_name text;
  v_payload jsonb := jsonb_build_object('name', p_name, 'lender', p_lender, 'kind', p_kind,
    'scheme', p_scheme, 'sanctioned', p_sanctioned_paise, 'disbursed', p_disbursed_paise,
    'rate', p_annual_interest_rate, 'rate_type', p_rate_type, 'open', p_opening_date,
    'repay_start', p_repayment_start_date, 'emi', p_emi_paise, 'emi_freq', p_emi_frequency,
    'next_installment', p_next_installment_date, 'maturity', p_maturity_date,
    'prepay', p_prepayment_charges, 'outstanding', p_lender_outstanding_paise,
    'verified', p_lender_verified_on, 'account', p_account_id, 'account_name', p_account_name,
    'note', p_note);
begin
  if p_request_id is null then raise exception 'A request id is required'; end if;
  select * into c from private.claim_request(v_uid, p_request_id, 'create_loan', null, v_payload);
  if c.seen then return c.result_id; end if;
  v_today := (now() at time zone private.user_tz(v_uid))::date;
  v_name := btrim(coalesce(p_name, ''));
  if v_name = '' then raise exception 'Give this loan a name'; end if;
  if p_opening_date is null or p_opening_date > v_today then
    raise exception 'The opening date is required and cannot be in the future';
  end if;
  if p_repayment_start_date is not null and p_repayment_start_date < p_opening_date then
    raise exception 'Repayment cannot start before the loan opened';
  end if;
  if p_maturity_date is not null and p_maturity_date < p_opening_date then
    raise exception 'The maturity date cannot be before the opening date';
  end if;
  if p_sanctioned_paise is not null and p_sanctioned_paise <= 0 then
    raise exception 'The sanctioned amount must be positive';
  end if;
  if p_disbursed_paise is not null and (p_disbursed_paise < 0
      or (p_sanctioned_paise is not null and p_disbursed_paise > p_sanctioned_paise)) then
    raise exception 'The disbursed amount must be between zero and the sanctioned amount';
  end if;
  if p_annual_interest_rate is not null and (p_annual_interest_rate < 0 or p_annual_interest_rate > 100) then
    raise exception 'Enter a rate between 0 and 100';
  end if;
  if p_emi_paise is not null and p_emi_paise <= 0 then raise exception 'The EMI must be positive'; end if;
  if p_emi_paise is null and p_emi_frequency is not null then
    raise exception 'Enter the EMI amount';
  end if;
  if p_next_installment_date is not null and p_next_installment_date < p_opening_date then
    raise exception 'The next installment cannot be before the opening date';
  end if;
  if v_outstanding is not null and v_outstanding < 0 then
    raise exception 'The outstanding balance is a positive amount owed';
  end if;
  if v_outstanding is null and v_verified is not null then
    raise exception 'Enter the verified outstanding balance';
  end if;
  if v_outstanding is not null and v_verified is null then v_verified := v_today; end if;
  if v_verified is not null and v_verified > v_today then
    raise exception 'The verification date cannot be in the future';
  end if;
  if v_verified is not null and v_verified < p_opening_date then
    raise exception 'The verification date cannot be before the opening date';
  end if;

  v_status := case when p_repayment_start_date is not null and p_repayment_start_date > v_today
                   then 'moratorium'::public.loan_status
                   else 'active'::public.loan_status end;
  v_account := p_account_id;
  if v_account is null then
    if v_outstanding is null then
      raise exception 'Enter the current outstanding balance so the loan appears in your balances';
    end if;
    v_account := private.create_account(
      private.stable_uuid(p_request_id::text || ':account'),
      coalesce(nullif(btrim(p_account_name), ''), v_name), 'loan', p_opening_date,
      -v_outstanding, nullif(btrim(p_lender), ''), null, null, null);
  else
    perform 1 from public.accounts a
     where a.id = v_account and a.user_id = v_uid and a.type = 'loan' and a.archived_at is null
     for update;
    if not found then
      raise exception 'Choose one of your active loan accounts';
    end if;
    if exists (select 1 from public.loans l where l.account_id = v_account) then
      raise exception 'That account is already linked to a loan';
    end if;
  end if;

  insert into public.loans(user_id, account_id, name, lender, kind, scheme, sanctioned_paise,
      disbursed_paise, annual_interest_rate, rate_type, opening_date, repayment_start_date,
      emi_paise, emi_frequency, next_installment_date, maturity_date, prepayment_charges,
      lender_outstanding_paise, lender_verified_on, status, closed_on, note)
  values (v_uid, v_account, v_name, nullif(btrim(p_lender), ''), coalesce(p_kind, 'other'),
      nullif(btrim(p_scheme), ''), p_sanctioned_paise, p_disbursed_paise,
      p_annual_interest_rate, p_rate_type, p_opening_date, p_repayment_start_date,
      p_emi_paise, p_emi_frequency, p_next_installment_date, p_maturity_date,
      nullif(btrim(p_prepayment_charges), ''), v_outstanding, v_verified, v_status, null,
      nullif(btrim(p_note), ''))
  returning id into v_loan;
  perform private.finish_request(v_uid, p_request_id, 'create_loan', null, v_payload, v_loan);
  return v_loan;
end; $$;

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

  v_txn := private.post_transaction(
    private.stable_uuid(p_request_id::text || ':transfer'), 'loan_repayment', p_occurred_at,
    jsonb_build_array(
      jsonb_build_object('account_id', v_src.id, 'amount_paise', -p_amount_paise),
      jsonb_build_object('account_id', l.account_id, 'amount_paise', p_amount_paise)),
    null, null, null,
    coalesce(nullif(btrim(p_note), ''), 'Loan repayment — ' || l.name),
    '{}'::text[], null, 'manual', 'exact');
  insert into public.loan_repayments(loan_id, user_id, account_id, transaction_id, amount_paise,
      principal_paise, status, note, paid_at, source, time_precision)
  values (l.id, v_uid, v_src.id, v_txn, p_amount_paise, p_amount_paise, 'unallocated',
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

  -- The placeholder (unallocated) transaction or a previous split no longer
  -- describes the repayment, so it is voided before the confirmed legs are
  -- posted. The ledger keeps the voided rows for audit.
  if rep.transaction_id is not null and exists (select 1 from public.transactions
      where id = rep.transaction_id and status = 'posted') then
    perform private.void_transaction(private.stable_uuid(p_request_id::text || ':void-transfer'), rep.transaction_id);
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
         fee_paise = p_fee_paise, status = 'allocated',
         note = coalesce(v_desc, note)
   where id = rep.id;
  perform private.finish_request(v_uid, p_request_id, 'allocate_loan_repayment', p_repayment_id, v_payload, rep.id);
  return rep.id;
end; $$;

create or replace function private.create_loan_emi_rule(
  p_request_id uuid, p_loan_id uuid, p_source_account_id uuid, p_amount_paise bigint,
  p_frequency public.recurrence_frequency, p_start_date date, p_auto_post boolean, p_category_id uuid
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; l public.loans%rowtype;
  v_src public.accounts%rowtype; v_cat uuid := p_category_id; v_today date;
  v_rule public.recurrence_rules%rowtype; v_rule_id uuid;
  v_payload jsonb := jsonb_build_object('loan', p_loan_id, 'source', p_source_account_id,
    'amount', p_amount_paise, 'frequency', p_frequency, 'start', p_start_date,
    'auto', p_auto_post, 'category', p_category_id);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'create_loan_emi_rule', p_loan_id, v_payload);
  if c.seen then return c.result_id; end if;
  v_today := (now() at time zone private.user_tz(v_uid))::date;
  select * into l from public.loans where id = p_loan_id and user_id = v_uid for update;
  if not found then raise exception 'This loan was not found'; end if;
  if l.status = 'closed' then raise exception 'This loan is closed'; end if;
  if exists (select 1 from public.recurrence_rules r
             where r.loan_id = p_loan_id and r.user_id = v_uid and r.status <> 'ended') then
    raise exception 'This loan already has a repayment schedule';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then raise exception 'Enter the EMI amount'; end if;
  if p_frequency not in ('weekly','monthly','quarterly','yearly') then
    raise exception 'Choose a weekly, monthly, quarterly or yearly schedule';
  end if;
  if p_start_date is null then raise exception 'Choose the first installment date'; end if;
  if p_start_date < v_today then raise exception 'The first installment cannot be in the past'; end if;
  if p_start_date < l.opening_date then raise exception 'The installment cannot be before the opening date'; end if;
  select * into v_src from public.accounts where id = p_source_account_id and user_id = v_uid;
  if not found then raise exception 'Choose the account the EMI is paid from'; end if;
  if v_src.archived_at is not null then raise exception 'Restore the source account first'; end if;
  if v_src.type = 'loan' then raise exception 'An EMI cannot be paid from a loan account'; end if;
  if v_src.id = l.account_id then raise exception 'The source and loan accounts must differ'; end if;
  if v_cat is null then
    select ct.id into v_cat from public.categories ct
     where ct.user_id = v_uid and ct.kind = 'expense' and ct.archived_at is null
     order by (ct.name = 'Loan Interest') desc, ct.name limit 1;
  end if;
  if v_cat is null then raise exception 'Add an expense category for loan interest'; end if;
  if not exists (select 1 from public.categories ct where ct.id = v_cat
                 and ct.user_id = v_uid and ct.kind = 'expense' and ct.archived_at is null) then
    raise exception 'Choose one of your expense categories';
  end if;

  insert into public.recurrence_rules(user_id, type, frequency, interval_count, start_date,
      local_time, timezone, amount_paise, is_variable, account_id, category_id,
      description, auto_post, loan_id, request_id)
  values (v_uid, 'expense', p_frequency, 1, p_start_date, '09:00', private.user_tz(v_uid),
      p_amount_paise, false, v_src.id, v_cat, 'Loan repayment — ' || l.name,
      coalesce(p_auto_post, false), p_loan_id, p_request_id)
  returning * into v_rule;
  v_rule_id := v_rule.id;
  update public.loans
     set emi_paise = p_amount_paise, emi_frequency = p_frequency, next_installment_date = p_start_date
   where id = l.id;
  perform private.recurrence_generate(v_uid, v_rule, v_today + 366);
  perform private.finish_request(v_uid, p_request_id, 'create_loan_emi_rule', p_loan_id, v_payload, v_rule_id);
  return v_rule_id;
end; $$;

-- 7. Public invoker wrappers ---------------------------------------------------------
create or replace function public.create_loan(
  p_request_id uuid, p_name text, p_lender text default null, p_kind public.loan_kind default 'other',
  p_scheme text default null, p_sanctioned_paise bigint default null, p_disbursed_paise bigint default null,
  p_annual_interest_rate numeric default null, p_rate_type public.loan_rate_type default null,
  p_opening_date date default null, p_repayment_start_date date default null, p_emi_paise bigint default null,
  p_emi_frequency public.recurrence_frequency default null, p_next_installment_date date default null,
  p_maturity_date date default null, p_prepayment_charges text default null,
  p_lender_outstanding_paise bigint default null, p_lender_verified_on date default null,
  p_account_id uuid default null, p_account_name text default null, p_note text default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.create_loan(p_request_id, p_name, p_lender, p_kind, p_scheme, p_sanctioned_paise,
    p_disbursed_paise, p_annual_interest_rate, p_rate_type, p_opening_date, p_repayment_start_date,
    p_emi_paise, p_emi_frequency, p_next_installment_date, p_maturity_date, p_prepayment_charges,
    p_lender_outstanding_paise, p_lender_verified_on, p_account_id, p_account_name, p_note);
$$;
create or replace function public.record_loan_repayment(
  p_request_id uuid, p_loan_id uuid, p_source_account_id uuid, p_amount_paise bigint,
  p_occurred_at timestamptz, p_note text default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.record_loan_repayment(p_request_id, p_loan_id, p_source_account_id, p_amount_paise, p_occurred_at, p_note);
$$;
create or replace function public.allocate_loan_repayment(
  p_request_id uuid, p_repayment_id uuid, p_principal_paise bigint, p_interest_paise bigint,
  p_fee_paise bigint, p_expense_category_id uuid default null, p_note text default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.allocate_loan_repayment(p_request_id, p_repayment_id, p_principal_paise, p_interest_paise,
    p_fee_paise, p_expense_category_id, p_note);
$$;
create or replace function public.create_loan_emi_rule(
  p_request_id uuid, p_loan_id uuid, p_source_account_id uuid, p_amount_paise bigint,
  p_frequency public.recurrence_frequency, p_start_date date, p_auto_post boolean default false,
  p_category_id uuid default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.create_loan_emi_rule(p_request_id, p_loan_id, p_source_account_id, p_amount_paise,
    p_frequency, p_start_date, p_auto_post, p_category_id);
$$;

-- 8. Privileges (the creation-time hardening strips client EXECUTE) -------------------
revoke execute on function private.budgets_guard(), private.loans_guard() from public, anon, authenticated;
revoke execute on function private.recurrence_rule_defaults() from public, anon, authenticated;
revoke execute on function private.post_occurrence(uuid, uuid, uuid, bigint, timestamptz, uuid, text, text, text)
  from public, anon, authenticated;
revoke execute on function
  private.create_loan(uuid, text, text, public.loan_kind, text, bigint, bigint, numeric, public.loan_rate_type,
    date, date, bigint, public.recurrence_frequency, date, date, text, bigint, date, uuid, text, text),
  private.record_loan_repayment(uuid, uuid, uuid, bigint, timestamptz, text),
  private.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text),
  private.create_loan_emi_rule(uuid, uuid, uuid, bigint, public.recurrence_frequency, date, boolean, uuid)
  from public, anon, authenticated;
revoke execute on function
  public.create_loan(uuid, text, text, public.loan_kind, text, bigint, bigint, numeric, public.loan_rate_type,
    date, date, bigint, public.recurrence_frequency, date, date, text, bigint, date, uuid, text, text),
  public.record_loan_repayment(uuid, uuid, uuid, bigint, timestamptz, text),
  public.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text),
  public.create_loan_emi_rule(uuid, uuid, uuid, bigint, public.recurrence_frequency, date, boolean, uuid)
  from public, anon;

grant execute on function
  private.create_loan(uuid, text, text, public.loan_kind, text, bigint, bigint, numeric, public.loan_rate_type,
    date, date, bigint, public.recurrence_frequency, date, date, text, bigint, date, uuid, text, text),
  private.record_loan_repayment(uuid, uuid, uuid, bigint, timestamptz, text),
  private.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text),
  private.create_loan_emi_rule(uuid, uuid, uuid, bigint, public.recurrence_frequency, date, boolean, uuid),
  public.create_loan(uuid, text, text, public.loan_kind, text, bigint, bigint, numeric, public.loan_rate_type,
    date, date, bigint, public.recurrence_frequency, date, date, text, bigint, date, uuid, text, text),
  public.record_loan_repayment(uuid, uuid, uuid, bigint, timestamptz, text),
  public.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text),
  public.create_loan_emi_rule(uuid, uuid, uuid, bigint, public.recurrence_frequency, date, boolean, uuid)
  to authenticated;
