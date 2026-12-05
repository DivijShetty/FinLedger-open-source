import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ArrowRight, Plus } from "lucide-react";
import { z } from "zod";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { useLedgerSheet } from "@/components/ledger/LedgerSheetContext";
import { BudgetsPanel } from "@/components/planning/BudgetsPanel";
import { GoalsPanel } from "@/components/planning/GoalsPanel";
import { APP_TIMEZONE, currentMonthISO } from "@/lib/dates";
import {
  balancesQuery,
  budgetsQuery,
  categoriesQuery,
  earmarkableQuery,
  goalAllocationsQuery,
  investmentsQuery,
  loanRepaymentsQuery,
  loansQuery,
  preferencesQuery,
  recurrenceRulesQuery,
  savingsGoalsQuery,
  upcomingQuery,
  type RecurrenceRule,
} from "@/lib/queries";
import { formatPaise } from "@/lib/money";
import { cn } from "@/lib/utils";

const searchSchema = z.object({
  tab: z.string().optional(),
});

export const Route = createFileRoute("/_authenticated/_shell/planning")({
  validateSearch: (search) => searchSchema.parse({ tab: search["tab"] }),
  beforeLoad: ({ search }) => {
    if (search.tab === "loans") throw redirect({ to: "/loans", replace: true });
    if (search.tab === "investments") throw redirect({ to: "/investments", replace: true });
  },
  head: () => ({
    meta: [
      { title: "Planning · FinLedger" },
      {
        name: "description",
        content: "This month's plan, budgets and savings goals, kept separate from balances.",
      },
      { property: "og:title", content: "Planning · FinLedger" },
      {
        property: "og:description",
        content: "This month's plan, budgets and savings goals, kept separate from balances.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: async ({ context }) => {
    const id = context.user.id;
    const prefs = await context.queryClient.ensureQueryData(preferencesQuery(id));
    const tz = prefs?.timezone ?? APP_TIMEZONE;
    await Promise.all([
      context.queryClient.ensureQueryData(balancesQuery(id)),
      context.queryClient.ensureQueryData(categoriesQuery(id)),
      context.queryClient.ensureQueryData(budgetsQuery(id, currentMonthISO(new Date(), tz))),
      context.queryClient.ensureQueryData(loansQuery(id)),
      context.queryClient.ensureQueryData(loanRepaymentsQuery(id)),
      context.queryClient.ensureQueryData(recurrenceRulesQuery(id)),
      context.queryClient.ensureQueryData(upcomingQuery(id)),
      context.queryClient.ensureQueryData(investmentsQuery(id)),
      context.queryClient.ensureQueryData(savingsGoalsQuery(id)),
      context.queryClient.ensureQueryData(goalAllocationsQuery(id)),
      context.queryClient.ensureQueryData(earmarkableQuery(id)),
    ]);
  },
  component: PlanningPage,
});

const OCCURRENCES_PER_MONTH: Record<string, number> = {
  daily: 365 / 12,
  weekly: 52 / 12,
  monthly: 1,
  quarterly: 1 / 3,
  yearly: 1 / 12,
};

function monthlyAmount(
  rule: Pick<RecurrenceRule, "amount_paise" | "frequency" | "interval_count">,
) {
  if (rule.amount_paise === null) return 0;
  const perMonth = OCCURRENCES_PER_MONTH[rule.frequency] ?? 1;
  return Math.round(rule.amount_paise * (perMonth / Math.max(1, rule.interval_count)));
}

function PlanningPage() {
  const { user } = Route.useRouteContext();
  const { openQuickAdd } = useLedgerSheet();
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;
  const { data: rules } = useSuspenseQuery(recurrenceRulesQuery(user.id));
  const { data: loans } = useSuspenseQuery(loansQuery(user.id));

  const active = rules.filter((r) => r.status === "active");
  const incomeRules = active.filter((r) => r.type === "income" && !r.loan_id && !r.investment_id);
  const billRules = active.filter((r) => r.type === "expense" && !r.loan_id && !r.investment_id);
  const loanRules = active.filter((r) => r.loan_id !== null);
  const investmentRules = active.filter((r) => r.investment_id !== null);
  const openLoans = loans.filter((l) => l.status !== "closed");
  const loanIdsWithRule = new Set(rules.filter((r) => r.loan_id !== null).map((r) => r.loan_id));
  const loanFallback = openLoans
    .filter((l) => !loanIdsWithRule.has(l.id) && l.emi_paise !== null)
    .reduce(
      (s, l) =>
        s +
        Math.round(
          (l.emi_paise ?? 0) * ((OCCURRENCES_PER_MONTH[l.emi_frequency ?? "monthly"] ?? 1) || 1),
        ),
      0,
    );
  const expectedIncome = incomeRules.reduce((s, r) => s + monthlyAmount(r), 0);
  const plannedBills = billRules.reduce((s, r) => s + monthlyAmount(r), 0);
  const loanPayments = loanRules.reduce((s, r) => s + monthlyAmount(r), 0) + loanFallback;
  const investments = investmentRules.reduce((s, r) => s + monthlyAmount(r), 0);
  const unallocated = expectedIncome - plannedBills - loanPayments - investments;

  return (
    <>
      <PageHeader title="Planning" description="This month's plan, budgets and savings goals." />
      <section aria-label="Monthly plan">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <PlanCard label="Expected income" value={formatPaise(expectedIncome)}>
            {incomeRules.length === 0 && (
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() =>
                  openQuickAdd({
                    type: "income",
                    repeatMonthly: true,
                    categoryHint: "salary",
                  })
                }
              >
                <Plus className="size-4" /> Set up salary
              </Button>
            )}
          </PlanCard>
          <PlanCard label="Planned bills" value={formatPaise(plannedBills)} />
          <PlanCard label="Loan payments" value={formatPaise(loanPayments)} />
          <PlanCard label="Investments" value={formatPaise(investments)} />
          <PlanCard
            label="Unallocated"
            value={formatPaise(unallocated)}
            tone={unallocated < 0 ? "neg" : "pos"}
          />
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            Estimates from repeating income and bills. Loans and investments are counted once.
            Balances are unchanged.
          </p>
          <div className="flex gap-1">
            <Link
              to="/loans"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              Loans <ArrowRight className="size-3" />
            </Link>
            <Link
              to="/investments"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              Investments <ArrowRight className="size-3" />
            </Link>
            <Link
              to="/reports"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              Reports <ArrowRight className="size-3" />
            </Link>
          </div>
        </div>
      </section>

      <section className="mt-8" aria-label="Budgets">
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">Budgets</h2>
        <BudgetsPanel userId={user.id} tz={tz} />
      </section>

      <section className="mt-8" aria-label="Savings goals">
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">Savings goals</h2>
        <GoalsPanel userId={user.id} tz={tz} />
      </section>
    </>
  );
}

function PlanCard({
  label,
  value,
  tone,
  children,
}: {
  label: string;
  value: string;
  tone?: "neg" | "pos";
  children?: ReactNode;
}) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-1 text-xl font-semibold tabular-nums",
          tone === "neg" && "text-negative",
          tone === "pos" && "text-positive",
        )}
      >
        {value}
      </p>
      {children}
    </div>
  );
}
