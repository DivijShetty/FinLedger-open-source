import { createFileRoute, Link, redirect, stripSearchParams } from "@tanstack/react-router";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { z } from "zod";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { useLedgerSheet } from "@/components/ledger/LedgerSheetContext";
import { BudgetsPanel } from "@/components/planning/BudgetsPanel";
import { GoalsPanel } from "@/components/planning/GoalsPanel";
import { APP_TIMEZONE, currentMonthISO, formatMonth, shiftMonthISO } from "@/lib/dates";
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

type PlanningSearch = z.infer<typeof searchSchema>;

export const Route = createFileRoute("/_authenticated/_shell/planning")({
  validateSearch: (search: Record<string, unknown>): PlanningSearch =>
    searchSchema.parse({
      tab: typeof search["tab"] === "string" && search["tab"] ? search["tab"] : undefined,
    }),
  search: {
    middlewares: [stripSearchParams<PlanningSearch>({ tab: undefined })],
  },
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
    const prefsPromise = context.queryClient.ensureQueryData(preferencesQuery(id));
    const timezoneIndependent = [
      context.queryClient.ensureQueryData(balancesQuery(id)),
      context.queryClient.ensureQueryData(categoriesQuery(id)),
      context.queryClient.ensureQueryData(loansQuery(id)),
      context.queryClient.ensureQueryData(loanRepaymentsQuery(id)),
      context.queryClient.ensureQueryData(recurrenceRulesQuery(id)),
      context.queryClient.ensureQueryData(upcomingQuery(id)),
      context.queryClient.ensureQueryData(investmentsQuery(id)),
      context.queryClient.ensureQueryData(savingsGoalsQuery(id)),
      context.queryClient.ensureQueryData(goalAllocationsQuery(id)),
      context.queryClient.ensureQueryData(earmarkableQuery(id)),
    ];
    const prefs = await prefsPromise;
    const tz = prefs?.timezone ?? APP_TIMEZONE;
    await Promise.all([
      ...timezoneIndependent,
      context.queryClient.ensureQueryData(budgetsQuery(id, currentMonthISO(new Date(), tz))),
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
  const thisMonth = currentMonthISO(new Date(), tz);
  const [month, setMonth] = useState(thisMonth);
  const [openOverallNonce, setOpenOverallNonce] = useState(0);
  const { data: rules } = useSuspenseQuery(recurrenceRulesQuery(user.id));
  const { data: loans } = useSuspenseQuery(loansQuery(user.id));
  const { data: monthBudgets = [] } = useQuery(budgetsQuery(user.id, month));

  const monthStart = `${month}-01`;
  const nextMonthStart = `${shiftMonthISO(month, 1)}-01`;
  const active = rules.filter(
    (r) =>
      r.status === "active" &&
      r.start_date < nextMonthStart &&
      (r.end_date === null || r.end_date >= monthStart),
  );
  const incomeRules = active.filter((r) => r.type === "income" && !r.loan_id && !r.investment_id);
  const billRules = active.filter((r) => r.type === "expense" && !r.loan_id && !r.investment_id);
  const loanRules = active.filter((r) => r.loan_id !== null);
  const investmentRules = active.filter((r) => r.investment_id !== null);
  const openLoans = loans.filter((l) => l.status !== "closed");
  const loanIdsWithRule = new Set(rules.filter((r) => r.loan_id !== null).map((r) => r.loan_id));
  const loanFallback = openLoans
    .filter((l) => !loanIdsWithRule.has(l.id) && l.emi_paise !== null)
    .filter((l) => (l.repayment_start_date ?? l.opening_date) < nextMonthStart)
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

  const overallBudget = monthBudgets.find((b) => b.scope === "overall") ?? null;
  const plannedLiving = overallBudget ? overallBudget.amount_paise : plannedBills;
  const unallocated = expectedIncome - plannedLiving - loanPayments - investments;

  const unpricedOutsideBudget = active.filter(
    (r) => r.amount_paise === null && (r.loan_id !== null || r.investment_id !== null),
  ).length;
  const unpricedBills = billRules.filter((r) => r.amount_paise === null).length;
  const unpricedCount = unpricedOutsideBudget + (overallBudget ? 0 : unpricedBills);

  const rulesSearch = {
    page: 1,
    sort: "recent" as const,
    tab: "rules" as const,
    q: "",
    from: "",
    to: "",
    account: "",
    category: "",
    type: "",
    txn: "",
  };

  return (
    <>
      <PageHeader
        title="Planning"
        description="Plan each month, track budgets and set money aside for goals."
        actions={
          <div className="flex items-center gap-1">
            <Button
              size="icon"
              variant="outline"
              aria-label="Previous month"
              onClick={() => setMonth(shiftMonthISO(month, -1))}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <p className="min-w-[8.5rem] text-center text-sm font-medium capitalize">
              {formatMonth(month, tz)}
            </p>
            <Button
              size="icon"
              variant="outline"
              aria-label="Next month"
              onClick={() => setMonth(shiftMonthISO(month, 1))}
            >
              <ChevronRight className="size-4" />
            </Button>
            {month !== thisMonth && (
              <Button size="sm" variant="ghost" onClick={() => setMonth(thisMonth)}>
                This month
              </Button>
            )}
          </div>
        }
      />

      <section aria-label="Monthly plan">
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">Monthly plan</h2>
        <div className="rounded-xl border bg-card">
          <div className="border-b px-4 py-2.5">
            <p className="text-sm font-medium">{formatMonth(month, tz)}</p>
            <p className="text-xs text-muted-foreground">
              Planned amounts only — they don't change account balances.
            </p>
          </div>
          <div className="divide-y">
            <PlanRow
              label="Expected income"
              value={formatPaise(expectedIncome)}
              detail={
                incomeRules.length === 0
                  ? "No repeating income set up"
                  : `${incomeRules.length} repeating ${incomeRules.length === 1 ? "income" : "incomes"}`
              }
              action={
                incomeRules.length === 0 ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      openQuickAdd({
                        type: "income",
                        repeatMonthly: true,
                        categoryHint: "salary",
                      })
                    }
                  >
                    <Plus className="size-3.5" /> Set up salary
                  </Button>
                ) : (
                  <Link
                    to="/transactions"
                    search={rulesSearch}
                    className="text-xs text-primary hover:underline"
                  >
                    Manage
                  </Link>
                )
              }
            />
            <PlanRow
              label="Planned living expenses"
              value={formatPaise(plannedLiving)}
              detail={
                overallBudget
                  ? `Overall budget · ${overallBudget.name}`
                  : plannedBills > 0
                    ? `Estimated from ${billRules.length} repeating ${billRules.length === 1 ? "bill" : "bills"}`
                    : "No budget or repeating bills this month"
              }
              action={
                <Button size="sm" variant="ghost" onClick={() => setOpenOverallNonce((n) => n + 1)}>
                  {overallBudget ? "Edit budget" : "Set budget"}
                </Button>
              }
            />
            <PlanRow
              label="Loan payments"
              value={formatPaise(loanPayments)}
              detail={
                loanPayments > 0
                  ? "EMI estimates from loans and repeating payments"
                  : "Nothing planned this month"
              }
              action={
                openLoans.length > 0 ? (
                  <Link to="/loans" className="text-xs text-primary hover:underline">
                    Manage
                  </Link>
                ) : undefined
              }
            />
            <PlanRow
              label="Investment contributions"
              value={formatPaise(investments)}
              detail={
                investmentRules.length === 0
                  ? "No repeating investments this month"
                  : `${investmentRules.length} repeating ${investmentRules.length === 1 ? "contribution" : "contributions"}`
              }
              action={
                <Link to="/investments" className="text-xs text-primary hover:underline">
                  Manage
                </Link>
              }
            />
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-t bg-muted/40 px-4 py-3">
            <div>
              <p className="text-sm font-medium">Left to allocate</p>
              <p className="text-xs text-muted-foreground">
                Expected income minus the amounts above.
              </p>
            </div>
            <p
              className={cn(
                "text-base font-semibold tabular-nums",
                unallocated < 0 && "text-negative",
              )}
            >
              {formatPaise(unallocated)}
            </p>
          </div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Living expenses use this month's overall budget when one is set, otherwise they are
          estimated from repeating bills; category limits never add to this figure.
          {unpricedCount > 0 &&
            ` ${unpricedCount} repeating ${unpricedCount === 1 ? "item has" : "items have"} no fixed amount and ${unpricedCount === 1 ? "isn't" : "aren't"} included.`}
        </p>
      </section>

      <section className="mt-8" aria-label="Budgets">
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">
          Budgets · {formatMonth(month, tz)}
        </h2>
        <BudgetsPanel userId={user.id} tz={tz} month={month} openOverallNonce={openOverallNonce} />
      </section>

      <section className="mt-8" aria-label="Savings goals">
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">Savings goals</h2>
        <GoalsPanel userId={user.id} tz={tz} />
      </section>
    </>
  );
}

function PlanRow({
  label,
  value,
  detail,
  action,
}: {
  label: string;
  value: string;
  detail: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5">
      <div className="min-w-0">
        <p className="text-sm">{label}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      <div className="ml-auto flex items-center gap-2">
        <p className="text-sm font-medium tabular-nums">{value}</p>
        {action}
      </div>
    </div>
  );
}
