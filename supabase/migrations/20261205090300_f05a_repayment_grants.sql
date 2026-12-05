-- F05-A: the public loan RPCs are SECURITY INVOKER wrappers, so the caller
-- needs EXECUTE on the private implementations they call directly.
grant execute on function
  private.record_loan_repayment(uuid, uuid, uuid, bigint, timestamptz, text),
  private.allocate_loan_repayment(uuid, uuid, bigint, bigint, bigint, uuid, text)
  to authenticated;
