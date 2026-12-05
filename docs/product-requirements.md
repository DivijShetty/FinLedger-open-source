# FinLedger product requirements

Status: planning baseline. This document records mandatory product, usability and
multi-user requirements. It does not authorise UI implementation, database
changes, production deployment, registration-mode changes or publication.

## 1. Product identity

FinLedger is an open-source, multi-user personal finance application. Each user
gets an independent financial workspace. The hosted production project currently
runs with registration mode `single_owner`; multi-user admission remains closed
until public-launch security acceptance.

The application must not depend on frontend filtering, hidden routes or client
state for authorization. Isolation is enforced in PostgreSQL and in privileged
RPC ownership checks.

## 2. External reference policy

Spendee is the sole approved external product reference for the F02-UX functional
review: <https://app.spendee.com/budgets>.

The reference may inform only:

- functional organization;
- transaction-entry workflows;
- account and wallet management;
- budget creation and tracking;
- financial summaries;
- transaction filtering and categorization;
- recurring financial activities;
- navigation and workflow efficiency;
- quality-of-life features.

Do not copy or reproduce Spendee's UI styling or visual identity, exact page
layouts, branding, icons or illustrations, source code or proprietary assets,
database architecture, entire feature set, or subscription/monetization model.

Do not introduce another reference application without explicit owner approval.
Spendee is an input, not a mandate: do not add a feature merely because Spendee
has it. FinLedger remains an independent product.

Planning accessibility check (2026-12-04): an unauthenticated fetch of the
supplied budgets URL returned only the application loading shell; no budget
content was visible. The functional review starts under F02-UX with accessible
views and official documentation. If authenticated pages remain inaccessible,
record that limitation; never bypass authentication or infer unobserved features.

## 3. Priorities and design principles

In order:

1. Ease of use.
2. Financial correctness.
3. Quality-of-life features.
4. Strict user-data isolation.
5. Mobile and desktop compatibility.
6. Maintainability and simplicity.

Avoid unnecessary complexity, duplicate functionality, fragmented workflows and
accounting terminology that ordinary users do not understand.

### Design principles

- Unify related functionality where doing so reduces user effort; separate it
  where combining it would create confusion.
- Prioritize fast income and expense entry, minimal navigation depth, clear
  financial terminology, consistent components and progressive disclosure.
- Preserve accurate calculations, mobile and desktop usability, accessibility,
  strict user-data isolation and maintainable implementation.
- Preserve the existing technology stack, branding, ledger architecture and
  security model.
- Do not introduce a feature merely because the reference product has it.

## 4. Information architecture

Target navigation:

- Overview
- Transactions
- Accounts
- Planning
- Loans
- Investments
- Reports
- Settings

Rules:

- Group related functionality instead of exposing one page per table or phase.
- Move category management into Settings.
- Allow inline category creation during transaction entry.
- Do not expose unfinished modules as functional pages. A planned module may be
  described, but it must not present working-looking controls that do nothing.
- Preserve the existing FinLedger branding and visual identity while improving
  consistency, readability and accessibility.
- Mobile navigation prioritises Overview, Transactions, Add, Accounts and More.

## 5. Transaction entry, F02-UX and the functional comparison

F02-UX may proceed independently of F02-D acceptance, using the local
environment, and before expanding financial modules. Backup and deployment
work must not block it. It must begin with an audit of the existing UI,
navigation, components,
transaction workflows, responsive behaviour and usability. Do not rebuild the
application or change the technology stack.

Use one unified global transaction composer for expenses, income and transfers,
with contextual access to refunds and future specialised financial operations.
Global quick add is available from the shell, not only from the Transactions
page.

Quality-of-life requirements, designed and implemented incrementally:

- Global quick add.
- Minimal transaction entry fields, with progressive disclosure for advanced
  fields.
- Remember the last-used appropriate account.
- Recent and favourite categories.
- Inline category creation.
- Save and add another.
- Duplicate transaction.
- Duplicate-submission protection.
- Transaction search and filters.
- Convenient month navigation.
- Safe correction and void workflows.
- Clear loading, empty, error and success states.
- Mobile numeric keypad.
- Keyboard accessibility and shortcuts.
- Privacy mode.
- Account reconciliation.
- Recurring transaction templates and approval workflows.

Target routine income or expense entry within approximately 5–10 seconds,
validated through usability testing. UI convenience must never weaken ledger
invariants, idempotency, ownership checks or auditability.

### Functional comparison matrix

During F02-UX, record every candidate in one matrix:

| Reference functionality                                    | Evidence                                                                  | Existing FinLedger functionality                                                     | Usability gap                    | User benefit                  | Proposed FinLedger implementation                                                                                | Complexity | Financial correctness implications                | Security and isolation implications                   | Recommendation    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------- | ----------------------------------------------------- | ----------------- |
| Add button offers Expense, Income and Transfer             | documentation-derived (spendee.com/help, 2026-12-04)                      | Composer has expense, income and transfer tabs; refunds open from the expense detail | none after the F02-UX change     | Fewer choices; clearer intent | Refund button on a posted expense opens the composer with the original linked and the remaining amount prefilled | Low        | Server cap still enforced by the deferred trigger | Ownership checked by RPC as before                    | Adopted (F02-UX)  |
| Transfers do not count as income or spending               | documentation-derived                                                     | Two-leg transfers; Overview summary excludes them                                    | None found                       | Accurate cash-flow reading    | No change                                                                                                        | None       | Already enforced by ledger                        | Already enforced                                      | Met               |
| Recent/frequent categories proposed first when entering    | documentation-derived (help index: categories)                            | Recent categories are sorted first and auto-selected                                 | None found                       | Faster category choice        | No change                                                                                                        | None       | None                                              | None                                                  | Met               |
| Recurring templates and one-time future transactions       | documentation-derived (help/scheduled-transactions)                       | ComingSoon placeholder (F04)                                                         | No scheduled entry yet           | Fewer repeated entries        | Planning module                                                                                                  | Medium     | Templates must post via `post_transaction`        | Per-user scope and idempotency per occurrence         | Defer to F04      |
| Total, category and custom budgets with 75/90/100% notices | documentation-derived (help/budgets)                                      | ComingSoon placeholder (F02m)                                                        | No budget tracking yet           | Spending control              | Planning module                                                                                                  | Medium     | Derived from ledger, never stored                 | User-scoped RLS                                       | Defer to Planning |
| Labels as optional subcategories on transactions           | documentation-derived (help/labels)                                       | `tags` column; no UI                                                                 | Tags unreachable                 | Finer grouping                | Expose tags in composer details and filters                                                                      | Low–Medium | None                                              | Existing RLS                                          | Adapt later       |
| Bulk category/label edits in the web app                   | documentation-derived (help/bulk-editing)                                 | Per-transaction edit and void only                                                   | Repetitive correction            | Faster cleanup                | Multi-select on Transactions, one RPC call per row                                                               | Medium     | Each row keeps idempotency and audit trail        | Ownership checked per row                             | Defer             |
| Account reorder and hide/exclude from overview             | documentation-derived (help/reorder-wallets, help/hide-wallet)            | Accounts list with archive/restore                                                   | No ordering or visibility toggle | Familiar ordering             | Store order in preferences; hide with an archived-like flag                                                      | Low        | Hidden accounts must still count in totals        | Per-user preference scope                             | Adapt later       |
| Privacy: hide amounts, passcode                            | documentation-derived (help/passcode-face-id, help/hide-amounts-on-shake) | None                                                                                 | None                             | Shoulder-surfing privacy      | Privacy-mode toggle in Settings                                                                                  | Low        | None                                              | Client-side only; must not be described as encryption | Defer             |

Each row must label its reference evidence as **directly observed**,
**documentation-derived** or **assumption**. Do not present assumed behaviour as
observed. Any recommendation to adopt or adapt must preserve ledger invariants,
idempotency, ownership checks and user-data isolation.

## 6. Mandatory multi-user isolation

Every future module and migration must preserve all of the following:

- Supabase Auth with verified identities.
- Active membership authorization (`app_memberships`), not a self-claimed owner
  flag.
- RLS on every user-data table.
- Ownership predicates for SELECT, INSERT, UPDATE and DELETE.
- `WITH CHECK` enforcement against ownership reassignment.
- Same-owner foreign keys using composite `(id, user_id)` keys or equivalent
  database constraints.
- Ownership validation inside privileged RPC functions.
- Least-privilege database grants.
- Security-invoker views for user-scoped derived data.
- Fixed `search_path` on privileged functions.
- No privileged credentials in frontend code or the browser bundle.
- User-scoped queries, reports, exports, storage objects and scheduled jobs.
- User-scoped frontend query cache keys.
- Complete private cache cleanup on logout and identity changes.

Do not rely on frontend filtering for authorization. Do not claim
administrator-inaccessible storage or end-to-end encryption.

### Isolation test gate

Extend the genuine multi-user JWT and API isolation tests for every future
module. Test at least:

- cross-user reads and writes;
- cross-user RPC calls;
- UUID substitution;
- attempted ownership reassignment;
- exports;
- disabled users;
- anonymous access;
- session switching.

Any cross-user data exposure is a release blocker.

Production registration remains `single_owner` until public-launch security
acceptance. Opening registration is a separate, explicitly approved change.

## 7. Accurate financial time

Requirements:

- Transaction instants are stored as PostgreSQL `timestamptz` (UTC) and written
  by the server; the client never supplies creation or update timestamps.
- `occurred_at` is the actual transaction time and includes the time of day, not
  only the date. Date and time are editable for manual income and expenses.
- Creation (`created_at`), update (`updated_at`) and audit timestamps come from
  server defaults and triggers. Scheduled time and confirmation time belong to
  F04 and must be distinct fields from the actual transaction time.
- The user selects an IANA timezone (default `Asia/Kolkata`) in Settings; it is
  stored in `user_preferences.timezone`. Dates display as DD/MM/YYYY and monthly
  and daily boundaries are computed in that zone, including DST offsets.
- Reporting, filters and summaries use the same zone boundaries; browser-local
  time is never used for scheduling or audit records.

## 8. Recurring transactions

One unified recurrence engine for income and expenses, extensible to transfers,
loans and investments later without separate schedulers:

- Frequencies: daily, weekly, monthly, quarterly, yearly and custom intervals;
  calendar-aware monthly scheduling with explicit month-end behaviour.
- Fixed or variable expected amounts, account, category, start/optional end
  date and configured time of day in the user's timezone.
- States: active, paused, ended. Occurrences are visible in advance.
- Confirmation-required posting is the default; automatic ledger posting is an
  explicit opt-in and never implies a real-world payment occurred.
- Confirm, edit, skip and postpone occurrences, with missed-occurrence catch-up.
- Duplicate prevention is enforced at the database level (unique occurrence key
  per rule and due instant); posting reuses `post_transaction` idempotency.
- Uses Supabase scheduling capabilities (cron/pg_cron) with no separate
  scheduler service. Strict per-user isolation and ownership checks apply to
  every table and RPC.

Recurring management lives under Transactions (All transactions, Upcoming,
Recurring rules) with a simple "repeat" option during entry; the dashboard
shows upcoming income and expenses without duplicating rule management.

## 9. Phase order

1. F02-D production acceptance.
2. F02-UX acceptance — local work complete; the authenticated walkthrough awaits
   owner Google sign-in.
3. F02-T accurate financial time — implemented locally (timezone-aware helpers,
   editable time, timezone preference); no schema change required.
4. F03 Dashboard and F04 recurring transactions — prioritised together; F04
   needs an approved migration (recurrence rules, occurrences, RPCs, cron).
5. Remaining financial modules (F05 onward in [roadmap.md](../roadmap.md)).

No phase starts without explicit owner approval. F02-UX must not be used as an
excuse to redesign the stack, duplicate existing workflows or ship unfinished
module surfaces. F04 must not expose recurring management until its schema,
RPCs and isolation tests are approved and applied.
