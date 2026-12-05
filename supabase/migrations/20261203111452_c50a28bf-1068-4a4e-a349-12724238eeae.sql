
-- Enums
create type public.account_type as enum ('bank_savings','bank_current','cash','wallet','credit_card','fixed_deposit','loan','investment','other');
create type public.category_kind as enum ('income','expense');
create type public.txn_type as enum ('expense','income','transfer','refund','adjustment','opening_balance','loan_repayment','investment_contribution','investment_withdrawal');
create type public.txn_status as enum ('posted','void');
create type public.txn_source as enum ('manual','onboarding','recurring');

-- updated_at helper
create or replace function public.set_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end; $$;

-- Allowlist + is_allowed
create table public.app_allowlist (
  email text primary key check (email = lower(email)),
  created_at timestamptz not null default now()
);
grant select on public.app_allowlist to authenticated;
grant all on public.app_allowlist to service_role;
alter table public.app_allowlist enable row level security;

create or replace function public.is_allowed() returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.app_allowlist)
      or exists (select 1 from public.app_allowlist where email = lower(coalesce(auth.jwt() ->> 'email','')));
$$;
revoke execute on function public.is_allowed() from public, anon;
grant execute on function public.is_allowed() to authenticated, service_role;

create policy "Allowed users see their own allowlist entry" on public.app_allowlist
  for select to authenticated
  using (email = lower(coalesce((select auth.jwt()) ->> 'email','')));

create or replace function public.claim_allowlist() returns text
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(coalesce(auth.jwt() ->> 'email',''));
begin
  if auth.uid() is null or v_email = '' then raise exception 'Not signed in'; end if;
  lock table public.app_allowlist in exclusive mode;
  if exists (select 1 from public.app_allowlist where email = v_email) then return v_email; end if;
  if exists (select 1 from public.app_allowlist) then raise exception 'This app is restricted to its owner'; end if;
  insert into public.app_allowlist(email) values (v_email);
  return v_email;
end; $$;
revoke execute on function public.claim_allowlist() from public, anon;
grant execute on function public.claim_allowlist() to authenticated;

-- Profiles
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text check (char_length(display_name) <= 80),
  avatar_url text check (char_length(avatar_url) <= 500),
  onboarding_completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select on public.profiles to authenticated;
grant update (display_name, avatar_url) on public.profiles to authenticated;
grant all on public.profiles to service_role;
alter table public.profiles enable row level security;
create policy "Users read own profile" on public.profiles for select to authenticated
  using (id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users update own profile" on public.profiles for update to authenticated
  using (id = (select auth.uid()) and (select public.is_allowed()))
  with check (id = (select auth.uid()));
create trigger profiles_updated_at before update on public.profiles for each row execute function public.set_updated_at();

-- Accounts
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  type public.account_type not null,
  is_liquid boolean generated always as (type in ('bank_savings','bank_current','cash','wallet')) stored,
  is_liability boolean generated always as (type in ('credit_card','loan')) stored,
  institution text check (char_length(institution) <= 80),
  last4 text check (last4 ~ '^[0-9]{4}$'),
  currency text not null default 'INR' check (currency = 'INR'),
  opening_date date not null,
  color text check (char_length(color) <= 20),
  icon text check (char_length(icon) <= 40),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index accounts_user_id_idx on public.accounts(user_id);
grant select, insert, update, delete on public.accounts to authenticated;
grant all on public.accounts to service_role;
alter table public.accounts enable row level security;
create policy "Users read own accounts" on public.accounts for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users create own accounts" on public.accounts for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users update own accounts" on public.accounts for update to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()))
  with check (user_id = (select auth.uid()));
create policy "Users delete own accounts" on public.accounts for delete to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));
create trigger accounts_updated_at before update on public.accounts for each row execute function public.set_updated_at();

-- Preferences
create table public.user_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  theme text not null default 'system' check (theme in ('light','dark','system')),
  currency text not null default 'INR' check (currency = 'INR'),
  timezone text not null default 'Asia/Kolkata',
  date_format text not null default 'DD/MM/YYYY' check (date_format in ('DD/MM/YYYY')),
  default_account_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (default_account_id, user_id) references public.accounts(id, user_id) on delete set null (default_account_id)
);
create index user_preferences_default_account_idx on public.user_preferences(default_account_id, user_id);
grant select on public.user_preferences to authenticated;
grant update (theme, default_account_id) on public.user_preferences to authenticated;
grant all on public.user_preferences to service_role;
alter table public.user_preferences enable row level security;
create policy "Users read own preferences" on public.user_preferences for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users update own preferences" on public.user_preferences for update to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()))
  with check (user_id = (select auth.uid()));
create trigger user_preferences_updated_at before update on public.user_preferences for each row execute function public.set_updated_at();

-- Categories
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  kind public.category_kind not null,
  is_living_expense boolean not null default false,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create unique index categories_user_kind_name_uidx on public.categories(user_id, kind, lower(name));
grant select, insert, update, delete on public.categories to authenticated;
grant all on public.categories to service_role;
alter table public.categories enable row level security;
create policy "Users read own categories" on public.categories for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users create own categories" on public.categories for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users update own categories" on public.categories for update to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()))
  with check (user_id = (select auth.uid()));
create policy "Users delete own categories" on public.categories for delete to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));
create trigger categories_updated_at before update on public.categories for each row execute function public.set_updated_at();

-- Transactions (header)
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type public.txn_type not null,
  status public.txn_status not null default 'posted',
  occurred_at timestamptz not null,
  category_id uuid,
  merchant text check (char_length(merchant) <= 120),
  payment_method text check (char_length(payment_method) <= 40),
  description text check (char_length(description) <= 500),
  tags text[] not null default '{}',
  refund_of_id uuid,
  source public.txn_source not null default 'manual',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (category_id, user_id) references public.categories(id, user_id) on delete restrict,
  foreign key (refund_of_id, user_id) references public.transactions(id, user_id) on delete restrict
);
create index transactions_user_occurred_idx on public.transactions(user_id, occurred_at desc);
create index transactions_category_idx on public.transactions(category_id, user_id);
create index transactions_refund_of_idx on public.transactions(refund_of_id, user_id);
grant select, insert, update on public.transactions to authenticated;
grant all on public.transactions to service_role;
alter table public.transactions enable row level security;
create policy "Users read own transactions" on public.transactions for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users create own transactions" on public.transactions for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users update own transactions" on public.transactions for update to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()))
  with check (user_id = (select auth.uid()));
create trigger transactions_updated_at before update on public.transactions for each row execute function public.set_updated_at();

-- Entries
create table public.transaction_entries (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null,
  user_id uuid not null,
  account_id uuid not null,
  amount_paise bigint not null check (amount_paise <> 0),
  created_at timestamptz not null default now(),
  foreign key (transaction_id, user_id) references public.transactions(id, user_id) on delete cascade,
  foreign key (account_id, user_id) references public.accounts(id, user_id) on delete restrict
);
create index transaction_entries_txn_idx on public.transaction_entries(transaction_id, user_id);
create index transaction_entries_account_idx on public.transaction_entries(account_id, user_id);
grant select, insert, delete on public.transaction_entries to authenticated;
grant all on public.transaction_entries to service_role;
alter table public.transaction_entries enable row level security;
create policy "Users read own entries" on public.transaction_entries for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users create own entries" on public.transaction_entries for insert to authenticated
  with check (user_id = (select auth.uid()) and (select public.is_allowed()));
create policy "Users delete own entries" on public.transaction_entries for delete to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));

-- Audit log
create table public.audit_logs (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  table_name text not null,
  row_id uuid not null,
  action text not null check (action in ('INSERT','UPDATE','DELETE')),
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_user_created_idx on public.audit_logs(user_id, created_at desc);
grant select on public.audit_logs to authenticated;
grant all on public.audit_logs to service_role;
alter table public.audit_logs enable row level security;
create policy "Users read own audit log" on public.audit_logs for select to authenticated
  using (user_id = (select auth.uid()) and (select public.is_allowed()));

-- Balance view (runs with the caller's RLS)
create view public.account_balances with (security_invoker = true) as
select a.id as account_id, a.user_id, a.name, a.type, a.is_liquid, a.is_liability, a.archived_at,
       coalesce(sum(e.amount_paise) filter (where t.status = 'posted'), 0)::bigint as balance_paise
from public.accounts a
left join public.transaction_entries e on e.account_id = a.id and e.user_id = a.user_id
left join public.transactions t on t.id = e.transaction_id and t.user_id = e.user_id
group by a.id;
grant select on public.account_balances to authenticated;
grant select on public.account_balances to service_role;

-- New-user bootstrap (profile, preferences, default category names only)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, email, display_name, avatar_url)
  values (new.id, lower(new.email),
          left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'), 80),
          left(new.raw_user_meta_data ->> 'avatar_url', 500));
  insert into public.user_preferences(user_id) values (new.id);
  insert into public.categories(user_id, name, kind, is_living_expense)
  select new.id, c.name, 'expense', c.living from (values
    ('Food & Groceries', true), ('Transport', true), ('Shopping', true), ('Entertainment', true),
    ('Subscriptions', true), ('Mobile & Internet', true), ('Healthcare', true), ('Education', true),
    ('Career', true), ('Family', true), ('Rent', true), ('Utilities', true),
    ('Loan Interest', false), ('Other', true)) as c(name, living);
  insert into public.categories(user_id, name, kind)
  select new.id, n, 'income' from unnest(array['Salary','Freelance','Business','Interest','Gifts','Other']) as n;
  return new;
end; $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();
