-- F05-A step 1: a dedicated ledger type for loan payments whose split is unknown.
-- The value is added in its own migration because PostgreSQL cannot use a new
-- enum value in the transaction that added it.
alter type public.txn_type add value if not exists 'loan_payment_pending';
