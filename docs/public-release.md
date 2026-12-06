# Public release policy

Status: **not published.** This document defines what may be included when the
repository is made public, what must be excluded or replaced first, and how to
verify the result. It does not authorise creating or publishing a repository.

The private repository keeps its full history. A public release is produced
from a **fresh snapshot** (new repository or orphan commit), never by
rewriting, force-pushing or filtering the private history.

## Include

- `src/` application code, including the portable client in
  `src/lib/supabase.ts` and its unit tests (`src/test/`).
- `supabase/migrations/` (all 22 files, append-only). They contain schema,
  RLS, authorization and privilege-hardening logic only; no data.
- `supabase/tests/` Python and SQL suites. All fixtures are synthetic
  (`@example.test` addresses, generated UUIDs, placeholder amounts).
- `supabase/config.toml` **after** replacing `project_id` with a placeholder
  (see below).
- `package.json`, `bun.lock`, `vite.config.ts`, `tsconfig*.json`, `eslint`
  and Prettier configuration.
- `docs/product-requirements.md`, `docs/architecture.md`,
  `docs/privacy-and-deletion.md`, `docs/self-hosting.md`,
  `docs/public-release.md`.
- `.env.example` (placeholders only), `.gitignore`.
- `README.md` **after** review: describe both the hosted edition and
  self-hosted installations without owner-specific details.
- `LICENSE` (MIT) and `SECURITY.md`.
- `AGENTS.md` **after** replacing the operational project reference with a
  placeholder and confirming the policy text contains no personal data.

## Exclude or replace

| Path | Action | Reason |
| --- | --- | --- |
| `.env` | Exclude; ship `.env.example` | Owner-specific project URL/key (public values, but not generic) |
| `supabase/config.toml` `project_id` | Replace with `your-project-ref` | Operational Supabase project reference |
| `src/integrations/supabase/client.ts` | Replace hardcoded URL/key with placeholders, or exclude and let Lovable regenerate | Generated file containing the operational project URL and publishable key |
| `src/integrations/supabase/previewAuthStorage.ts` | Review; keep only if harmless outside Lovable preview | Preview-only helper |
| `roadmap.md` | Exclude | Owner work log, deployment status, private decisions |
| `supabase/.temp/`, `.lovable*`, `.qoder*`, editor state | Exclude | Local tooling state |
| Database dumps, `*.dump`, `*.sql.gz`, backups | Exclude | Contain real financial records |
| Logs, `artifacts/`, screenshots of the real ledger | Exclude | May contain personal financial data |
| Any file with a real email, account number, amount or owner name | Exclude or replace with synthetic equivalents | Personal data |
| `SUPABASE_SERVICE_ROLE_KEY`, OAuth client secrets, DB passwords | Never include | Secrets |

Generated files under `src/integrations/supabase/` and `src/routeTree.gen.ts`
are edited in Lovable, not by hand. For the public snapshot, scrub only the
values identified above; do not restructure the generated code.

## Release checklist

Run from the snapshot directory before publishing:

1. **No operational identifiers**

   ```bash
   grep -rniE "YOUR-PROJECT-REF|sb_publishable_[A-Za-z0-9_-]{10,}|sb_secret_" . \
     --exclude-dir=node_modules --exclude-dir=.git
   ```

   Expected: no matches (placeholders such as `YOUR-PROJECT-REF` are fine).

2. **No real personal data**

   ```bash
   grep -rniE "@(gmail|googlemail|yahoo|outlook|hotmail)\." . --exclude-dir=node_modules --exclude-dir=.git
   grep -rniE "YOUR-PROJECT-DOMAIN" . --exclude-dir=node_modules --exclude-dir=.git
   ```

   Expected: only intentional public references (for example the hosted
   edition URL in the README); no owner email, no real amounts, no account
   numbers.

3. **No secrets**

   ```bash
   grep -rniE "service_role|client_secret|password\s*=|postgresql://[^<\"]+:[^@]+@" . \
     --exclude-dir=node_modules --exclude-dir=.git
   ```

   Expected: only documentation warnings and test placeholders.

4. **Clean install and verification**

   ```bash
   bun install --frozen-lockfile
   bun run typecheck && bun run lint && bun run test && bun run build
   ```

5. **Database suites against an isolated environment** (pinned CLI 3.5.0):
   `f02_local.py`, `f02m_owner_migration.py`, `f02m_multiuser.py`,
   `f02m_rollback.py`, `f02s_privileges.py`, then the local Supabase stack
   suites `f02m_api.py` and `f02s_fresh_install.py`. Never point them at the
   operational project.

6. **Owner review** of the diff and of this document. Publication is a
   separate, explicitly approved action.

## Version pinning

- Node.js 24.22.1, Bun 1.2.18 with `bun.lock`, Supabase CLI 3.5.0,
  PostgreSQL 17.12 for the bare-PostgreSQL harness, Python 3.14.10 with
  psycopg2-binary 2.9.13.
- Security tests must be run with these pinned versions; do not substitute
  floating `latest` tags in CI.
