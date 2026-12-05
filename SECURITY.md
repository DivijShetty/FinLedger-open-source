# Security policy

FinLedger stores financial records and is multi-user by design. Security
reports are taken seriously.

## Reporting a vulnerability

Do **not** open a public issue for a vulnerability. Use GitHub's private
vulnerability reporting (Security → Report a vulnerability) on the public
repository. Include the affected version or commit, a description and, if
possible, a minimal reproduction. Please allow time for a fix before any public
disclosure.

Never include real financial records, credentials or personal data in a report.

## Supported versions

Security fixes are applied to the latest commit on the default branch only.
Self-hosted installations are expected to track the repository and apply new
migrations in order.

## Scope and model

- Authorization is enforced in PostgreSQL: row-level security plus
  owner-checked RPC wrappers. Frontend filtering is never the security boundary.
- Server-side secrets (service-role key, database password, OAuth client
  secret) must stay in the host's secret store. They must never appear in the
  repository, the browser bundle or logs.
- The application is not end-to-end encrypted: whoever controls the Supabase
  project (or its service-role key and backups) can read all data. Operators
  are trusted; application users are isolated from each other.
- Public registration is disabled by default (`single_owner` mode) and must not
  be enabled without a separate security review.

## Deployment guidance

See `docs/self-hosting.md` for installation, `docs/privacy-and-deletion.md` for
the access model and deletion workflow, and `docs/public-release.md` for what
may be published.
