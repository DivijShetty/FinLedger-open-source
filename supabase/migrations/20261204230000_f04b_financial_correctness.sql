-- F04-B financial correctness.
-- 1. A rule created from an already-posted transaction owns that transaction as
--    its first occurrence (posted), so the scheduler can never record it twice.
-- 2. Future occurrences cannot be confirmed before they are due; recording early
--    requires an explicit actual timestamp and keeps the scheduled slot for
--    reconciliation. Current balances exclude entries dated in the future.
-- 3. Pausing stops generation and automatic posting; resuming never backfills
--    the paused interval and keeps the original calendar anchor.

-- Rule additions -----------------------------------------------------------------
alter table public.recurrence_rules
  add column if not exists generate_from date,
  add column if not exists request_id uuid;
create unique index if not exists recurrence_rules_user_request_uidx
  on public.recurrence_rules(user_id, request_id) where request_id is not null;

-- Current balances are "as of now": future-dated entries are excluded until their
-- date arrives. Expected (unposted) occurrences were never counted.
create or replace view public.account_balances with (security_invoker = true) as
select a.id as account_id, a.user_id, a.name, a.type, a.is_liquid, a.is_liability, a.archived_at,
       coalesce(sum(e.amount_paise) filter (where t.status = 'posted' and t.occurred_at <= now()), 0)::bigint as balance_paise
from public.accounts a
left join public.transaction_entries e on e.account_id = a.id and e.user_id = a.user_id
left join public.transactions t on t.id = e.transaction_id and t.user_id = e.user_id
group by a.id;

-- Generation: paused rules generate nothing; a resumed rule generates only from
-- its resume date, so the paused interval is never backfilled.
create or replace function private.recurrence_generate(p_uid uuid, p_rule public.recurrence_rules, p_through date)
returns int language plpgsql security definer set search_path = public as $$
declare v_date date; k int := 0; n int := 0; v_rows int;
begin
  if p_rule.status <> 'active' then return 0; end if;
  loop
    v_date := private.recurrence_local_date(p_rule.frequency, p_rule.interval_count, p_rule.start_date,
                                            coalesce(p_rule.anchor_day, extract(day from p_rule.start_date)::int), k);
    exit when v_date > least(p_through, coalesce(p_rule.end_date, '9999-12-31'::date));
    exit when k > 5000;
    if p_rule.generate_from is null or v_date >= p_rule.generate_from then
      insert into public.recurrence_occurrences(rule_id, user_id, local_date, due_at)
      values (p_rule.id, p_uid, v_date, private.zoned_instant(v_date, p_rule.local_time, p_rule.timezone))
      on conflict (rule_id, local_date) do nothing;
      get diagnostics v_rows = row_count;
      n := n + v_rows;
    end if;
    k := k + 1;
  end loop;
  return n;
end; $$;

create or replace function private.recurrence_sync_for(p_uid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare r public.recurrence_rules%rowtype; n int := 0;
begin
  for r in select * from public.recurrence_rules where user_id = p_uid and status = 'active' loop
    n := n + private.recurrence_generate(p_uid, r, (now() at time zone r.timezone)::date + 366);
  end loop;
  perform private.recurrence_catch_up(p_uid);
  return n;
end; $$;

-- Posting: refuse future occurrences unless an explicit actual timestamp is
-- supplied (early recording), and require that actual timestamp not be future.
create or replace function private.post_occurrence(
  p_uid uuid, p_request_id uuid, p_occ_id uuid, p_amount_paise bigint, p_occurred_at timestamptz,
  p_category_id uuid, p_merchant text, p_payment_method text, p_description text
) returns uuid language plpgsql security definer set search_path = public as $$
declare o public.recurrence_occurrences%rowtype; r public.recurrence_rules%rowtype;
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

-- Lifecycle: pause stops generation/posting; resume skips the paused interval and
-- regenerates from the resume date under the original anchor.
create or replace function private.set_recurrence_status(p_id uuid, p_status public.recurrence_status) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner(); r public.recurrence_rules%rowtype; v_today date;
begin
  select * into r from public.recurrence_rules where id = p_id and user_id = v_uid for update;
  if not found then raise exception 'This recurring rule was not found'; end if;
  if r.status = 'ended' then raise exception 'This rule has ended'; end if;
  if p_status = r.status then return; end if;
  if p_status = 'ended' then
    delete from public.recurrence_occurrences
     where rule_id = p_id and status = 'upcoming'
       and local_date > (now() at time zone r.timezone)::date;
    update public.recurrence_rules
       set status = 'ended', ended_at = now()
     where id = p_id;
  elsif p_status = 'paused' then
    update public.recurrence_rules
       set status = 'paused', paused_at = now()
     where id = p_id;
  else
    -- Resume: drop unposted items that fell inside the paused interval; items that
    -- were already overdue before pausing stay available for manual resolution.
    v_today := (now() at time zone r.timezone)::date;
    delete from public.recurrence_occurrences
     where rule_id = p_id and status = 'upcoming'
       and local_date >= (r.paused_at at time zone r.timezone)::date
       and local_date < v_today;
    update public.recurrence_rules
       set status = 'active', paused_at = null, generate_from = v_today
     where id = p_id
    returning * into r;
    perform private.recurrence_generate(v_uid, r, v_today + 366);
  end if;
end; $$;

-- Rule from an existing transaction: the transaction becomes the first (posted)
-- occurrence; future occurrences are generated normally. Idempotent by request id
-- and by transaction id. Fails cleanly; the caller's transaction is untouched.
create or replace function private.create_recurring_rule_from_transaction(
  p_request_id uuid, p_transaction_id uuid, p_frequency public.recurrence_frequency,
  p_interval_count int default 1, p_end_date date default null, p_auto_post boolean default false
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_uid uuid := private.require_owner();
  t public.transactions%rowtype; v_rule public.recurrence_rules%rowtype;
  v_tz text; v_date date; v_time time; v_amount bigint; v_account uuid;
begin
  select * into v_rule from public.recurrence_rules
   where user_id = v_uid and request_id = p_request_id;
  if found then return v_rule.id; end if;

  select * into t from public.transactions where id = p_transaction_id and user_id = v_uid;
  if not found then raise exception 'This transaction was not found'; end if;
  if t.status <> 'posted' then raise exception 'Only a posted transaction can repeat'; end if;
  if t.type not in ('expense', 'income') then raise exception 'Only income and expenses can repeat'; end if;
  if t.category_id is null then raise exception 'Choose a category before repeating this transaction'; end if;

  select r.* into v_rule
    from public.recurrence_occurrences o
    join public.recurrence_rules r on r.id = o.rule_id and r.user_id = o.user_id
   where o.user_id = v_uid and o.transaction_id = p_transaction_id;
  if found then return v_rule.id; end if;

  select coalesce((select timezone from public.user_preferences where user_id = v_uid), 'Asia/Kolkata')
    into v_tz;
  v_date := (t.occurred_at at time zone v_tz)::date;
  v_time := case when t.time_precision = 'exact'
                 then (t.occurred_at at time zone v_tz)::time else '09:00'::time end;
  select abs(coalesce(sum(amount_paise), 0)), (array_agg(account_id))[1]
    into v_amount, v_account
    from public.transaction_entries where transaction_id = t.id and user_id = v_uid;
  if v_amount is null or v_amount = 0 then raise exception 'This transaction has no amount to repeat'; end if;

  insert into public.recurrence_rules (user_id, type, frequency, interval_count, start_date, end_date,
      local_time, timezone, amount_paise, is_variable, account_id, category_id,
      merchant, description, payment_method, auto_post, request_id)
  values (v_uid, t.type, p_frequency, coalesce(p_interval_count, 1), v_date, p_end_date,
      v_time, v_tz, v_amount, false, v_account, t.category_id,
      t.merchant, t.description, t.payment_method, coalesce(p_auto_post, false), p_request_id)
  returning * into v_rule;

  insert into public.recurrence_occurrences (rule_id, user_id, local_date, due_at, status,
      amount_paise, transaction_id, posted_at)
  values (v_rule.id, v_uid, v_date, private.zoned_instant(v_date, v_time, v_tz), 'posted',
      v_amount, t.id, now())
  on conflict (rule_id, local_date) do update
    set status = 'posted', amount_paise = excluded.amount_paise,
        transaction_id = excluded.transaction_id, posted_at = now()
    where recurrence_occurrences.status <> 'posted';

  perform private.recurrence_generate(v_uid, v_rule, (now() at time zone v_tz)::date + 366);
  perform private.recurrence_catch_up(v_uid);
  return v_rule.id;
exception when unique_violation then
  select r.* into v_rule
    from public.recurrence_occurrences o
    join public.recurrence_rules r on r.id = o.rule_id and r.user_id = o.user_id
   where o.user_id = v_uid and o.transaction_id = p_transaction_id;
  if found then return v_rule.id; end if;
  select * into v_rule from public.recurrence_rules
   where user_id = v_uid and request_id = p_request_id;
  if found then return v_rule.id; end if;
  raise;
end; $$;

create function public.create_recurring_rule_from_transaction(
  p_request_id uuid, p_transaction_id uuid, p_frequency public.recurrence_frequency,
  p_interval_count int default 1, p_end_date date default null, p_auto_post boolean default false
) returns uuid language sql security invoker set search_path = public as $$
  select private.create_recurring_rule_from_transaction(p_request_id, p_transaction_id, p_frequency, p_interval_count, p_end_date, p_auto_post);
$$;

revoke execute on function
  private.create_recurring_rule_from_transaction(uuid, uuid, public.recurrence_frequency, int, date, boolean),
  private.post_occurrence(uuid, uuid, uuid, bigint, timestamptz, uuid, text, text, text)
  from public, anon, authenticated;
revoke execute on function
  public.create_recurring_rule_from_transaction(uuid, uuid, public.recurrence_frequency, int, date, boolean)
  from public, anon;

-- Replacing a routine fires the creation-hardening event trigger, which strips
-- client EXECUTE. Restore the one grant the invoker wrapper depends on.
grant execute on function private.set_recurrence_status(uuid, public.recurrence_status) to authenticated;

grant execute on function
  private.create_recurring_rule_from_transaction(uuid, uuid, public.recurrence_frequency, int, date, boolean),
  public.create_recurring_rule_from_transaction(uuid, uuid, public.recurrence_frequency, int, date, boolean)
  to authenticated;
