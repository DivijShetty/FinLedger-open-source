import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { canonicalHref, socialUrl } from "@/lib/seo";

const TITLE = "Privacy policy · FinLedger";
const DESCRIPTION =
  "What FinLedger stores, who can access it, how long it is kept and how to export or delete your account.";

export const Route = createFileRoute("/privacy")({
  head: () => {
    const ogUrl = socialUrl("/privacy");
    return {
      meta: [
        { title: TITLE },
        { name: "description", content: DESCRIPTION },
        { property: "og:title", content: TITLE },
        { property: "og:description", content: DESCRIPTION },
        { property: "og:type", content: "website" },
        ...(ogUrl ? [{ property: "og:url", content: ogUrl }] : []),
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: TITLE },
        { name: "twitter:description", content: DESCRIPTION },
      ],
      links: [{ rel: "canonical", href: canonicalHref("/privacy") }],
    };
  },
  component: PrivacyPage,
});

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="mt-2 space-y-2 text-muted-foreground">{children}</div>
    </section>
  );
}

function PrivacyPage() {
  return (
    <main className="min-h-screen bg-background px-4 py-12">
      <article className="mx-auto max-w-2xl text-sm leading-6">
        <Link to="/login" className="font-semibold text-foreground">
          FinLedger
        </Link>
        <h1 className="mt-6 text-2xl font-semibold">Privacy policy</h1>
        <p className="mt-1 text-xs text-muted-foreground">Last updated 5 December 2026.</p>

        <Section title="Who operates this installation">
          <p>
            FinLedger is an open-source personal finance application. Each installation is run by
            its own operator, who decides why and how the data is used. For the hosted edition, the
            operator is the administrator who invited you. There is no separate company behind this
            installation.
          </p>
        </Section>

        <Section title="What is collected">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <span className="text-foreground">Google identity:</span> when you sign in with
              Google, FinLedger receives your confirmed email address, your name and your Google
              profile picture URL. Google is only used to verify who you are; FinLedger does not
              read Gmail or other Google data.
            </li>
            <li>
              <span className="text-foreground">Financial information you enter:</span> accounts,
              transactions, transfers, categories, budgets, loans, investments, savings goals,
              recurring rules, opening balances and your display preferences.
            </li>
            <li>
              <span className="text-foreground">Operational records:</span> audit entries for ledger
              changes, membership status, and the email address used for invitations.
            </li>
          </ul>
        </Section>

        <Section title="Where data is stored and processed">
          <p>
            Data is stored in a Supabase project (PostgreSQL database, authentication and API), the
            application is served from a Cloudflare-hosted deployment, and Google provides sign-in.
            These providers process data on the operator&rsquo;s behalf and may keep their own
            operational logs under their retention policies.
          </p>
        </Section>

        <Section title="Isolation and administrative access">
          <p>
            Row-level security restricts every signed-in user to their own rows; other users cannot
            read or change your records. This is not end-to-end encryption: data is encrypted in
            transit with TLS and at rest by the platform, but the operator holding database
            credentials, a service key or dashboard access can read and modify every user&rsquo;s
            records. FinLedger provides no protection from the operator and no zero-knowledge
            storage.
          </p>
        </Section>

        <Section title="Backups and retention">
          <p>
            Encrypted database backups run automatically every day at 01:00 IST and are stored in
            private Cloudflare R2 storage. Daily backups expire after 8 days, weekly backups after
            35 days, monthly backups after 100 days, and protected checkpoints after 91 days from
            creation. Because backups are not end-to-end encrypted, the operator can read them.
          </p>
          <p>
            Your live data is kept until you delete your account or the operator removes it. Deleted
            user data may remain in existing encrypted backups until the retention period above
            expires. Recovery from backups is manual, restore verification is currently pending, and
            continuous point-in-time recovery is not configured.
          </p>
        </Section>

        <Section title="Export and deletion">
          <p>
            Settings → Data lets you export your records as CSV, Excel or JSON at any time. Settings
            → Delete account permanently removes your financial records, profile, preferences and
            sign-in identity, and revokes your sessions. Deletion requires a recent sign-in (within
            15 minutes) and typing your email and the word DELETE.
          </p>
          <p>
            Administrative admission records (the allowlist and invitation emails) are kept by the
            operator, who can remove them on request. A deleted address that remains on the
            allowlist could sign in again and start a new, empty account.
          </p>
        </Section>

        <Section title="Revoking Google access">
          <p>
            Signing out in FinLedger revokes the sessions on all of your devices. You can also
            remove FinLedger&rsquo;s access to your Google account at{" "}
            <a
              className="text-foreground underline underline-offset-2"
              href="https://myaccount.google.com/permissions"
              rel="noreferrer"
              target="_blank"
            >
              myaccount.google.com/permissions
            </a>
            .
          </p>
        </Section>

        <Section title="Privacy and support contact">
          <p>
            For the hosted edition, privacy questions, data requests and support go to{" "}
            <a
              className="text-foreground underline underline-offset-2"
              href="mailto:supportfinledgers@gmail.com"
            >
              supportfinledgers@gmail.com
            </a>
            . Self-hosted operators are responsible for publishing their own contact details.
          </p>
        </Section>

        <p className="mt-10 border-t pt-4 text-xs text-muted-foreground">
          See also the{" "}
          <Link to="/terms" className="underline underline-offset-2">
            terms of use
          </Link>
          .
        </p>
      </article>
    </main>
  );
}
