-- F06: investments and savings goals.
-- Local development migration; production application requires separate approval.
--
-- Design invariants:
--   * A holding never stores its value. Operations are ledger transfers between
--     a source/destination account and the holding's linked investment account;
--     units, cost basis and realized gains are derived from those operations.
--   * The latest manual valuation is the only source of market value. Missing
--     or stale valuations are reported, never estimated. Unrealized gains never
--     touch ledger balances.
--   * Goals earmark money; goal_allocations never create ledger entries and
--     never create assets. Allocations cannot exceed the linked account's
--     balance or the money available across asset accounts.

-- 1. Idempotency kinds -----------------------------------------------------------
alter table public.ledger_requests drop constraint if exists ledger_requests_kind_check;
alter table public.ledger_requests add constraint ledger_requests_kind_check
  check (kind in ('post','update','void','create_account',
                  'create_loan','record_loan_repayment','allocate_loan_repayment','create_loan_emi_rule',
                  'create_investment','record_investment_operation','void_investment_operation',
                  'update_investment_operation','create_investment_sip_rule'));

-- 2. Enums -----------------------------------------------------------------------
create type public.investment_kind as enum ('mutual_fund','stock_etf','fd_rd','other');
create type public.investment_status as enum ('active','closed','archived');
create type public.investment_op_kind as enum ('contribution','withdrawal');
create type public.goal_category as enum ('emergency_fund','education','loan_repayment','purchase','long_term','other');
create type public.goal_status as enum ('active','paused','completed','archived');

-- 3. Investment holdings -----------------------------------------------------------
create table public.investments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  account_id uuid not null unique,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  kind public.investment_kind not null default 'other',
  institution text check (char_length(institution) <= 80),
  identifier text check (char_length(identifier) <= 40),
  opened_on date not null,
  status public.investment_status not null default 'active',
  closed_on date,
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  check ((status = 'closed') = (closed_on is not null)),
  foreign key (account_id, user_id) references public.accounts(id, user_id) on delete restrict
);
create index investments_user_idx on public.investments(user_id);

create or replace function private.investments_guard() returns trigger
language plpgsql set search_path = public as $$
declare v_type public.account_type;
begin
  if tg_op = 'UPDATE' then
    if new.account_id <> old.account_id or new.user_id <> old.user_id then
      raise exception 'A holding''s linked account cannot change';
    end if;
    if new.opened_on <> old.opened_on then
      raise exception 'The opening date cannot change';
    end if;
  end if;
  select type into v_type from public.accounts
   where id = new.account_id and user_id = new.user_id;
  if v_type is distinct from 'investment' then
    raise exception 'Link this holding to an asset account of type investment';
  end if;
  new.name := btrim(new.name);
  return new;
end; $$;
create trigger investments_guard before insert or update on public.investments
  for each row execute function private.investments_guard();
create trigger investments_updated_at before update on public.investments
  for each row execute function public.set_updated_at();
create trigger investments_audit after insert or update or delete on public.investments
  for each row execute function private.audit_row();

alter table public.investments enable row level security;
create policy "Users read own investments" on public.investments for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users update own investments" on public.investments for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()))
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
revoke all on public.investments from anon, authenticated;
grant select, update on public.investments to authenticated;
grant all on public.investments to service_role;

-- 4. Manual valuations -------------------------------------------------------------
create table public.investment_valuations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  investment_id uuid not null,
  value_paise bigint not null check (value_paise >= 0),
  as_of date not null,
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (investment_id, user_id) references public.investments(id, user_id) on delete cascade
);
create index investment_valuations_holding_idx
  on public.investment_valuations(investment_id, as_of desc);

create or replace function private.investment_valuations_guard() returns trigger
language plpgsql set search_path = public as $$
declare v_status public.investment_status; v_opened date;
begin
  select status, opened_on into v_status, v_opened from public.investments
   where id = new.investment_id and user_id = new.user_id;
  if not found then raise exception 'This holding was not found'; end if;
  if v_status = 'archived' then
    raise exception 'Archived holdings cannot receive new valuations';
  end if;
  if new.as_of > (now() at time zone private.user_tz(new.user_id))::date then
    raise exception 'A valuation cannot be dated in the future';
  end if;
  if new.as_of < v_opened then
    raise exception 'A valuation cannot be dated before the holding was opened';
  end if;
  return new;
end; $$;
create trigger investment_valuations_guard before insert or update on public.investment_valuations
  for each row execute function private.investment_valuations_guard();
create trigger investment_valuations_updated_at before update on public.investment_valuations
  for each row execute function public.set_updated_at();
create trigger investment_valuations_audit after insert or update or delete on public.investment_valuations
  for each row execute function private.audit_row();

alter table public.investment_valuations enable row level security;
create policy "Users read own valuations" on public.investment_valuations for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users record own valuations" on public.investment_valuations for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users correct own valuations" on public.investment_valuations for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()))
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
revoke all on public.investment_valuations from anon, authenticated;
grant select, insert, update on public.investment_valuations to authenticated;
grant all on public.investment_valuations to service_role;

-- 5. Investment operations (metadata over ledger transfers) -------------------------
create table public.investment_operations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  investment_id uuid not null,
  kind public.investment_op_kind not null,
  transaction_id uuid not null,
  amount_paise bigint not null check (amount_paise > 0),
  units numeric(28,8) check (units is null or units > 0),
  is_full_redemption boolean not null default false,
  occurred_at timestamptz not null,
  note text check (char_length(note) <= 200),
  source public.txn_source not null default 'manual',
  status text not null default 'posted' check (status in ('posted','void')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  unique (transaction_id),
  check (kind = 'withdrawal' or not is_full_redemption),
  foreign key (investment_id, user_id) references public.investments(id, user_id) on delete restrict,
  foreign key (transaction_id, user_id) references public.transactions(id, user_id) on delete restrict
);
create index investment_operations_holding_idx
  on public.investment_operations(investment_id, occurred_at desc);

create trigger investment_operations_updated_at before update on public.investment_operations
  for each row execute function public.set_updated_at();
create trigger investment_operations_audit after insert or update or delete on public.investment_operations
  for each row execute function private.audit_row();

alter table public.investment_operations enable row level security;
create policy "Users read own investment operations" on public.investment_operations for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
revoke all on public.investment_operations from anon, authenticated;
grant select on public.investment_operations to authenticated;
grant all on public.investment_operations to service_role;

-- 6. Savings goals -----------------------------------------------------------------
create table public.savings_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  category public.goal_category not null default 'other',
  target_paise bigint not null check (target_paise > 0),
  target_date date,
  planned_monthly_paise bigint check (planned_monthly_paise is null or planned_monthly_paise >= 0),
  status public.goal_status not null default 'active',
  linked_account_id uuid,
  linked_investment_id uuid,
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  check (linked_account_id is null or linked_investment_id is null),
  foreign key (linked_account_id, user_id) references public.accounts(id, user_id) on delete restrict,
  foreign key (linked_investment_id, user_id) references public.investments(id, user_id) on delete restrict
);
create index savings_goals_user_idx on public.savings_goals(user_id, status);

create or replace function private.savings_goals_guard() returns trigger
language plpgsql set search_path = public as $$
declare v_type public.account_type;
begin
  if tg_op = 'UPDATE' and (new.user_id <> old.user_id) then
    raise exception 'A goal cannot change owner';
  end if;
  new.name := btrim(new.name);
  if new.linked_account_id is not null then
    select type into v_type from public.accounts
     where id = new.linked_account_id and user_id = new.user_id;
    if v_type = 'investment' then
      raise exception 'Link the holding itself, not its internal account';
    end if;
    if v_type in ('loan','credit_card') then
      raise exception 'Link a goal to a savings, cash, deposit or investment account';
    end if;
  end if;
  return new;
end; $$;
create trigger savings_goals_guard before insert or update on public.savings_goals
  for each row execute function private.savings_goals_guard();
create trigger savings_goals_updated_at before update on public.savings_goals
  for each row execute function public.set_updated_at();
create trigger savings_goals_audit after insert or update or delete on public.savings_goals
  for each row execute function private.audit_row();

alter table public.savings_goals enable row level security;
create policy "Users read own goals" on public.savings_goals for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users create own goals" on public.savings_goals for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users update own goals" on public.savings_goals for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()))
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
revoke all on public.savings_goals from anon, authenticated;
grant select, insert, update on public.savings_goals to authenticated;
grant all on public.savings_goals to service_role;

-- 7. Goal allocations (earmarks, never ledger entries) ------------------------------
create table public.goal_allocations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  goal_id uuid not null,
  amount_paise bigint not null check (amount_paise > 0),
  allocated_on date not null,
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (goal_id, user_id) references public.savings_goals(id, user_id) on delete cascade
);
create index goal_allocations_goal_idx on public.goal_allocations(goal_id, allocated_on desc);

-- Money that can still be earmarked: positive balances of non-liability accounts.
create or replace function private.available_funds(p_uid uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(greatest(ab.balance_paise, 0)), 0)::bigint
  from public.account_balances ab
  where ab.user_id = p_uid and not ab.is_liability;
$$;
revoke execute on function private.available_funds(uuid) from public, anon, authenticated;
grant execute on function private.available_funds(uuid) to service_role;

create or replace function public.earmarkable_paise() returns bigint
language sql stable security definer set search_path = public as $$
  select private.available_funds((select auth.uid()));
$$;
revoke execute on function public.earmarkable_paise() from public, anon;
grant execute on function public.earmarkable_paise() to authenticated;

create or replace function private.goal_allocations_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare g public.savings_goals%rowtype; v_base bigint; v_base_used bigint := 0;
  v_others bigint := 0;
begin
  select * into g from public.savings_goals where id = new.goal_id and user_id = new.user_id;
  if not found then raise exception 'This goal was not found'; end if;
  if g.status not in ('active','paused') then
    raise exception 'Only active or paused goals can receive allocations';
  end if;
  if new.allocated_on > (now() at time zone private.user_tz(new.user_id))::date then
    raise exception 'An allocation cannot be dated in the future';
  end if;
  select coalesce(sum(ga.amount_paise), 0) into v_others
    from public.goal_allocations ga
    join public.savings_goals og on og.id = ga.goal_id and og.user_id = ga.user_id
   where ga.user_id = new.user_id and og.status in ('active','paused');
  if v_others + new.amount_paise > private.available_funds(new.user_id) then
    raise exception 'This allocation exceeds the money available to earmark (% paise)', private.available_funds(new.user_id);
  end if;
  if g.linked_account_id is not null then
    select coalesce(greatest(ab.balance_paise, 0), 0) into v_base
      from public.account_balances ab where ab.account_id = g.linked_account_id;
    select coalesce(sum(ga.amount_paise), 0) into v_base_used
      from public.goal_allocations ga
      join public.savings_goals og on og.id = ga.goal_id and og.user_id = ga.user_id
     where ga.user_id = new.user_id and og.status in ('active','paused')
       and og.linked_account_id = g.linked_account_id;
    if v_base_used + new.amount_paise > v_base then
      raise exception 'Only % paise is available in the linked account', v_base;
    end if;
  elsif g.linked_investment_id is not null then
    select coalesce(greatest(ab.balance_paise, 0), 0) into v_base
      from public.investments i join public.account_balances ab on ab.account_id = i.account_id
     where i.id = g.linked_investment_id and i.user_id = new.user_id;
    select coalesce(sum(ga.amount_paise), 0) into v_base_used
      from public.goal_allocations ga
      join public.savings_goals og on og.id = ga.goal_id and og.user_id = ga.user_id
     where ga.user_id = new.user_id and og.status in ('active','paused')
       and og.linked_investment_id = g.linked_investment_id;
    if v_base_used + new.amount_paise > v_base then
      raise exception 'Only % paise is recorded in the linked holding', v_base;
    end if;
  end if;
  return new;
end; $$;
create trigger goal_allocations_guard before insert on public.goal_allocations
  for each row execute function private.goal_allocations_guard();
create trigger goal_allocations_audit after insert or update or delete on public.goal_allocations
  for each row execute function private.audit_row();

alter table public.goal_allocations enable row level security;
create policy "Users read own allocations" on public.goal_allocations for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users add own allocations" on public.goal_allocations for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_allowed()));
create policy "Users remove own allocations" on public.goal_allocations for delete to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));
revoke all on public.goal_allocations from anon, authenticated;
grant select, insert, delete on public.goal_allocations to authenticated;
grant all on public.goal_allocations to service_role;

-- 8. SIP schedules through the recurrence engine ------------------------------------
alter table public.recurrence_rules add column investment_id uuid;
alter table public.recurrence_rules add constraint recurrence_rules_investment_fkey
  foreign key (investment_id, user_id) references public.investments(id, user_id) on delete restrict;
alter table public.recurrence_rules add constraint recurrence_rules_one_link
  check (loan_id is null or investment_id is null);
create unique index recurrence_rules_active_investment_uidx on public.recurrence_rules(investment_id)
  where investment_id is not null and status <> 'ended';

create or replace function private.recurrence_rule_defaults() returns trigger
language plpgsql set search_path = public as $$
declare v_account uuid; v_status public.investment_status;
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
    if new.investment_id is not null then
      raise exception 'A schedule cannot belong to a loan and an investment';
    end if;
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
  if new.investment_id is not null then
    if new.type <> 'expense' then
      raise exception 'An investment schedule is an expense rule';
    end if;
    select i.account_id, i.status into v_account, v_status from public.investments i
     where i.id = new.investment_id and i.user_id = new.user_id;
    if v_account is null then raise exception 'This holding was not found'; end if;
    if v_status <> 'active' then raise exception 'This holding is closed or archived'; end if;
    if new.account_id = v_account then
      raise exception 'Choose a source account different from the investment account';
    end if;
  end if;
  return new;
end; $$;

-- 9. Privileges ---------------------------------------------------------------------
revoke execute on function private.investments_guard(), private.savings_goals_guard(),
  private.goal_allocations_guard(), private.investment_valuations_guard(),
  private.recurrence_rule_defaults()
  from public, anon, authenticated;
