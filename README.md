# FinLedger

A membership-gated personal finance ledger for multiple independent users. A
hosted edition runs in `single_owner` registration mode (closed); self-hosting
steps are in [docs/self-hosting.md](docs/self-hosting.md). Built on TanStack
Start and Supabase.

## Features

- One double-entry ledger for income, expenses, transfers and refunds, with
  all balances derived from posted entries.
- Accounts with derived balances; liabilities (credit cards, loans) shown as
  amounts owed.
- Recurring income and expenses with confirm, edit, skip and postpone.
- Budgets, loans with repayment schedules, investments and savings goals.
- Analytics, monthly summaries and CSV, XLSX and JSON export; CSV import.
- Google sign-in, membership-gated multi-user isolation and per-user data.
- Installable PWA with an offline shell; ledger data is never cached.
- DD/MM/YYYY dates and INR formatting with Indian digit grouping.

## Stack

- **Runtime:** TanStack Start (React 19) with file-based routing and Vite 8;
  Nitro produces a Cloudflare Worker.
- **Data:** Supabase PostgreSQL. Money is integer paise (`bigint` in Postgres,
  `number` in TypeScript). Writes go only through RPC wrappers over
  `SECURITY DEFINER` implementations; clients have no write grants on ledger
  tables.
- **Access:** fail-closed, membership-gated authorization. Admission comes from
  the allowlist, an invite or the registration mode; ongoing access requires an
  active membership and a confirmed email.
- **UI:** Tailwind CSS 4 and shadcn/ui primitives in `src/components/ui/`.

See [docs/architecture.md](docs/architecture.md) for the data model,
authorization design, routes and browser metadata.

## Repository layout

```
src/routes/                 file-based routes (TanStack Start)
src/components/app|ui|ledger  shell, primitives, ledger sheets
src/lib/                    money, dates (DD/MM/YYYY, Asia/Kolkata), queries,
                            portable Supabase client (supabase.ts)
src/integrations/supabase/  generated clients + types (do not edit)
supabase/migrations/        22 append-only SQL migrations
supabase/tests/             bare-Postgres, local-stack and rollback-only suites
docs/                       architecture, privacy, self-hosting, public release
```

## Documentation

- [Architecture](docs/architecture.md) — data model, security model, routes and assets
- [Privacy and deletion](docs/privacy-and-deletion.md)
- [Self-hosting guide](docs/self-hosting.md)
- [Public release policy](docs/public-release.md)

## Requirements

- Node.js >= 22.12 (Vite 8)
- Bun — the lockfile is `bun.lock` (tested with 1.2.18). `bunfig.toml` enforces a
  24-hour minimum release age for new packages. If Bun is not installed,
  `npx bun@1.2.18 <command>` works for every command below.
- Docker (optional) — only for replaying migrations into a disposable Postgres.
- Python 3 with `psycopg2-binary` — only for the `supabase/tests/*.py` suites.

## Local development

```sh
bun install --frozen-lockfile
cp .env.example .env   # fill in your Supabase URL and publishable key
bun run dev            # Vite dev server (URL printed on startup)
```

| Script                | Purpose                                      |
| --------------------- | -------------------------------------------- |
| `dev`                 | Vite dev server                              |
| `build`               | Nitro/Cloudflare Worker build                |
| `typecheck`           | `tsc --noEmit` (strict, `noImplicitReturns`) |
| `lint`                | `eslint .` — must exit 0                     |
| `test` / `test:watch` | Vitest unit tests                            |
| `format`              | Prettier write                               |

`vite build` does not typecheck; run `typecheck`, `lint` and `test` before
committing. Generated files (`src/routeTree.gen.ts`,
`src/integrations/supabase/{types,client,client.server,auth-middleware,previewAuthStorage}.ts`)
are excluded from Prettier/ESLint formatting but remain inside `tsc` checking.

## Configuration

`.env.example` documents the variable names. `src/lib/supabase.ts` reads
`VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`, validates them, and
refuses to start on missing, malformed or privileged values; there is no
hardcoded fallback. Server-side helpers read `SUPABASE_URL` and
`SUPABASE_PUBLISHABLE_KEY` in server contexts.

Never add `SUPABASE_SERVICE_ROLE_KEY`, database passwords, OAuth client secrets
or other secret values to any tracked file. Server-side secrets belong in the
host's secret store or the local process environment.

## Authentication setup

Sign-in uses Google OAuth through Supabase (`signInWithOAuth`, redirect to
`window.location.origin` — there is no callback route; Supabase returns the
session in the URL fragment). For a given environment, configure:

1. **Supabase → Authentication → URL Configuration** — Site URL and Redirect
   URLs must include the exact origin, e.g. `http://localhost:8080` for local
   development and the deployed origin. Wildcards are not needed while
   registration stays closed.
2. **Supabase → Authentication → Providers → Google** — enabled with the Google
   client ID/secret; the Google Cloud OAuth client's authorized redirect URI is
   `https://<project-ref>.supabase.co/auth/v1/callback`.
3. **Initial owner** — the first user's email must exist in
   `public.app_allowlist` (administrator-managed; the table has no client
   grants).

After sign-in the app checks membership server-side and sends unadmitted users
to `/restricted`. Registration modes are described in
[docs/self-hosting.md](docs/self-hosting.md).

## Database operations

Treat any project holding real financial records with care.

- Live-project work is **read-only inspection only** (schema, policies,
  advisors, counts, derived balances). Any INSERT/UPDATE/DELETE, migration,
  grant or auth change requires the operator's explicit approval.
- Never reset a live project, delete financial records, repeat onboarding or
  create synthetic records there.
- Schema replay, integration and concurrency tests run against a disposable
  local Postgres 17 built verbatim from `supabase/migrations/`, never against a
  live project. See [supabase/tests/README.md](supabase/tests/README.md).
- Schema changes are applied through a reviewed migration; do not hand-edit
  applied migrations.

## Testing

```sh
bun run test                      # unit tests
python supabase/tests/f02_local.py   # security regression on disposable Postgres
```

The database suites require an isolated local environment and are listed in
[supabase/tests/README.md](supabase/tests/README.md).

## Contribution guidelines

- Keep ledger invariants, idempotency, ownership checks and auditability intact;
  UI convenience must never weaken them.
- Never rely on frontend filtering for authorization, and never claim
  end-to-end encryption or operator-inaccessible storage.
- Add regression coverage for behavior changes: unit tests for frontend and
  library code, and the relevant database suite for SQL or policy changes.
- Run `typecheck`, `lint` and `test` before committing, and keep the branch in a
  working state.

## Generated files

Files whose header says they are automatically generated
(`src/routeTree.gen.ts` and the Supabase integrations) are owned by the tooling
that emits them; never edit them by hand. `vite.config.ts` is wrapped by
`@lovable.dev/vite-tanstack-config`, which registers the TanStack Start, React,
Tailwind, tsconfig-paths and nitro plugins; adding them again breaks the build.
Keep secrets in the platform secret store, never in the repository or browser
code.

## License

MIT — see [LICENSE](LICENSE).
