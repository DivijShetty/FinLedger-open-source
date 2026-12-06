import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import {
  ArrowLeftRight,
  ChartPie,
  Github,
  Landmark,
  Repeat,
  ShieldCheck,
  Target,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/lib/supabase";
import {
  canonicalHref,
  GITHUB_URL,
  HOME_DESCRIPTION,
  HOME_TITLE,
  socialUrl,
  structuredDataJsonLd,
} from "@/lib/seo";

const FEATURES = [
  {
    icon: Wallet,
    title: "Accounts and balances",
    body: "Bank, cash, cards and wallets, with balances calculated from your records.",
  },
  {
    icon: ArrowLeftRight,
    title: "One entry flow",
    body: "Record expenses, income, transfers and refunds in one place.",
  },
  {
    icon: ChartPie,
    title: "Budgets and categories",
    body: "Plan monthly spending and organise transactions by category.",
  },
  {
    icon: Repeat,
    title: "Recurring activity",
    body: "Keep salaries, rent and subscriptions on schedule.",
  },
  {
    icon: TrendingUp,
    title: "Loans and investments",
    body: "Follow repayments, contributions and withdrawals alongside your accounts.",
  },
  {
    icon: Target,
    title: "Goals and reports",
    body: "Monitor savings goals, monthly activity and spending breakdowns.",
  },
];

export const Route = createFileRoute("/")({
  head: () => {
    const ogUrl = socialUrl("/");
    return {
      meta: [
        { title: HOME_TITLE },
        { name: "description", content: HOME_DESCRIPTION },
        { property: "og:title", content: HOME_TITLE },
        { property: "og:description", content: HOME_DESCRIPTION },
        { property: "og:type", content: "website" },
        ...(ogUrl ? [{ property: "og:url", content: ogUrl }] : []),
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: HOME_TITLE },
        { name: "twitter:description", content: HOME_DESCRIPTION },
        { "script:ld+json": structuredDataJsonLd() },
      ],
      links: [{ rel: "canonical", href: canonicalHref("/") }],
    };
  },
  component: LandingPage,
});

function LandingPage() {
  const navigate = useNavigate();

  // The session lives in browser storage, so the redirect runs after hydration:
  // server-rendered HTML stays a public, indexable landing page for crawlers.
  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (active && data.session) void navigate({ to: "/dashboard", replace: true });
    });
    return () => {
      active = false;
    };
  }, [navigate]);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="border-b">
        <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link to="/" className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Landmark className="size-4" />
            </span>
            <span className="text-lg font-semibold tracking-tight">FinLedger</span>
          </Link>
          <nav className="flex items-center gap-2" aria-label="Main">
            <Button asChild variant="outline" size="sm">
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
                aria-label="FinLedger on GitHub"
              >
                <Github />
                <span className="hidden sm:inline">GitHub</span>
              </a>
            </Button>
            <Button asChild size="sm">
              <Link to="/login">Sign in</Link>
            </Button>
          </nav>
        </div>
      </header>

      <main>
        <section className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
          <p className="text-sm font-medium text-primary">Open-source personal finance</p>
          <h1 className="mt-3 max-w-3xl text-4xl font-semibold text-balance sm:text-5xl">
            FinLedger
          </h1>
          <p className="mt-4 max-w-2xl text-xl font-medium text-balance">
            One private ledger for everything you earn, spend and save.
          </p>
          <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground">
            Accounts, spending, budgets and investments. Free and open source, with Google sign-in.
          </p>
          <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button asChild size="lg">
              <Link to="/login">Continue with Google</Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <a href={GITHUB_URL} target="_blank" rel="noreferrer">
                <Github />
                View source
              </a>
            </Button>
          </div>
          <p className="mt-4 flex items-start gap-2 text-xs text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" />
            Your records stay private to your account. FinLedger never reads Gmail.
          </p>
        </section>

        <section aria-labelledby="features-heading" className="border-t">
          <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
            <h2 id="features-heading" className="text-2xl font-semibold tracking-tight">
              Everything in one ledger
            </h2>
            <ul className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature) => (
                <li key={feature.title} className="rounded-lg border bg-card p-4">
                  <feature.icon className="size-5 text-primary" aria-hidden="true" />
                  <h3 className="mt-2 text-sm font-semibold">{feature.title}</h3>
                  <p className="mt-1 text-sm leading-5 text-muted-foreground">{feature.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="open-source-heading" className="border-t">
          <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
            <div>
              <h2 id="open-source-heading" className="text-2xl font-semibold tracking-tight">
                Open source and self-hostable
              </h2>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
                MIT licensed. Explore the code, contribute on GitHub or run your own instance.
              </p>
              <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-primary underline-offset-4 hover:underline"
                >
                  <Github className="size-4" />
                  DivijShetty/FinLedger-open-source
                </a>
                <span className="text-muted-foreground">MIT licence</span>
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-5 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>© {new Date().getFullYear()} FinLedger</p>
          <nav className="flex flex-wrap items-center gap-4" aria-label="Footer">
            <Link to="/privacy" className="hover:text-foreground">
              Privacy
            </Link>
            <Link to="/terms" className="hover:text-foreground">
              Terms
            </Link>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-foreground"
            >
              GitHub
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
