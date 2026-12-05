# Release checklist (F09 + F10)

Status: **prepared, nothing executed.** Items marked **[owner]** need project
dashboard, credentials or an explicit approval. Details for the backup runbook
live in `docs/production-deployment.md` §4; commands for self-hosting live in
`docs/self-hosting.md`.

## Pending production migrations (16)

Applied on production today: the five original migrations
(`20261203111452` … `20261204034857`). Pending, in order:

```
20261204143000_f02m_membership_authorization
20261204160000_f02ma_auth_provisioning_fix
20261204180000_f02s_least_privilege_hardening
20261204215000_f04_recurring_transactions
20261204230000_f04b_financial_correctness
20261204234500_f05_budgets_loans
20261205090000_f05a_pending_txn_type
20261205090100_f05a_pending_loan_payments
20261205090200_f05a_loan_txn_guard
20261205090300_f05a_repayment_grants
20261205120000_f06_investments_goals
20261205120100_f06_investment_rpcs
20261205130000_f08b_earmark_serialization
20261205131000_f08b_catch_up_cap
20261205140000_f08b_account_deletion
20261205150000_f08c_session_bound_deletion
```

All 16 replay cleanly on a disposable Postgres 17 (67/67 integration checks,
F08-C). None deletes or rewrites ledger rows; F02-M only inserts an active
membership for each existing profile.

## 1. Backup status (already verified)

Daily run `47351223590` and checkpoint run `47351697954` completed with object
and SHA-256 verification. No empty-bucket prerequisite remains.

Still outstanding:

1. **Recovery verification** — restore the checkpoint dump into a disposable
   project with the existing manual recovery procedure and compare the
   fingerprint. This is the only execution step left before migrations.
2. **Freshness** — re-run the `daily/` backup workflow immediately before the
   approved migration batch (or confirm the latest daily run is under 24 hours
   old at apply time).

## 2. Preflight (read-only, verified by agent on 2026-12-05)

- Migration history: exactly the five versions above; each matches the repo
  file of the same version, so `db push` applies the 16 pending files as a
  normal forward migration (no baseline edit, no history rewrite).
- Row counts: profiles 1, accounts 1, categories 20, transactions 3,
  transaction_entries 3, app_allowlist 1. Any change means the live app wrote
  data after this snapshot — re-record before proceeding.
- No `app_config`, `app_memberships`, budgets/loans/investments/goals tables or
  `delete_my_account` function exist yet; base schema objects used by
  later migrations (`onboarding_completed_at`, `refund_of_id`,
  `account_balances`) are present.
- Git: `main` is strictly ahead of `origin/main`; `origin/main` is an ancestor,
  so the push is a fast-forward. No history rewrite involved.

## 3. Approval gate [owner]

Explicit approval is required for: applying migrations, pushing commits,
publishing the frontend, and creating the public repository. Public
registration stays disabled regardless of these approvals.

## 4. Apply migrations [owner]

```bash
supabase link --project-ref <operational-ref>
supabase db push --dry-run   # expect exactly the 16 pending files
supabase db push
```

Expected: `CREATE EVENT TRIGGER` in `20261204180000` is skipped on hosted
(non-superuser `postgres`) with a warning — not a failure. Stop on any other
error; do not re-run partially applied files by hand.

## 5. Verify database (read-only, agent re-runs)

- `supabase_migrations.schema_migrations` has 21 rows ending with
  `20261205150000`.
- Row counts unchanged (step 2): 1/1/20/3/3; `app_allowlist` 1.
- `app_memberships` has 1 row, status `active`, `admitted_via = 'migration'`.
- `app_config.registration_mode = 'single_owner'`.
- New tables present (budgets, loans, investments, savings_goals,
  recurrence_rules); `public.delete_my_account`, `public.post_loan_payment`,
  investment RPCs present in `pg_proc`.
- Balance view still sums to the same values the owner sees in the dashboard.

## 6. Deploy frontend [owner]

Commit `6905014` is verified locally. Push it to the Lovable-connected branch,
then publish from Lovable to `YOUR-PROJECT-DOMAIN` (existing host, OAuth redirect
URLs already registered). Migrations must land first; the old frontend keeps
working against the migrated schema.

## 7. Verify production (targeted)

- Google sign-in on `https://YOUR-PROJECT-DOMAIN`; `/dashboard`, `/transactions`,
  `/settings` load; balances equal step 5; the 3 existing transactions render.
- Planning and recurring screens render empty states without errors (no new
  feature writes).
- Export downloads; import screen opens. No production test transactions.
- Registration stays closed: an unlisted Google account sees `/restricted`.

## 8. Public repository [owner, prepared]

Snapshot prepared at `D:\finledger-public` per `docs/public-release.md`
(MIT LICENSE, SECURITY.md, scrubbed config/client, no `.env`, no operational
runbooks or roadmap). Publish only after approval:

```bash
cd D:/finledger-public
git init -b main && git add -A && git commit -m "FinLedger 1.0.0"
gh repo create <name> --public --source . --push   # after approval
```

Then enable private vulnerability reporting and confirm the secret scan
commands in `docs/public-release.md` return no matches.

## 9. Rollback

DB: restore the pre-migration `daily/` dump from R2 using the manual recovery
procedure (fingerprint comparison). Frontend: redeploy the previous Lovable
version. Restore the database before reverting the frontend.
