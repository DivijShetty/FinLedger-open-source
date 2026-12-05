-- F08-B: serialize savings earmarks against each other and against ledger writes --
-- private.goal_allocations_guard() checked "available to earmark" and the linked
-- account/holding caps without locking anything, so two concurrent inserts could
-- each pass the check against the same snapshot and jointly over-allocate
-- (demonstrated: 60000 + 60000 against 100000 available).
--
-- The advisory lock serializes earmark-vs-earmark for one user. The FOR SHARE on
-- the user's accounts conflicts with the FOR UPDATE that write_entries() takes
-- before touching entries, so a posting cannot change derived balances between
-- the capacity checks and the insert. Both locks are transaction-scoped through
-- the inserting transaction.

create or replace function private.goal_allocations_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare g public.savings_goals%rowtype; v_base bigint; v_base_used bigint := 0;
  v_others bigint := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('finledger:earmark:' || new.user_id::text, 0));
  perform 1 from public.accounts a where a.user_id = new.user_id for share;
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

revoke execute on function private.goal_allocations_guard() from public, anon, authenticated;
