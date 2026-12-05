-- 1. Idempotency registry
create table public.ledger_requests (
  user_id uuid not null references public.profiles(id) on delete cascade,
  request_id uuid not null,
  kind text not null check (kind in ('post','update','void','create_account')),
  target_id uuid,
  fingerprint text not null,
  result_id uuid,
  created_at timestamptz not null default now(),
  primary key (user_id, request_id)
);
grant select on public.ledger_requests to authenticated;
grant all on public.ledger_requests to service_role;
alter table public.ledger_requests enable row level security;
create policy "Users read own ledger requests" on public.ledger_requests for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_allowed()));

-- Returns the stored result for an identical retry, null for a new request; rejects mismatches.
create or replace function private.claim_request(p_uid uuid, p_request_id uuid, p_kind text, p_target uuid, p_payload jsonb)
returns table(seen boolean, result_id uuid)
language plpgsql security definer set search_path = public as $$
declare r public.ledger_requests%rowtype; fp text := md5(p_payload::text);
begin
  if p_request_id is null then raise exception 'A request id is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_uid::text || p_request_id::text, 0));
  select * into r from public.ledger_requests where user_id = p_uid and request_id = p_request_id;
  if not found then return query select false, null::uuid; return; end if;
  if r.kind <> p_kind or r.target_id is distinct from p_target or r.fingerprint <> fp then
    raise exception 'This request ID was already used for a different operation';
  end if;
  return query select true, r.result_id;
end; $$;

create or replace function private.finish_request(p_uid uuid, p_request_id uuid, p_kind text, p_target uuid, p_payload jsonb, p_result uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.ledger_requests(user_id, request_id, kind, target_id, fingerprint, result_id)
  values (p_uid, p_request_id, p_kind, p_target, md5(p_payload::text), p_result);
$$;
revoke execute on function private.claim_request(uuid, uuid, text, uuid, jsonb), private.finish_request(uuid, uuid, text, uuid, jsonb, uuid) from public, anon, authenticated;

-- 2. Invariants incl. refund date rules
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
  local_date := (t.occurred_at at time zone 'Asia/Kolkata')::date;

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
          and (r.occurred_at at time zone 'Asia/Kolkata')::date < local_date) then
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
            and (o.occurred_at at time zone 'Asia/Kolkata')::date > local_date) then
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

-- 3. Entries: deterministic account lock order; archived accounts only for corrections
drop function if exists private.write_entries(uuid, uuid, jsonb);
create function private.write_entries(p_uid uuid, p_txn uuid, p_entries jsonb, p_allow_archived uuid[] default '{}')
returns void language plpgsql security definer set search_path = public as $$
declare e jsonb; ids uuid[]; a record; n_locked int := 0;
begin
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) = 0 or jsonb_array_length(p_entries) > 4 then
    raise exception 'Between one and four entries are required'; end if;
  for e in select value from jsonb_array_elements(p_entries) loop
    if jsonb_typeof(e -> 'amount_paise') is distinct from 'number' or (e ->> 'amount_paise') !~ '^-?[0-9]{1,15}$' then
      raise exception 'Amounts must be whole paise'; end if;
  end loop;
  select array_agg(distinct (value ->> 'account_id')::uuid) into ids from jsonb_array_elements(p_entries);
  for a in select id, archived_at from public.accounts where id = any(ids) and user_id = p_uid order by id for update loop
    if a.archived_at is not null and not (a.id = any(coalesce(p_allow_archived, '{}'))) then
      raise exception 'This account is archived. Restore it to add new transactions'; end if;
    n_locked := n_locked + 1;
  end loop;
  if n_locked <> coalesce(array_length(ids, 1), 0) then raise exception 'Unknown account'; end if;
  for e in select value from jsonb_array_elements(p_entries) loop
    insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise)
    values (p_txn, p_uid, (e ->> 'account_id')::uuid, (e ->> 'amount_paise')::bigint);
  end loop;
end; $$;
revoke execute on function private.write_entries(uuid, uuid, jsonb, uuid[]) from public, anon, authenticated;

create or replace function private.refunded_total(p_expense uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(e.amount_paise), 0)::bigint from public.transaction_entries e join public.transactions r on r.id = e.transaction_id
  where r.refund_of_id = p_expense and r.type = 'refund' and r.status = 'posted';
$$;
revoke execute on function private.refunded_total(uuid) from public, anon, authenticated;

-- 4. Post (lock order: original expense -> new txn -> accounts by id)
create or replace function private.post_transaction(
  p_request_id uuid, p_type public.txn_type, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text, p_tags text[], p_refund_of_id uuid
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); v_id uuid; c record;
  v_payload jsonb := jsonb_build_object('type', p_type, 'at', p_occurred_at, 'entries', p_entries, 'cat', p_category_id,
    'merchant', p_merchant, 'pm', p_payment_method, 'desc', p_description, 'tags', coalesce(p_tags, '{}'), 'refund_of', p_refund_of_id);
begin
  if p_type in ('opening_balance', 'adjustment') then raise exception 'This transaction type cannot be posted here'; end if;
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
  insert into public.transactions(user_id, type, occurred_at, category_id, merchant, payment_method, description, tags, refund_of_id, source, client_request_id)
  values (v_uid, p_type, p_occurred_at, p_category_id, nullif(btrim(p_merchant), ''), nullif(btrim(p_payment_method), ''),
          nullif(btrim(p_description), ''), coalesce(p_tags, '{}'), p_refund_of_id, 'manual', p_request_id)
  returning id into v_id;
  perform private.write_entries(v_uid, v_id, p_entries);
  perform private.finish_request(v_uid, p_request_id, 'post', null, v_payload, v_id);
  return v_id;
end; $$;

-- 5. Update (lock order: original expense (for refunds) -> txn -> accounts by id)
drop function if exists public.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]);
drop function if exists private.update_transaction(uuid, timestamptz, jsonb, uuid, text, text, text, text[]);
create function private.update_transaction(
  p_request_id uuid, p_id uuid, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text, p_tags text[]
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); t public.transactions%rowtype; c record; v_orig uuid; v_old uuid[]; v_new_amt bigint;
  v_payload jsonb := jsonb_build_object('at', p_occurred_at, 'entries', p_entries, 'cat', p_category_id,
    'merchant', p_merchant, 'pm', p_payment_method, 'desc', p_description, 'tags', coalesce(p_tags, '{}'));
begin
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
         payment_method = nullif(btrim(p_payment_method), ''), description = nullif(btrim(p_description), ''), tags = coalesce(p_tags, '{}')
   where id = p_id;
  delete from public.transaction_entries where transaction_id = p_id;
  perform private.write_entries(v_uid, p_id, p_entries, v_old);
  perform private.finish_request(v_uid, p_request_id, 'update', p_id, v_payload, p_id);
  return p_id;
end; $$;

-- 6. Void
drop function if exists public.void_transaction(uuid);
drop function if exists private.void_transaction(uuid);
create function private.void_transaction(p_request_id uuid, p_id uuid) returns uuid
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
  if t.type = 'expense' and exists (select 1 from public.transactions where refund_of_id = p_id and status = 'posted') then
    raise exception 'Void the refunds linked to this expense first'; end if;
  update public.transactions set status = 'void' where id = p_id;
  perform private.finish_request(v_uid, p_request_id, 'void', p_id, '{}'::jsonb, p_id);
  return p_id;
end; $$;

-- 7. Create account with opening balance
create function private.create_account(
  p_request_id uuid, p_name text, p_type public.account_type, p_opening_date date, p_opening_balance_paise bigint,
  p_institution text, p_last4 text, p_color text, p_icon text
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); c record; v_acc uuid; v_txn uuid;
  v_payload jsonb := jsonb_build_object('name', p_name, 'type', p_type, 'open', p_opening_date, 'amt', p_opening_balance_paise,
    'inst', p_institution, 'last4', p_last4, 'color', p_color, 'icon', p_icon);
begin
  select * into c from private.claim_request(v_uid, p_request_id, 'create_account', null, v_payload);
  if c.seen then return c.result_id; end if;
  if p_opening_date is null or p_opening_date > (now() at time zone 'Asia/Kolkata')::date then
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
    insert into public.transactions(user_id, type, occurred_at, source, description)
    values (v_uid, 'opening_balance', (p_opening_date::timestamp at time zone 'Asia/Kolkata'), 'manual', 'Opening balance')
    returning id into v_txn;
    insert into public.transaction_entries(transaction_id, user_id, account_id, amount_paise) values (v_txn, v_uid, v_acc, p_opening_balance_paise);
  end if;
  perform private.finish_request(v_uid, p_request_id, 'create_account', null, v_payload, v_acc);
  return v_acc;
end; $$;

revoke execute on function private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid),
  private.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[]),
  private.void_transaction(uuid, uuid),
  private.create_account(uuid, text, public.account_type, date, bigint, text, text, text, text) from public, anon;
grant execute on function private.post_transaction(uuid, public.txn_type, timestamptz, jsonb, uuid, text, text, text, text[], uuid),
  private.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[]),
  private.void_transaction(uuid, uuid),
  private.create_account(uuid, text, public.account_type, date, bigint, text, text, text, text) to authenticated;

create function public.update_transaction(
  p_request_id uuid, p_id uuid, p_occurred_at timestamptz, p_entries jsonb,
  p_category_id uuid default null, p_merchant text default null, p_payment_method text default null,
  p_description text default null, p_tags text[] default '{}'
) returns uuid language sql security invoker set search_path = public as $$
  select private.update_transaction(p_request_id, p_id, p_occurred_at, p_entries, p_category_id, p_merchant, p_payment_method, p_description, p_tags);
$$;
create function public.void_transaction(p_request_id uuid, p_id uuid) returns uuid
language sql security invoker set search_path = public as $$ select private.void_transaction(p_request_id, p_id); $$;
create function public.create_account(
  p_request_id uuid, p_name text, p_type public.account_type, p_opening_date date, p_opening_balance_paise bigint default 0,
  p_institution text default null, p_last4 text default null, p_color text default null, p_icon text default null
) returns uuid language sql security invoker set search_path = public as $$
  select private.create_account(p_request_id, p_name, p_type, p_opening_date, p_opening_balance_paise, p_institution, p_last4, p_color, p_icon);
$$;
revoke execute on function public.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[]),
  public.void_transaction(uuid, uuid),
  public.create_account(uuid, text, public.account_type, date, bigint, text, text, text, text) from public, anon;
grant execute on function public.update_transaction(uuid, uuid, timestamptz, jsonb, uuid, text, text, text, text[]),
  public.void_transaction(uuid, uuid),
  public.create_account(uuid, text, public.account_type, date, bigint, text, text, text, text) to authenticated;

-- 8. Narrow direct account/category mutations
revoke insert, update on public.accounts from authenticated;
grant update (name, institution, last4, color, icon, archived_at) on public.accounts to authenticated;
drop policy if exists "Users create own accounts" on public.accounts;
revoke update on public.categories from authenticated;
grant update (name, is_living_expense, archived_at) on public.categories to authenticated;

-- 9. Speed up history queries
create index if not exists transactions_user_occurred_idx on public.transactions(user_id, occurred_at desc, id desc);
create index if not exists transactions_refund_of_idx on public.transactions(refund_of_id) where refund_of_id is not null;
create index if not exists transaction_entries_account_idx on public.transaction_entries(account_id);
create index if not exists transaction_entries_txn_idx on public.transaction_entries(transaction_id);