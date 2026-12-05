do $$
declare
  r text := ''; a uuid := '00000000-0000-4000-8000-0000000000a1'; b uuid := '00000000-0000-4000-8000-0000000000b2';
  bank uuid; cash uuid; card uuid; food uuid; salary uuid; b_food uuid;
  t_exp uuid; t_inc uuid; t_dup uuid; t_x uuid; n int; nw0 bigint; nw1 bigint; v bigint;
begin
  set constraints all deferred;  -- checks are flushed after each call below, like a commit would
  insert into public.app_allowlist(email) values ('synthetic-a@example.invalid');
  insert into auth.users(id, instance_id, aud, role, email, email_confirmed_at, raw_user_meta_data)
  values (a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'synthetic-a@example.invalid', now(), '{}'),
         (b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'synthetic-b@example.invalid', now(), '{}');
  r := r || 'unlisted_user_profile=' || case when exists(select 1 from public.profiles where id = b) then 'FAIL' else 'none' end || '; ';
  r := r || 'listed_user_profile=' || case when exists(select 1 from public.profiles where id = a) then 'created' else 'FAIL' end || '; ';

  -- ===== Owner A =====
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.complete_onboarding('A', jsonb_build_array(
    jsonb_build_object('name','Bank','type','bank_savings','opening_date',(current_date - 10)::text,'opening_balance_paise',5000000),
    jsonb_build_object('name','Cash','type','cash','opening_date',(current_date - 10)::text,'opening_balance_paise',200000),
    jsonb_build_object('name','Card','type','credit_card','opening_date',(current_date - 10)::text,'opening_balance_paise',-1500000))); set constraints all immediate; set constraints all deferred;
  begin perform public.complete_onboarding('A', '[{"name":"X","type":"cash","opening_date":"2020-01-01"}]'); set constraints all immediate; set constraints all deferred; r := r || 'onboard_twice=FAIL; ';
  exception when others then r := r || 'onboard_twice=rejected; '; end;
  select account_id into bank from public.account_balances where name = 'Bank';
  select account_id into cash from public.account_balances where name = 'Cash';
  select account_id into card from public.account_balances where name = 'Card';
  select id into food from public.categories where name = 'Food & Groceries';
  select id into salary from public.categories where name = 'Salary' and kind = 'income';
  select sum(balance_paise) into nw0 from public.account_balances;
  r := r || 'net_worth_opening=' || case when nw0 = 3700000 then 'ok' else 'FAIL:' || nw0 end || '; ';
  select count(*) into n from public.transactions where type = 'income';
  r := r || 'opening_not_income=' || case when n = 0 then 'ok' else 'FAIL' end || '; ';

  -- transfer keeps net worth
  perform public.post_transaction(gen_random_uuid(), 'transfer', now(), jsonb_build_array(
    jsonb_build_object('account_id', bank, 'amount_paise', -1000000), jsonb_build_object('account_id', cash, 'amount_paise', 1000000))); set constraints all immediate; set constraints all deferred;
  select sum(balance_paise) into nw1 from public.account_balances;
  r := r || 'transfer_net_worth_unchanged=' || case when nw1 = nw0 then 'ok' else 'FAIL' end || '; ';
  select count(*) into n from public.transactions where type in ('income','expense');
  r := r || 'transfer_not_income_expense=' || case when n = 0 then 'ok' else 'FAIL' end || '; ';
  begin perform public.post_transaction(gen_random_uuid(), 'transfer', now(), jsonb_build_array(
    jsonb_build_object('account_id', bank, 'amount_paise', -100), jsonb_build_object('account_id', cash, 'amount_paise', 99))); set constraints all immediate; set constraints all deferred;
    r := r || 'unbalanced_transfer=FAIL; ';
  exception when others then r := r || 'unbalanced_transfer=rejected; '; end;
  begin perform public.post_transaction(gen_random_uuid(), 'expense', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -100)), salary); set constraints all immediate; set constraints all deferred;
    r := r || 'expense_with_income_category=FAIL; ';
  exception when others then r := r || 'expense_with_income_category=rejected; '; end;
  begin perform public.post_transaction(gen_random_uuid(), 'expense', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -10.5)), food); set constraints all immediate; set constraints all deferred;
    r := r || 'fractional_paise=FAIL; ';
  exception when others then r := r || 'fractional_paise=rejected; '; end;
  begin perform public.post_transaction(gen_random_uuid(), 'expense', now() - interval '30 days', jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -100)), food); set constraints all immediate; set constraints all deferred;
    r := r || 'before_opening_date=FAIL; ';
  exception when others then r := r || 'before_opening_date=rejected; '; end;

  -- income, edit atomically
  t_inc := public.post_transaction(gen_random_uuid(), 'income', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', 2000000)), salary); set constraints all immediate; set constraints all deferred;
  perform public.update_transaction(t_inc, now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', 1950000)), salary); set constraints all immediate; set constraints all deferred;
  select balance_paise into v from public.account_balances where account_id = bank;
  r := r || 'edit_salary_20000_to_19500=' || case when v = 5000000 - 1000000 + 1950000 then 'ok' else 'FAIL:' || v end || '; ';
  begin perform public.update_transaction(t_inc, now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -5)), salary); set constraints all immediate; set constraints all deferred;
    r := r || 'invalid_edit=FAIL; ';
  exception when others then r := r || 'invalid_edit=rejected; '; end;
  select balance_paise into v from public.account_balances where account_id = bank;
  r := r || 'failed_edit_left_ledger_intact=' || case when v = 5950000 then 'ok' else 'FAIL:' || v end || '; ';

  -- idempotency
  t_x := gen_random_uuid();
  t_exp := public.post_transaction(t_x, 'expense', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -1200000)), food); set constraints all immediate; set constraints all deferred;
  t_dup := public.post_transaction(t_x, 'expense', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -1200000)), food); set constraints all immediate; set constraints all deferred;
  select count(*) into n from public.transactions where client_request_id = t_x;
  r := r || 'duplicate_request=' || case when t_dup = t_exp and n = 1 then 'deduplicated' else 'FAIL' end || '; ';

  -- refunds
  perform public.post_transaction(gen_random_uuid(), 'refund', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', 100000)), food, null, null, null, '{}', t_exp); set constraints all immediate; set constraints all deferred;
  begin perform public.post_transaction(gen_random_uuid(), 'refund', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', 1100001)), food, null, null, null, '{}', t_exp); set constraints all immediate; set constraints all deferred;
    r := r || 'refund_over_original=FAIL; ';
  exception when others then r := r || 'refund_over_original=rejected; '; end;
  select count(*) into n from public.transactions where type = 'income';
  r := r || 'refund_not_income=' || case when n = 1 then 'ok' else 'FAIL' end || '; ';

  -- credit card spend increases liability
  perform public.post_transaction(gen_random_uuid(), 'expense', now(), jsonb_build_array(jsonb_build_object('account_id', card, 'amount_paise', -50000)), food); set constraints all immediate; set constraints all deferred;
  select balance_paise into v from public.account_balances where account_id = card;
  r := r || 'card_liability=' || case when v = -1550000 then 'ok' else 'FAIL:' || v end || '; ';

  -- void
  select balance_paise into v from public.account_balances where account_id = bank;
  perform public.void_transaction(t_inc); set constraints all immediate; set constraints all deferred;
  select balance_paise into nw1 from public.account_balances where account_id = bank;
  r := r || 'void_excluded=' || case when nw1 = v - 1950000 then 'ok' else 'FAIL' end || '; ';
  begin perform public.void_transaction(t_inc); set constraints all immediate; set constraints all deferred; r := r || 'void_twice=FAIL; ';
  exception when others then r := r || 'void_twice=rejected; '; end;
  select count(*) into n from public.audit_logs;
  r := r || 'audit_rows=' || n || '; ';

  -- ===== B (unlisted) =====
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated')::text, true);
  r := r || 'unlisted_ensure_profile=' || public.ensure_profile()::text || '; ';
  begin perform public.post_transaction(gen_random_uuid(), 'expense', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -1)), food); set constraints all immediate; set constraints all deferred;
    r := r || 'unlisted_post=FAIL; ';
  exception when others then r := r || 'unlisted_post=rejected; '; end;

  -- ===== B allowlisted: cross-user =====
  reset role;
  insert into public.app_allowlist(email) values ('synthetic-b@example.invalid');
  set local role authenticated;
  r := r || 'second_owner_provisioned=' || public.ensure_profile()::text || '; ';
  select count(*) into n from public.account_balances; r := r || 'b_sees_a_balances=' || n || '; ';
  select count(*) into n from public.transactions; r := r || 'b_sees_a_txns=' || n || '; ';
  select count(*) into n from public.audit_logs where user_id = a; r := r || 'b_sees_a_audit=' || n || '; ';
  select count(*) into n from public.profiles where id = a; r := r || 'b_sees_a_profile=' || n || '; ';
  select id into b_food from public.categories where name = 'Food & Groceries';
  begin perform public.post_transaction(gen_random_uuid(), 'expense', now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -1)), b_food); set constraints all immediate; set constraints all deferred;
    r := r || 'cross_account_post=FAIL; ';
  exception when others then r := r || 'cross_account_post=rejected(' || sqlerrm || '); '; end;
  begin perform public.void_transaction(t_exp); set constraints all immediate; set constraints all deferred; r := r || 'cross_void=FAIL; ';
  exception when others then r := r || 'cross_void=rejected; '; end;
  begin perform public.update_transaction(t_exp, now(), jsonb_build_array(jsonb_build_object('account_id', bank, 'amount_paise', -1)), food); set constraints all immediate; set constraints all deferred;
    r := r || 'cross_update=FAIL; ';
  exception when others then r := r || 'cross_update=rejected; '; end;
  update public.accounts set name = 'hacked' where id = bank; get diagnostics n = row_count;
  r := r || 'cross_account_rename_rows=' || n || '; ';
  update public.profiles set display_name = 'hacked' where id = a; get diagnostics n = row_count;
  r := r || 'cross_profile_update_rows=' || n || '; ';

  raise exception 'RESULTS: %', r;
end $$;
