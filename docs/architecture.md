# FinLedger architecture

Sanitized technical overview. It contains no personal financial data, no
account identifiers, no private email addresses and no credentials.

## 1. Application stack

- **Frontend / server runtime:** TanStack Start (React 19) with file-based
  routing and Vite. Protected pages live under `src/routes/_authenticated/`;
  pages with the application chrome live under `_authenticated/_shell/`.
  These routes are client-only (`ssr: false`) because the Supabase session is
  held in browser storage.
- **Backend platform:** Supabase — PostgreSQL (data, authorization, ledger),
  GoTrue (authentication), PostgREST (row-level API), and Kong (gateway).
- **Data access:** the browser talks to Supabase directly through
  `@supabase/supabase-js`. There is no custom application server holding
  privileged credentials; all authorization is enforced in PostgreSQL.

## 2. Multi-tenancy model

FinLedger uses **shared-database multi-tenancy**: every user's rows live in the
same PostgreSQL tables and are distinguished by `user_id`.

- The owner columns reference `public.profiles(id)`, which references
  `auth.users(id)` with cascade delete.
- Child tables use **composite foreign keys** `(id, user_id)` (or
  `(transaction_id, user_id)`, `(account_id, user_id)`) so a row can never
  reference another user's parent, even if a direct identifier were guessed.
- Every RLS policy is scoped `to authenticated` with
  `user_id = auth.uid() AND private.is_allowed()` (or the equivalent
  membership-based predicate introduced in F02-M). Anonymous roles have no
  table grants.
- Balances are never stored. They are derived from the append-only entry view
  `public.account_balances` (`security_invoker = true`), so each caller sees
  only balances for accounts they may read.

## 3. Authentication and sessions

- **Google OAuth** is the only sign-in path (via Supabase Auth / GoTrue). There
  are no passwords, no password reset flow and no email OTP flow in the app.
- A successful sign-in yields a Supabase session containing a signed JWT
  (access token) and a refresh token. The session lives in browser storage and
  is attached to every PostgREST and PostgREST-RPC request.
- The database derives identity exclusively from verified token claims:
  `auth.uid()` from the `sub` claim and the email from the `email` claim after
  signature and expiry validation by PostgREST. No request-supplied user id is
  trusted.
- Because the JWT is verified per request, membership changes take effect on
  the **next request**, not only at next sign-in. F02-M tests prove a
  suspended member with an already-issued, still-valid token is rejected.

## 4. Registration eligibility and membership

Eligibility and ongoing access are deliberately separated:

| Concept | Object | Meaning |
| --- | --- | --- |
| Registration policy | `app_config.registration_mode` | `single_owner`, `invite`, `public`, `closed` |
| Invitation | `invites` (email-bound, expiring, single-use) | grants eligibility under `invite` mode |
| Membership | `app_memberships` (`active` / `disabled`) | persists access across sessions |
| Admitting source | `app_memberships.admitted_via` | `single_owner`, `invite`, `public`, `migration` |

- `private.registration_mode()`, `private.can_register(uid)` and
  `private.access_granted()` are the only decision points. RLS and every RPC
  call the same predicates, so policy and API cannot drift apart.
- `public.is_allowed()` remains as a compatibility wrapper for older policies
  and now delegates to the membership predicate.
- Registration modes change **admission**, never existing memberships. Switching
  to `closed` disables new admission without revoking anyone (verified by the
  mode-change tests).
- There is no public "Sign up" control that bypasses the server-side mode. The
  frontend explains the refusal via `public.access_state()` (reasons:
  `disabled`, `invite_required`, `registration_closed`) and cannot infer or
  alter eligibility itself.

### Provisioning

Provisioning is atomic and idempotent (`private.provision_user`):

1. Take a per-user transaction advisory lock (serializes concurrent attempts).
2. If a membership row already exists, return its status unchanged.
3. Consult `private.can_register`; otherwise return `false`.
4. Consume the matching live invitation (if any) inside the same transaction.
5. Insert the profile, preferences and the default category set with
   `ON CONFLICT DO NOTHING`.
6. Insert the membership with its admitting source.

GoTrue inserts the `auth.users` row with `email_confirmed_at` still null and
sets it in a follow-up statement. Provisioning therefore also runs from an
`AFTER UPDATE OF email_confirmed_at` trigger (F02-M-A) in addition to the
insert trigger, so a real OAuth sign-up provisions exactly once, after the
email is confirmed. The update trigger is guarded: failures are logged as
warnings and never block authentication itself.

## 5. Authorization and ledger integrity

- Clients hold **no write grants** on `transactions` or `transaction_entries`.
  All mutations go through public `SECURITY INVOKER` wrappers
  (`post_transaction`, `update_transaction`, `void_transaction`,
  `complete_onboarding`) that call `SECURITY DEFINER` implementations in the
  non-exposed `private` schema.
- The implementations verify ownership, lock the affected accounts in a
  deterministic order, and write header + entries in one transaction.
- A guard trigger rejects writes from client roles; deferred constraint
  triggers enforce per-type invariants (balanced entries, transfer shape,
  refund caps, liability sign conventions) at commit.
- `post_transaction` requires a client-generated `p_request_id`, unique per
  user (`ledger_requests`), so retries and double clicks cannot duplicate a
  financial record.
- Money is integer paise (`bigint`) end to end; no floating point is used.
  Derivatives (loans, credit cards) are stored as negative balances and shown
  in the UI as positive amounts owed.
- The audit trigger records `INSERT`/`UPDATE`/`DELETE` snapshots in
  `audit_logs` with the user's identity.

## 6. Deployment modes

- **Hosted (current):** the repository is maintained through Lovable and a
  hosted Supabase project. Migrations under `supabase/migrations/` are applied
  by the owner; the application reads the project URL and publishable keys from
  configuration. Service-role keys are never shipped to the browser.
- **Configuration is portable (F02-S):** the browser client
  (`src/lib/supabase.ts`) takes `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_PUBLISHABLE_KEY` from the environment, validates them, and
  refuses to start on missing, malformed or privileged values. There is no
  hardcoded production fallback; the same build runs against any Supabase
  project. See `docs/self-hosting.md` and `.env.example`.
- **Self-hosted:** the same schema and RLS design runs on a self-managed
  PostgreSQL + GoTrue + PostgREST stack. No application code depends on hosted
  Supabase-specific extensions; the F02-M test harness replays every migration
  verbatim on a bare PostgreSQL instance.
- **Local verification:** an isolated local Supabase CLI stack replays all
  migrations and is used for API-level token testing. It is never linked to the
  operational project.

## 6a. Least privilege (F02-S migration)

- Client roles (`anon`, `authenticated`) hold no `TRUNCATE`, `TRIGGER` or
  `REFERENCES` on any table, no sequence rights, and no direct grants on
  `ledger_requests`, `app_config`, `app_memberships` or `invites`.
- `anon` has no table or view privileges at all; unauthenticated PostgREST
  reads now fail with a permission error instead of an RLS-filtered empty set.
- Ledger and entry tables are select-only for `authenticated`; every write goes
  through the public invoker wrappers.
- Internal helpers in `private` (and the public trigger helper) are not
  executable by `authenticated`; the deferred invariant helpers
  (`check_transaction`, `check_refund_cap`) stay executable because constraint
  triggers run at commit in the caller's context.
- `service_role` keeps its administrative grants; GoTrue keeps `EXECUTE` on the
  provisioning triggers without schema-wide `private` access.
- Default privileges for future objects are narrowed. PostgreSQL cannot remove
  the built-in `PUBLIC EXECUTE` default on functions via
  `ALTER DEFAULT PRIVILEGES`, and hosted Supabase's migration role is not a
  superuser, so new functions must explicitly revoke client execution.
  `f02s_privileges.py` fails if any function is PUBLIC-executable, and a
  creation-time event trigger enforces the rule where the owner is superuser.

## 7. Administrator access and privacy limits

- The operational database is a **shared PostgreSQL** database. A person with
  the project owner's dashboard access, a service-role key, or direct database
  credentials can read every row, bypassing RLS and RPC checks by design.
- FinLedger does **not** implement end-to-end encryption or zero-knowledge
  storage. Data is encrypted in transit (TLS) and at rest by the platform, but
  the server-side operator can decrypt and read it.
- Consequences to state plainly in any privacy claim:
  - RLS protects one **application user** from another application user.
  - RLS does not protect anyone from the **project owner/operator**.
  - Backup, PITR and platform logs may retain deleted data for the retention
    window configured by the provider.
- Account deletion and data-removal design is covered in
  `docs/privacy-and-deletion.md`.

## 8. Verification surfaces

| Suite | Scope |
| --- | --- |
| `supabase/tests/f02_local.py` | ledger security regression on bare PostgreSQL (67 checks) |
| `supabase/tests/f02m_owner_migration.py` | owner upgrade path preserves data (23 checks) |
| `supabase/tests/f02m_multiuser.py` | admission modes, isolation, suspension (74 checks) |
| `supabase/tests/f02m_rollback.py` | dependency-safe rollback + forward recovery (28 checks) |
| `supabase/tests/f02s_privileges.py` | effective privilege matrix and denials on bare PostgreSQL (51 checks) |
| `supabase/tests/f02m_api.py` | HTTP/API-level JWT verification on the local Supabase stack (71 checks) |
| `supabase/tests/f02s_fresh_install.py` | documented self-hosting sequence on a reset local stack (47 checks) |

The bare-PostgreSQL suites simulate roles and RLS; they cannot prove HTTP JWT
verification, so `f02m_api.py` exercises real tokens issued by the local GoTrue
service.
