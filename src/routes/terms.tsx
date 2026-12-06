import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { canonicalHref, socialUrl } from "@/lib/seo";

const TITLE = "Terms of use · FinLedger";
const DESCRIPTION =
  "The terms that apply when you use FinLedger: purpose, responsibilities, availability and account termination.";

export const Route = createFileRoute("/terms")({
  head: () => {
    const ogUrl = socialUrl("/terms");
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
      links: [{ rel: "canonical", href: canonicalHref("/terms") }],
    };
  },
  component: TermsPage,
});

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="mt-2 space-y-2 text-muted-foreground">{children}</div>
    </section>
  );
}

function TermsPage() {
  return (
    <main className="min-h-screen bg-background px-4 py-12">
      <article className="mx-auto max-w-2xl text-sm leading-6">
        <Link to="/login" className="font-semibold text-foreground">
          FinLedger
        </Link>
        <h1 className="mt-6 text-2xl font-semibold">Terms of use</h1>
        <p className="mt-1 text-xs text-muted-foreground">Last updated 5 December 2026.</p>

        <Section title="Purpose">
          <p>
            FinLedger is a personal finance tracking tool. It records the accounts, transactions,
            budgets, loans, investments and goals you enter and derives balances from those entries.
            It is not a bank, payment service or financial institution, and it does not hold or move
            money.
          </p>
        </Section>

        <Section title="Your responsibilities">
          <ul className="list-disc space-y-1 pl-5">
            <li>Enter accurate information and review it; balances reflect what you record.</li>
            <li>
              Keep your Google account secure and do not share access to your FinLedger account.
            </li>
            <li>Use the service lawfully and only for your own financial records.</li>
            <li>Export your data regularly if you need your own copies.</li>
          </ul>
        </Section>

        <Section title="Not financial advice">
          <p>
            FinLedger does not provide professional financial, tax, legal or investment advice.
            Summaries, budgets and reports are calculations over your own data. Decisions you make
            based on them are your responsibility.
          </p>
        </Section>

        <Section title="Availability and limitations">
          <p>
            The service is provided as is, without warranties and without any service-level
            commitment. The operator may change, interrupt or discontinue it, and data loss is
            possible. The current hosting plan has no automatic backups or point-in-time recovery,
            so keep your own exports of anything you cannot afford to lose.
          </p>
        </Section>

        <Section title="Accounts, termination and acceptable use">
          <p>
            Access is granted at the operator&rsquo;s discretion. The operator may suspend, disable
            or remove an account, including for abuse, security risk or breach of these terms. You
            can permanently delete your own account and its financial records from Settings → Delete
            account. Deleting an account does not remove administrative admission records; see the
            privacy policy for the retention caveats.
          </p>
          <p>You must not:</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>attempt to access another user&rsquo;s data or bypass access checks;</li>
            <li>probe, overload or disrupt the service or its infrastructure;</li>
            <li>
              use the service for unlawful activity, or store content you have no right to keep.
            </li>
          </ul>
        </Section>

        <Section title="Changes and contact">
          <p>
            These terms may be updated as the service evolves; continued use after an update means
            you accept the revised terms. For the hosted edition, support is available at{" "}
            <a
              className="text-foreground underline underline-offset-2"
              href="mailto:supportfinledgers@gmail.com"
            >
              supportfinledgers@gmail.com
            </a>
            . Self-hosted operators handle their own support.
          </p>
        </Section>

        <p className="mt-10 border-t pt-4 text-xs text-muted-foreground">
          See also the{" "}
          <Link to="/privacy" className="underline underline-offset-2">
            privacy policy
          </Link>
          .
        </p>
      </article>
    </main>
  );
}
