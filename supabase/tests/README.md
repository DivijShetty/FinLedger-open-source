# Security regression tests

Two families of tests live here. None of them may run against the operational
Supabase project.

## Bare-PostgreSQL harness (`*.py`, 127.0.0.1:55432)

Replay every migration verbatim into a disposable database (PostgreSQL 17.12,
user `lovable`, trust auth) and assert ledger, authorization and privilege
behaviour. Each script creates and drops its own database.

- `f02_local.py` — ledger invariants, idempotency, concurrency, refund caps
  (67 checks).
- `f02m_owner_migration.py` — pre-F02-M owner data survives the membership
  migration unchanged (23 checks).
- `f02m_multiuser.py` — admission modes, invites, suspension, isolation
  (74 checks).
- `f02m_rollback.py` + `f02m_rollback.sql` — dependency-safe rollback and
  forward recovery including F02-S (28 checks).
- `f02s_privileges.py` — effective privilege matrix for PUBLIC/anon/
  authenticated/service_role, role-simulated denials and legitimate owner
  operations (51 checks).
- `f04_local.py` — recurring engine, timezone boundaries, authorization and
  ledger checks, including concurrent catch-up (135 checks).
- `f05_local.py` — budgets, loans, repayment allocation and authorization
  checks (118 checks).
- `f06_local.py` — investments, valuations, goals, earmarks and authorization
  checks (101 checks).
- `f08b_adversarial.py` — cross-user, disabled-member, unconfirmed-account and
  concurrent earmark/confirmation attacks as real database roles.
- `f08b_privileges.py` — catalog audit replaying every migration as a
  non-superuser owner, matching hosted Supabase.

Run one at a time, for example `python supabase/tests/f02s_privileges.py`.
Dependency: `psycopg2-binary` 2.9.13 (test-only, Python 3.14).

## Local Supabase stack (`*.py`, 127.0.0.1:54321)

These require a scratch project containing the migrations, started with
Supabase CLI 3.5.0 (`supabase start`). Supply `SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY` and `SUPABASE_JWT_SECRET` from `supabase status`
(none are printed by the scripts).

- `f02m_api.py` — HTTP-level tokens, provisioning, cross-user REST/RPC
  isolation, registration modes, privilege denials (71 checks). Restart from a
  clean stack if state-sensitive.
- `f02s_fresh_install.py` — the documented self-hosting sequence: fail-closed
  first run, owner admission, onboarding, ledger operations, invites,
  isolation (47 checks). Run immediately after `supabase db reset`.

## Rollback-only SQL (`*.sql`)

Run these with the Supabase SQL editor or runner. Each wraps everything in a
single DO block that ends with `RAISE EXCEPTION 'RESULTS: …'`, so the whole run
is rolled back: no users, records or allowlist entries persist. Read the
RESULTS line: any `ALLOWED` / `FAIL` is a regression.

- `unauthorized_access.sql`: synthetic signed-in identity not on the allowlist.
- `owner_ledger_isolation.sql`: two synthetic owners (rolled back): ledger
  invariants and cross-user isolation.
