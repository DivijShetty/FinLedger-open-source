# Privacy and account deletion review

Sanitized description of who can access FinLedger data, the foreign-key rules
that shape deletion, and the implemented self-service deletion workflow. It
contains no real financial data, no personal email addresses and no credentials.

## 1. Administrator access model

| Actor | Access | Enforced by |
| --- | --- | --- |
| Application user | Own rows only | RLS `user_id = auth.uid() AND private.is_allowed()` plus owner checks in RPCs |
| Another application user | None (empty result sets, rejected writes) | RLS + RPC ownership checks (verified over HTTP) |
| Anonymous visitor | No rows; RLS default-deny on every table | RLS with `to authenticated` policies only |
| Project owner / operator with dashboard or service-role access | **Everything** | Bypasses RLS and RPC checks by design |
| Platform provider | Encrypted storage, backups, logs | Provider controls |

The database is a shared PostgreSQL instance. Anyone holding the project's
service-role key, direct database credentials, or dashboard access can read and
modify every user's records, including balance history. RLS separates
application users from each other; it does not protect users from the operator.

## 2. What is and is not encrypted

- In transit: TLS between browser, gateway, auth service, API and database.
- At rest: platform-managed disk encryption.
- **Not** end-to-end encrypted. **No** zero-knowledge storage. The server-side
  operator can decrypt and read financial data. Any privacy statement must say
  so explicitly; claims of E2E encryption or zero-knowledge would be false.

## 3. Foreign-key dependencies blocking straightforward deletion

All user-owned tables ultimately reference `auth.users(id)`. Deleting the auth
row alone is not a clean "delete everything" because of restricting FKs:

| Table | Constraint | Behaviour |
| --- | --- | --- |
| `profiles` | `id → auth.users(id)` | cascade |
| `accounts`, `categories`, `transactions`, `audit_logs`, `ledger_requests` | `user_id → profiles(id)` | cascade |
| `user_preferences` | `user_id → profiles(id)` | cascade |
| `user_preferences` | `(default_account_id, user_id) → accounts(id, user_id)` | `ON DELETE SET NULL` |
| `transactions` | `(category_id, user_id) → categories(id, user_id)` | **restrict** |
| `transactions` | `(refund_of_id, user_id) → transactions(id, user_id)` | **restrict** (self-reference) |
| `transaction_entries` | `(transaction_id, user_id) → transactions(id, user_id)` | cascade |
| `transaction_entries` | `(account_id, user_id) → accounts(id, user_id)` | **restrict** |
| `app_memberships` | `user_id → auth.users(id)` | cascade |
| `invites` | `consumed_by → auth.users(id)` | `ON DELETE SET NULL` |

Consequences:

1. `DELETE FROM profiles` is blocked while entries still reference accounts
   (`ON DELETE RESTRICT` is checked immediately, even when the same statement
   would cascade the entries away).
2. Refunded transactions form a parent/child chain that must be deleted
   child-first.
3. Transactions block category deletion, so categories cannot go first.
4. Deleting `auth.users` cascades memberships and nulls invite history but does
   **not** bypass the ledger restrictions above.
5. `invites` rows retain the invited email address by design (no token needed
   because Google sign-in proves the address); a deletion workflow should purge
   unconsumed/consumed rows for that address if the operator wants the email
   erased.

This ordering was exercised in the multi-user suite (synthetic data): delete
transactions (entries cascade with them) → accounts → categories → profile →
`auth.users`.

## 4. Deletion workflow (implemented in F08-B, gate tightened in F08-C)

Migration `20261205140000_f08b_account_deletion.sql` exposes
`public.delete_my_account(p_email, p_phrase)` (SECURITY INVOKER wrapper over a
`private` SECURITY DEFINER implementation). It is reachable from Settings →
“Delete account”. Migration `20261205150000_f08c_session_bound_deletion.sql`
replaces only the reauthentication check (safeguard 3 below).

Safeguards:

1. `private.require_owner()` re-checks `auth.uid()`, a confirmed email and an
   active membership, so a disabled or unconfirmed identity cannot call it.
2. The typed email must equal the signed-in identity's email, and the typed
   phrase must be exactly `DELETE` (checked again server-side).
3. The session presenting the token must have authenticated within the last
   15 minutes. The gate reads the newest `amr` timestamp from the JWT
   (`auth.jwt()->'amr'`), which GoTrue preserves across token refreshes and
   which is specific to the session that signed in. A token without `amr`, or
   with an older authentication time, is refused and the UI asks the user to
   sign out and sign in again. This deliberately does not use the account-wide
   `auth.users.last_sign_in_at`, because another device signing in would
   otherwise satisfy it for a long-lived session.
4. The user is shown an export link before the confirmation dialog; the
   confirmation copy states the action is permanent.

Inside one transaction it deletes, for that user only, in dependency order:
goal allocations, goals, budgets, valuations, investment operations,
repayments, occurrences, rules, loans, investments, refund transactions then
remaining transactions, entries, ledger requests, categories, accounts,
preferences, audit logs, membership, profile, and finally the `auth.users` row.
Deleting the auth row cascades GoTrue sessions, refresh tokens, identities and
MFA factors, which revokes every session. The client clears the React Query
cache and local session afterwards.

`app_allowlist` and `invites` are administrator admission configuration, not
requester data, so they are left for the operator; an operator who wants the
email erased can remove those rows. A deleted user who is still on the
allowlist could sign in again and receive a new, empty account; deletion does
not by itself ban the address.

Operator-initiated deletion (for a user who cannot sign in) is still the same
function applied by a trusted operator, or the README's admin procedure; the
user-facing path is preferred because it requires the user's own recent
credentials.

## 5. Backup and retention caveats

- Encrypted database backups run automatically every day at 01:00 IST and are
  stored in a private Cloudflare R2 bucket. Daily backups expire after 8 days,
  weekly backups after 35 days, monthly backups after 100 days, and protected
  checkpoints after 91 days from creation.
- Deletion in the live database does not erase copies already held in
  encrypted backups; those copies remain until their retention period expires.
- Recovery is manual. Restore verification is currently pending, and
  continuous point-in-time recovery is not configured.
- Request logs, gateway logs and auth logs may also retain identifiers for
  their own retention windows.
- Because there is no E2E encryption, backups are readable by the operator too.
  Any deletion promise must state the retention window and who can still read
  the backups.

## 6. Explicit non-claims

FinLedger does **not** provide: end-to-end encryption, zero-knowledge storage,
protection from the project operator, cryptographic erasure, or guaranteed
backup deletion at the moment of account deletion.
