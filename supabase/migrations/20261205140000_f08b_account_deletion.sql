-- F08-B: self-service account deletion ---------------------------------------
-- The requester erases their own financial records in dependency order, drops
-- the membership that authorizes them, and removes the auth identity (which
-- cascades GoTrue sessions, refresh tokens, identities and MFA factors, so all
-- sessions are revoked). Nothing belonging to another user is touched.
--
-- Safeguards:
--   * private.require_owner() re-checks auth.uid() + confirmed email + active
--     membership, so a disabled or unconfirmed identity cannot call this.
--   * the typed email must match the signed-in identity;
--   * the session must have signed in within the last 15 minutes
--     (auth.users.last_sign_in_at), otherwise the client asks for reauth.
--   * app_allowlist / invites are administrator admission config, not requester
--     data, and are deliberately left to the operator.
--
-- The function is idempotent in effect: once auth.users is gone, require_owner()
-- fails, so a second call cannot delete anything else.

create or replace function private.delete_my_account(p_email text, p_phrase text)
returns void language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_email text; v_last timestamptz;
begin
  perform private.require_owner();
  if p_phrase is distinct from 'DELETE' then
    raise exception 'Type DELETE to confirm account deletion';
  end if;
  select email, last_sign_in_at into v_email, v_last from auth.users where id = v_uid;
  if v_email is null then raise exception 'This account was not found'; end if;
  if lower(btrim(coalesce(p_email, ''))) <> lower(v_email) then
    raise exception 'The email does not match this account';
  end if;
  if v_last is null or v_last < now() - interval '15 minutes' then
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

revoke execute on function private.delete_my_account(text, text) from public, anon;
grant execute on function private.delete_my_account(text, text) to authenticated;

create or replace function public.delete_my_account(p_email text, p_phrase text)
returns void language sql security invoker set search_path = public as $$
  select private.delete_my_account(p_email, p_phrase);
$$;
revoke execute on function public.delete_my_account(text, text) from public, anon;
grant execute on function public.delete_my_account(text, text) to authenticated;
