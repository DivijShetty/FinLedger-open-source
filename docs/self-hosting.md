# Self-hosting FinLedger

FinLedger is a TanStack Start web application on top of a standard Supabase
stack (PostgreSQL, GoTrue, PostgREST, Kong). The same migrations run on the
publicly hosted edition and on an independently configured installation; no
application code depends on the original production project, its database or
its data.

A fresh installation **fails closed**: until an administrator admits the first
owner, every signed-in user is refused and routed to `/restricted`.

## Pinned toolchain

These are the versions the repository was verified with. Pin them in CI and in
your environment; do not use floating `latest` versions for security testing.

| Tool | Version | Notes |
| --- | --- | --- |
| Node.js | 24.22.1 (minimum 22.12 for Vite 8) | Builds, `tsc`, Vitest |
| Bun | 1.2.18 (`bun.lock`, lockfileVersion 1) | Dependency install and scripts; `npx bun@1.2.18` if not installed locally |
| Supabase CLI | 3.5.0 | `supabase start`, `db reset`, `db lint`, `db advisors` |
| PostgreSQL (test harness) | 17.12 | Bare-Postgres replay, `127.0.0.1:55432` |
| Python (test harness) | 3.14.10 | Runs `supabase/tests/*.py` |
| psycopg2-binary | 2.9.13 | Test dependency only |

If Bun is not available, `npm install` works but does not reproduce the locked
dependency graph. Use Bun for reproducible installs.

## 1. Clone the repository

```bash
git clone <your-fork-or-mirror-url> finledger
cd finledger
```

## 2. Install the toolchain

Install the versions from the table above. Then verify:

```bash
node --version      # v24.22.1
supabase --version  # 3.5.0 (or npx supabase@3.5.0 --version)
```

## 3. Install dependencies

```bash
bun install --frozen-lockfile
```

## 4. Create an independent Supabase project

Create a new project in the Supabase dashboard (or run a self-managed Supabase
stack). Note its project URL and publishable (anon) key. Never reuse the
original FinLedger project: your installation must have its own database,
Auth instance and Google OAuth client.

For a local stack instead of a cloud project, run `supabase start` and use
`http://127.0.0.1:54321` with the publishable key printed by
`supabase status`.

## 5. Apply the migrations

The 22 append-only migrations under `supabase/migrations/` are applied in
filename order:

```bash
# Local stack
supabase start
supabase db reset          # applies every migration to the local database

# Hosted project (after `supabase link --project-ref <your-ref>`)
supabase db push
```

`db reset` on a hosted project destroys data. On a fresh project use `db push`;
only use `reset` locally.

The committed TypeScript types (`src/integrations/supabase/types.ts`) describe
exactly the schema these migrations create, so a self-hosted copy does not need
to regenerate them. To check a replay, run `supabase db lint` and, optionally,
the rollback-only SQL suites under `supabase/tests/` (see the toolchain table).

## 6. Configure Google OAuth

Google is the only sign-in method (no passwords, no OTP).

1. In Google Cloud Console create an OAuth **Web application** client.
2. Add the authorized redirect URI:
   `https://<your-project-ref>.supabase.co/auth/v1/callback`
   (local stack: `http://127.0.0.1:54321/auth/v1/callback`).
3. In Supabase: Authentication → Providers → Google: enable it and paste the
   client ID and client secret.
4. Keep the client secret only in Supabase Auth settings. It never belongs in
   `.env`, the repository or frontend code.

## 7. Configure redirect URLs

The app starts OAuth with `redirectTo = window.location.origin`, so Supabase
must allow the origins you serve from:

- Authentication → URL Configuration → **Site URL**: your deployment origin
  (for example `https://YOUR-PROJECT-DOMAIN`).
- **Additional Redirect URLs**: every other origin you use, for example
  `http://localhost:8080` or `http://127.0.0.1:5173`.

After sign-in the app checks membership server-side and sends unadmitted users
to `/restricted`.

## 8. Admit the initial owner (required on first run)

Registration mode defaults to `single_owner`, but nobody is a member yet, so
the installation is closed. Admit the first owner by inserting their Google
address into the allowlist **before or after** they first sign in:

```sql
insert into public.app_allowlist (email) values ('owner@example.com');
```

Then have them sign in. On confirmation GoTrue provisions exactly one profile,
one membership, one preferences row and the default category set. If the user
already existed before the allowlist entry, ask them to sign in again (or
re-confirm) so the provisioning trigger runs; `ensure_profile()` is idempotent.

## 9. Choose a registration mode

`app_config.registration_mode` controls admission (admin-managed; clients have
no grants on the table):

| Mode | Behaviour |
| --- | --- |
| `single_owner` | Only addresses present in `app_allowlist` are admitted. |
| `invite` | An unexpired, single-use invitation row for the exact email is required. |
| `public` | Any confirmed Google account is admitted as its own member. |
| `closed` | Nobody new is admitted; existing active members keep access. |

```sql
update public.app_config set registration_mode = 'invite';
```

Invitations are email-bound and single-use:

```sql
insert into public.invites (email, expires_at)
values ('member@example.com', now() + interval '7 days');
```

Existing members can be suspended without deleting data:

```sql
update public.app_memberships
   set status = 'disabled', disabled_at = now()
 where user_id = (select id from auth.users where email = 'member@example.com');
```

## 10. Run locally

Create `.env.local` (git-ignored) with the **public** values for the project
this checkout should talk to:

```bash
cp .env.example .env.local
# VITE_SUPABASE_URL / SUPABASE_URL
# VITE_SUPABASE_PUBLISHABLE_KEY / SUPABASE_PUBLISHABLE_KEY
bun run dev
```

The repository tracks a `.env` template containing the original hosted
project's public values (a documented Lovable exception; it holds no secrets).
Vite loads `.env.local` in every mode and it takes precedence over `.env`, so a
local Supabase CLI stack (`http://127.0.0.1:54321`, publishable key from
`supabase status`) works for both `bun run dev` and `bun run build`.
All `VITE_*` values are inlined into the browser bundle at build time. The
application refuses to start (with an explicit error listing the missing
variables) when configuration is absent, malformed, non-HTTP(S), or when a
privileged key (`sb_secret_...` or a `service_role` JWT) is supplied in place of
the publishable key.

## 11. Build and deploy

```bash
bun run build     # Vite + Nitro build → .output/
```

The build writes a Nitro deployment for Cloudflare Workers:

- `.output/server/` — Worker entry (`index.mjs`) and its `wrangler.json`
  manifest (`assets` binding over `.output/public`, `nodejs_compat`, ESM
  module rules).
- `.output/public/` — static assets, including `sw.js`, the web manifest and
  the offline page.
- `.wrangler/deploy/config.json` — points Wrangler at the generated manifest.

The Worker `name` in `wrangler.json` is derived by Nitro from the git `origin`
remote (for example `github.com/divijshetty/finledger` →
`divijshetty-finledger`); with no usable remote it falls back to the package
name (`tanstack-start-ts`). Edit the `name` field if your deployment needs a
different name.

Preview the exact production artifact locally with Wrangler (development-only
tool, not a project dependency):

```bash
npx wrangler@4 dev --config .output/server/wrangler.json   --var SUPABASE_URL:"<project-url>"   --var SUPABASE_PUBLISHABLE_KEY:"<publishable-key>"
```

`VITE_*` values are inlined into the client bundle at build time, so the build
must see the target project's values (step 10's `.env.local` or a shell-level
environment). `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are read at runtime
by the server helpers, so the deployed Worker needs them as Wrangler
variables/secrets as well.

Deploy the Worker from `.output/server` with `wrangler deploy` (or your host's
Nitro/Cloudflare integration). The serving origin(s) must match the redirect
URLs from step 7.

## 12. Update an installation

```bash
git pull                    # never force-push or rewrite the connected history
bun install --frozen-lockfile
supabase db push            # applies new migrations in order
bun run test && bun run build
```

Review new migrations before applying them. The project keeps migrations
append-only.

## 13. Back up and restore

```bash
# Backup (schema + data) from your project's direct connection string
pg_dump --format=custom --no-owner --no-privileges \
  "postgresql://postgres:<password>@<host>:5432/postgres" > finledger.dump

# Restore into a freshly migrated, empty project
supabase db push
pg_restore --no-owner --no-privileges --dbname \
  "postgresql://postgres:<password>@<host>:5432/postgres" finledger.dump
```

Restore only into an empty database that already has the same migration
history. Verify with `select count(*) from transactions;` and compare
`select account_id, balance_paise from account_balances order by account_id;`
before and after. Test restores on a disposable project first.

## Environment variables

| Variable | Visibility | Required | Purpose |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | public (browser) | yes | Supabase API gateway URL |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | public (browser) | yes | Publishable/anon key (RLS applies) |
| `SUPABASE_URL` | server | yes in server contexts | Same URL for generated server helpers |
| `SUPABASE_PUBLISHABLE_KEY` | server | yes in server contexts | Same publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | **secret, server only** | no | Administrative scripts only; never set for the web app |

Only public values belong in `.env`. Secrets (database password, service-role
key, OAuth client secret) live in the platform's secret store.

## Least-privilege notes (migration 008)

The final migration removes client `TRUNCATE`/`TRIGGER`/`REFERENCES`, anonymous
table access, direct ledger writes, sequence rights and default `PUBLIC`
execution on FinLedger functions, and narrows default privileges for future
objects. Two platform details matter for operators:

- On hosted Supabase, the migration-owner role is **not** a superuser, so the
  creation-time event trigger (`finledger_function_hardening`) is skipped with
  a warning. PostgreSQL cannot remove the built-in `PUBLIC EXECUTE` default on
  functions through `ALTER DEFAULT PRIVILEGES` alone; every future migration
  that creates a function must end with
  `revoke execute on function <signature> from public, anon, authenticated;`
  and grant only what is needed. `supabase/tests/f02s_privileges.py` fails if
  any function in `public`/`private` is PUBLIC-executable, so run the suite in
  CI after every migration.
- On self-managed PostgreSQL where the migration owner is a superuser, the
  event trigger is installed and enforces the same rule automatically.
