# FinLedger

Membership-gated personal finance ledger, multi-user by design. Built on
TanStack Start and Supabase. A hosted edition runs in `single_owner`
registration mode (closed); self-hosting steps are in
[docs/self-hosting.md](docs/self-hosting.md).

## Architecture

- **TanStack Start 1.168** — file-based routing under `src/routes/`. The root shell is
  `src/routes/__root.tsx`; the SSR error wrapper is `src/server.ts` (selected via
  `tanstackStart.server.entry` in `vite.config.ts`). Do not create `src/pages/`,
  `app/layout.tsx` or other Next.js/Remix conventions.
- **Client-only auth gate** — the Supabase session lives in browser storage, so the
  protected subtree `src/routes/_authenticated/` runs with `ssr: false`. Pages with the
  app chrome live under `_authenticated/_shell/`.
- **Build** — Vite 8 with nitro producing a Cloudflare Worker in `.output`.
  `vite.config.ts` is wrapped by `@lovable.dev/vite-tanstack-config`, which already
  registers the TanStack Start, React, Tailwind, tsconfig-paths and nitro plugins;
  adding them again breaks the build.
- **Data** — Supabase Postgres. Money is integer paise (`bigint` / number), never
  floats. One ledger: `transactions` + `transaction_entries`, balances always derived
  from the `account_balances` view. Writes go only through public invoker wrappers
  (`post_transaction`, `update_transaction`, `void_transaction`, `complete_onboarding`,
  `create_account`) over SECURITY DEFINER implementations in the non-exposed `private`
  schema. Clients have no write grants on ledger tables.
- **Access** — fail-closed, membership-gated multi-user authorization. Admission
  comes from `app_allowlist`, an invite or the registration mode; ongoing access
  requires an active `app_memberships` row and a confirmed email. Everyone else
  lands on `/restricted`. Production stays in `single_owner` mode.
- **UI** — React 19, Tailwind CSS 4, shadcn/ui components in `src/components/ui/`.

## Repository layout

```
src/routes/                 file-based routes (TanStack Start)
src/components/app|ui|ledger  shell, primitives, ledger sheets
src/lib/                    money, dates (DD/MM/YYYY, Asia/Kolkata), queries,
                            portable Supabase client (supabase.ts)
src/integrations/supabase/  generated clients + types (Lovable-owned, do not edit)
supabase/migrations/        21 append-only SQL migrations
supabase/tests/             bare-Postgres, local-stack and rollback-only suites
docs/                       architecture, privacy, self-hosting, public release
AGENTS.md                   architecture rules + database operations policy
```

## Documentation

- [Product requirements](docs/product-requirements.md)
- [Architecture](docs/architecture.md)
- [Branding, URLs and browser metadata](docs/branding-and-urls.md)
- [Privacy and deletion](docs/privacy-and-deletion.md)
- [Self-hosting guide](docs/self-hosting.md)
- [Public release policy](docs/public-release.md)
- [Controlled production deployment](docs/production-deployment.md)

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
bun run dev          # Vite dev server (URL printed on startup)
bun run typecheck    # tsc --noEmit — vite build does NOT typecheck
bun run lint         # ESLint 9 + Prettier (eslint-plugin-prettier)
bun run test         # Vitest unit tests
bun run build        # production build to .output
bun run format       # Prettier over handwritten files (generated files ignored)
```

| Script                | Purpose                                      |
| --------------------- | -------------------------------------------- |
| `dev`                 | Vite dev server                              |
| `build`               | Nitro/Cloudflare Worker build                |
| `typecheck`           | `tsc --noEmit` (strict, `noImplicitReturns`) |
| `lint`                | `eslint .` — must exit 0                     |
| `test` / `test:watch` | Vitest                                       |
| `format`              | Prettier write                               |

Generated files (`src/routeTree.gen.ts`, `src/integrations/supabase/{types,client,client.server,auth-middleware,previewAuthStorage}.ts`)
are excluded from Prettier/ESLint formatting but remain inside `tsc` checking.

## Environment

`.env` is tracked in this repository **as a deliberate Lovable template exception**.
It contains only public Supabase configuration — project ref, project URL and the
publishable (anon) key, which ship in the client bundle anyway. It contains no
service-role key, database password or other secret. `src/lib/supabase.ts` reads
`VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the environment,
validates them, and refuses to start on missing, malformed or privileged values;
there is no hardcoded fallback. Lovable's GitHub sync mirrors file deletions back
into the editor, so untracking the file would risk breaking the Lovable project;
the exception is documented in `.gitignore` and `AGENTS.md`.

`.env.example` documents the variable names with placeholders and public/local
examples. Never add `SUPABASE_SERVICE_ROLE_KEY`, database passwords or similar
secrets to any tracked file: server-side secrets live in Lovable Secrets
(Lovable Cloud) or the local process environment.

## Authentication setup

Sign-in uses Google OAuth through Supabase (`signInWithOAuth`, redirect to
`window.location.origin` — there is no callback route; Supabase returns the session
in the URL fragment). For a given environment (local or deployed), configure:

1. **Supabase → Authentication → URL Configuration** — Site URL and Redirect URLs
   must include the exact origin, e.g. `http://localhost:8080` for local dev and the
   deployed origin. Wildcards are not needed while registration stays closed.
2. **Supabase → Authentication → Providers → Google** — enabled with the Google client
   ID/secret; the Google Cloud OAuth client's authorized redirect URI is
   `https://<project-ref>.supabase.co/auth/v1/callback`.
3. **Owner allowlist** — the owner's email must exist in `public.app_allowlist`
   (administrator-managed in the Supabase dashboard; the table has no client grants).

Manual verification: open `/`, sign in with the owner Google account, confirm the
dashboard loads; sign in with any other Google account and confirm `/restricted`.

## Database safety policy

The connected Supabase project is the operational database and holds real personal
financial records. The full policy lives in `AGENTS.md`; in short:

- Live-project work is **read-only inspection only** (schema, policies, advisors,
  counts, derived balances). Any INSERT/UPDATE/DELETE, migration, grant or auth change
  needs explicit owner approval.
- Never reset the operational project, delete financial records, repeat onboarding or
  create synthetic records there.
- Schema replay, integration and concurrency tests run against a disposable local
  Postgres 17 built verbatim from `supabase/migrations/` (see
  `supabase/tests/f02_local.py`), never against the operational project.
- Do not add or edit `supabase/migrations/` or `drizzle/` locally — request schema
  changes through Lovable.

## Workflow: Lovable, GitHub and Qoder

- **Lovable** is the primary editor. Its changes are committed straight to this
  repository, and commits pushed to `main` sync back into Lovable.
- **Never rewrite published history** — no force pushes, no rebasing/amending/squashing
  commits that are already pushed; it breaks Lovable's project history.
- Keep `main` in a working state: `typecheck`, `lint` and `test` must pass before a push.
- **Qoder** handles local verification, hardening and documentation. Architecture and
  database rules in `AGENTS.md` apply to every agent and editor working on this repo.
- Files whose header says "automatically generated" are Lovable-owned: never edit them.

## Verification status (as of F02)

| Check                       | Result                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript (`tsc --noEmit`) | 0 errors                                                                                                                                                                             |
| ESLint                      | 0 errors, 0 warnings                                                                                                                                                                 |
| Vitest unit tests           | 51/51 passing                                                                                                                                                                        |
| Production build            | passes (`vite build`, nitro/Cloudflare output)                                                                                                                                       |
| Isolated database suite     | 67/67 checks on Docker Postgres 17.12, all 5 migrations replayed verbatim (edit/void/refund concurrency, idempotency, archived accounts, cross-owner isolation, deferred invariants) |

Not yet verified:

- Google provider and redirect-URL configuration in the live project.
- Authenticated responsive walkthrough of the in-app screens.
- Production deployment: migrations 006–008, the cloud-only encrypted backup
  and restore verification, and the disposable-project Auth identity dry run
  are still awaiting explicit owner approval. The Free Plan has no automatic
  backups or PITR; the path is a private Cloudflare R2 bucket written by an
  ephemeral GitHub Actions runner in a private operational repository, with a
  single exported snapshot, bounded 90-day checkpoints and isolated restore
  verification, documented in
  [the deployment runbook](docs/production-deployment.md). Stage A prepared
  and pushed those scripts and manual-dispatch workflows to the private
  operational repository, verified by a synthetic-only backup/restore round
  trip. No live backup, migration, application-repository push or schedule has
  occurred, and Auth recovery remains unverified until the dry run passes.

## Roadmap

See [roadmap.md](./roadmap.md). F02-D preflight is complete and the cloud
backup architecture is accepted in principle. The Free Plan path uses one
exported snapshot, client-side encryption before upload to private R2, bounded
checkpoints and isolated restore verification; it awaits the consolidated
execution stage and explicit approval. F02-UX may proceed independently of
F02-D acceptance and precedes new financial modules; F03 has not started.
