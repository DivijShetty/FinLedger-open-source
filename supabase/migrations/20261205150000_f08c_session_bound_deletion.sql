-- F08-C: bind the deletion reauthentication window to the calling session ----
-- F08-B required auth.users.last_sign_in_at within 15 minutes. That column is
-- account-wide and is refreshed by *any* sign-in, so a long-lived session on
-- one device could delete the account after the user signed in elsewhere.
--
-- The JWT `amr` claim records the authentication method and time of the session
-- that presented the token, and GoTrue preserves it across token refreshes.
-- Reading its newest timestamp binds the gate to the current session: a token
-- without `amr`, or whose session authenticated more than 15 minutes ago, must
-- sign in again. Everything else about the deletion is unchanged.

create or replace function private.delete_my_account(p_email text, p_phrase text)
returns void language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_email text; v_amr_ts bigint;
begin
  perform private.require_owner();
  if p_phrase is distinct from 'DELETE' then
    raise exception 'Type DELETE to confirm account deletion';
  end if;
  select email into v_email from auth.users where id = v_uid;
  if v_email is null then raise exception 'This account was not found'; end if;
  if lower(btrim(coalesce(p_email, ''))) <> lower(v_email) then
    raise exception 'The email does not match this account';
  end if;
  -- Fail closed: deleting the account requires an authentication event in the
  -- session presenting this token, not merely a recent sign-in elsewhere.
  select max((e ->> 'timestamp')::bigint) into v_amr_ts
    from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) e
   where e ->> 'timestamp' is not null;
  if v_amr_ts is null or to_timestamp(v_amr_ts) < now() - interval '15 minutes' then
    raise exception 'Please sign in again before deleting your account';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('finledger:delete:' || v_uid::text, 0));

  delete from public.goal_allocations where user_id = v_uid;
  delete from public.savings_goals where user_id = v_uid;
  delete from public.budgets where user_id = v_uid;
  delete from public.investment_valuations where user_id = v_uid;
  delete from public.investment_operations where user_id = v_uid;
  delete from public.loan_repayments where user_id = v_uid;
  delete from public.recurrence_occurrences where user_id = v_uid;
  delete from public.recurrence_rules where user_id = v_uid;
  delete from public.loans where user_id = v_uid;
  delete from public.investments where user_id = v_uid;
  -- refund_of_id is ON DELETE RESTRICT: clear refunds before their originals.
  delete from public.transactions where user_id = v_uid and refund_of_id is not null;
  delete from public.transaction_entries where user_id = v_uid;
  delete from public.transactions where user_id = v_uid;
  delete from public.ledger_requests where user_id = v_uid;
  delete from public.categories where user_id = v_uid;
  delete from public.accounts where user_id = v_uid;
  delete from public.user_preferences where user_id = v_uid;
  delete from public.audit_logs where user_id = v_uid;
  delete from public.app_memberships where user_id = v_uid;
  delete from public.profiles where id = v_uid;
  delete from auth.users where id = v_uid;
end; $$;

-- CREATE OR REPLACE preserves the existing ACL; restate it so this migration is
-- self-contained on hosted Supabase too.
revoke execute on function private.delete_my_account(text, text) from public, anon;
grant execute on function private.delete_my_account(text, text) to authenticated;
