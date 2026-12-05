<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## FinLedger architecture rules
- Money is integer paise (`bigint` in Postgres, integer `number` in TS); never floats. Why: exact arithmetic for financial accuracy.
- One ledger: `transactions` + `transaction_entries`; balances are always derived (view `account_balances`), never stored. Why: no conflicting balance systems (spec §14).
- Clients have no write grants on `transactions`/`transaction_entries`; writes go only through public invoker RPC wrappers (`post_transaction`, `update_transaction`, `void_transaction`, `complete_onboarding`) that call SECURITY DEFINER implementations in `private`, which check owner + lock accounts. A guard trigger rejects client roles; deferred constraint triggers enforce per-type invariants and the refund cap. Why: server-side validation of every financial mutation.
- `post_transaction` requires a client-generated `p_request_id` (unique per user) for idempotency. Why: retries/double clicks must not duplicate records.
- Authorization is fail-closed and membership-gated: `app_allowlist`, `invites` or the registration mode may admit a user once, but `app_memberships` (`active`/`disabled`) is the ongoing authority. `private.is_allowed()` requires a confirmed email and an active membership; profiles are provisioned only for admitted users. Production remains in `single_owner` mode until public-launch security acceptance. Why: no self-claimed ownership.
- Security regression SQL lives in `supabase/tests/` and always rolls back.
- Loan repayments and investment contributions/withdrawals are ledger transfers; no separate `loan_repayments`/`investment_transactions` tables. Why: avoid double counting.
- Liabilities (credit cards, loans) are stored as negative balances; UI shows "amount owed" as positive.
- Every RLS policy is `to authenticated` with `user_id = auth.uid() AND private.is_allowed()`, and every write policy enforces `WITH CHECK` against ownership reassignment. Child tables use composite FKs `(id, user_id)` so a row cannot reference another user's parent. Why: membership-gated multi-user isolation must be enforced in the DB, not by frontend filtering.
- SECURITY DEFINER helpers live in the non-exposed `private` schema. Why: keep them out of the Data API.
- Protected pages live under `src/routes/_authenticated/` (client-only gate, `ssr: false`); pages with the app chrome go under `_authenticated/_shell/`. Why: Supabase session is in browser storage.
- Dates display as DD/MM/YYYY in Asia/Kolkata; currency INR with Indian grouping (`src/lib/money.ts`, `src/lib/dates.ts`).
- Work proceeds phase by phase as listed in the project roadmap; never start the next phase without the user's explicit approval. F02-UX (UI/navigation/usability audit and incremental quality-of-life work) may proceed independently of F02-D acceptance, using the local environment, and precedes new financial modules. Backup or production-deployment work must not block UI or functional improvements. F02-UX must not rebuild the app or change the stack.

## Product and UX rules
- FinLedger is an open-source, multi-user application. Priorities, in order: ease of use, financial correctness, quality-of-life, strict user-data isolation, mobile/desktop compatibility, maintainability and simplicity.
- F02-UX uses Spendee (`https://app.spendee.com/budgets`) as the sole approved external product reference, limited to functional organization, entry workflows, wallets, budgets, summaries, filtering/categorization, recurring activities, navigation and quality-of-life. Do not copy its styling, layouts, branding, icons, assets, code, database architecture, full feature set or monetization model. Do not add another reference without explicit owner approval; Spendee is an input, not a mandate.
- The F02-UX audit prepares the comparison matrix in `docs/product-requirements.md` and labels each reference finding as directly observed, documentation-derived or assumption. Never present assumed or inaccessible behaviour as observed, and never bypass authentication.
- One unified transaction composer handles expenses, income and transfers, with contextual access to refunds and future specialised operations. Do not fork parallel entry flows.
- Target navigation is Overview, Transactions, Accounts, Planning, Loans, Investments, Reports, Settings. Categories belong in Settings, with inline creation during transaction entry. Mobile navigation prioritises Overview, Transactions, Add, Accounts and More.
- Do not expose unfinished modules as functional pages or ship controls that pretend to work.
- UI convenience must never weaken ledger invariants, idempotency, ownership checks or auditability. Target routine entry of 5–10 seconds only after usability validation; do not claim that target without evidence.
- Detailed requirements live in `docs/product-requirements.md`.

## Multi-user isolation release gate
- Every phase must extend the genuine multi-user JWT and API tests for its module: cross-user reads/writes, RPC calls, UUID substitution, ownership changes, exports, disabled users, anonymous access and session switching.
- Any cross-user data exposure is a release blocker.
- Never rely on frontend filtering for authorization, and never claim administrator-inaccessible storage or end-to-end encryption.
- Scope queries, reports, exports, storage and scheduled jobs to the authenticated user; scope frontend query cache keys per user and purge private caches on logout or identity change.
- Production registration stays `single_owner` until public-launch security acceptance; opening it requires separate explicit approval.

## Database operations policy (applies to Qoder, Lovable and any CLI/agent)

The connected Supabase project (`<your-project-ref>`) is the operational database and holds real personal financial records. Every tool, editor, agent or script working on this repository follows these rules.

### Authorized read-only (no further approval)
- Verify the connected project ID.
- Inspect the live schema, tables, views, functions, triggers, indexes, RLS policies and privileges.
- Inspect migration history and compare it with `supabase/migrations/`.
- Run Supabase security and performance advisors.
- Verify existing record counts, derived balances and integrity with SELECT-only queries or the read-only `account_balances` view.
- Identify schema drift between the repository and the live database.

### Requires explicit owner approval before execution
- Applying or creating database migrations.
- Any INSERT, UPDATE, DELETE or TRUNCATE.
- Modifying schemas, RLS policies, grants/permissions or authentication settings.
- Deploying Edge Functions or creating scheduled jobs.
- Creating, resetting or reconfiguring the Supabase project, integrations or connectors.

### Strictly prohibited
- Resetting or recreating the operational database or project.
- Deleting existing financial records.
- Repeating onboarding.
- Creating synthetic transactions, accounts or categories in the operational database.
- Running concurrency, load or destructive tests against the operational database.
- Exposing credentials, tokens, connection strings or service-role keys in logs, reports, chats, commits or frontend code.

### Environment separation
- Operational verification is read-only inspection only.
- Schema replay, integration and concurrency tests run against an isolated local environment (Docker PostgreSQL built verbatim from `supabase/migrations/`, per `supabase/tests/f02_local.py`) or an explicitly approved disposable project. Never point test suites at the operational database.
- Multi-statement read-only SQL wraps checks in a transaction ending in ROLLBACK, and never assumes that rollback undoes effects committed by another connection.
