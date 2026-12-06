import { createFileRoute, Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { lazy, Suspense, useMemo, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  balancesQuery,
  budgetsRangeQuery,
  categoriesQuery,
  goalAllocationsQuery,
  investmentOperationsQuery,
  investmentsQuery,
  investmentValuationsQuery,
  loanRepaymentsQuery,
  loansQuery,
  preferencesQuery,
  reportTransactionsQuery,
  savingsGoalsQuery,
  upcomingQuery,
} from "@/lib/queries";
import {
  REPORT_PRESETS,
  UNCATEGORISED,
  budgetReport,
  categoryReport,
  investmentFlows,
  matchesFilter,
  monthlyCashFlow,
  repaymentBreakdown,
  reportRange,
  reportTotals,
  shortMonthLabel,
  type ReportFilter,
  type ReportPreset,
} from "@/lib/reports";
import { availableBalance, formatPaise, ledgerNetWorth, totalLiabilities } from "@/lib/money";
import { owedFromBalance, verifiedDifferencePaise, loanKindLabel } from "@/lib/loans";
import { deriveGoal, derivePortfolio, trackedNetWorth } from "@/lib/investments";
import { APP_TIMEZONE, formatDate, formatMonth, todayISO } from "@/lib/dates";
import { occurrenceTitle } from "@/lib/recurrence";
import { cn, sortAccountsWithDefault, sortWithOtherLast } from "@/lib/utils";

const FlowCharts = lazy(() =>
  import("@/components/reports/ReportsCharts").then((m) => ({ default: m.FlowCharts })),
);
const SpendingDonut = lazy(() =>
  import("@/components/reports/ReportsCharts").then((m) => ({ default: m.SpendingDonut })),
);
const BudgetActualChart = lazy(() =>
  import("@/components/reports/ReportsCharts").then((m) => ({ default: m.BudgetActualChart })),
);

export const Route = createFileRoute("/_authenticated/_shell/analytics")({
  head: () => ({
    meta: [
      { title: "Analytics · FinLedger" },
      {
        name: "description",
        content: "Recorded income, spending, budgets, loans, investments and goals for any period.",
      },
      { property: "og:title", content: "Analytics · FinLedger" },
      {
        property: "og:description",
        content: "Recorded income, spending, budgets, loans, investments and goals for any period.",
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
      context.queryClient.ensureQueryData(investmentsQuery(id)),
      context.queryClient.ensureQueryData(investmentOperationsQuery(id)),
      context.queryClient.ensureQueryData(investmentValuationsQuery(id)),
      context.queryClient.ensureQueryData(savingsGoalsQuery(id)),
      context.queryClient.ensureQueryData(goalAllocationsQuery(id)),
      context.queryClient.ensureQueryData(upcomingQuery(id)),
    ];
    const prefs = await prefsPromise;
    const tz = prefs?.timezone ?? APP_TIMEZONE;
    const range = reportRange("this-month", "", "", new Date(), tz);
    const firstMonth = range.months[0] ?? "";
    await Promise.all([
      ...timezoneIndependent,
      context.queryClient.ensureQueryData(reportTransactionsQuery(id, range, tz)),
      context.queryClient.ensureQueryData(budgetsRangeQuery(id, firstMonth, firstMonth)),
    ]);
  },
  component: ReportsPage,
});

const ALL = "__all__";

function ChartFallback({ cards = 1 }: { cards?: 1 | 2 }) {
  return (
    <div className={cn("grid gap-4", cards === 2 && "lg:grid-cols-2")} aria-hidden>
      {Array.from({ length: cards }, (_, i) => (
        <div key={i} className="h-64 animate-pulse rounded-lg border bg-muted/30" />
      ))}
    </div>
  );
}

function Stat({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: number;
  note: string;
  tone?: "neg" | "pos" | undefined;
}) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-1 text-2xl font-semibold tracking-tight tabular-nums",
          tone === "neg" && value > 0 && "text-negative",
          tone === "pos" && value > 0 && "text-positive",
          tone === "pos" && value < 0 && "text-negative",
        )}
      >
        {formatPaise(value)}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-sm font-medium text-muted-foreground">{children}</h2>
      {aside ? <div className="text-xs text-muted-foreground">{aside}</div> : null}
    </div>
  );
}

function ReportsPage() {
  const { user } = Route.useRouteContext();
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;

  const [preset, setPreset] = useState<ReportPreset>("this-month");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("");

  const range = useMemo(
    () => reportRange(preset, fromDate, toDate, new Date(), tz),
    [preset, fromDate, toDate, tz],
  );
  const firstMonth = range.months[0] ?? "";
  const lastMonth = range.months[range.months.length - 1] ?? firstMonth;
  const today = todayISO(new Date(), tz);

  const { data: balances } = useSuspenseQuery(balancesQuery(user.id));
  const { data: categories } = useSuspenseQuery(categoriesQuery(user.id));
  const { data: loans } = useSuspenseQuery(loansQuery(user.id));
  const { data: repayments } = useSuspenseQuery(loanRepaymentsQuery(user.id));
  const { data: holdings } = useSuspenseQuery(investmentsQuery(user.id));
  const { data: invOps } = useSuspenseQuery(investmentOperationsQuery(user.id));
  const { data: invValues } = useSuspenseQuery(investmentValuationsQuery(user.id));
  const { data: goals } = useSuspenseQuery(savingsGoalsQuery(user.id));
  const { data: goalAllocs } = useSuspenseQuery(goalAllocationsQuery(user.id));
  const { data: upcoming } = useSuspenseQuery(upcomingQuery(user.id));

  const { data: rows, isFetching } = useQuery({
    ...reportTransactionsQuery(user.id, range, tz),
    placeholderData: keepPreviousData,
  });
  const { data: budgetRows } = useQuery({
    ...budgetsRangeQuery(user.id, firstMonth, lastMonth),
    placeholderData: keepPreviousData,
  });
  const budgets = budgetRows ?? [];

  const filter: ReportFilter = { accountId, categoryId };
  const activityRows = rows ?? [];
  const totals = reportTotals(activityRows, filter);
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const categoryList = categoryReport(activityRows, filter, categoryNames);
  const flow = monthlyCashFlow(activityRows, range.months, tz, filter);
  const chartPoints = flow.slice(-24).map((p) => ({
    label: shortMonthLabel(p.key, tz),
    income: p.income,
    spending: p.spending,
  }));

  const filtered = categoryId
    ? budgets.filter((b) => b.scope === "overall" || b.category_id === categoryId)
    : budgets;
  const budgetMonths = budgetReport(range.months, filtered, activityRows, tz, filter, categoryNames)
    .filter((m) => m.overall !== null || m.categories.length > 0)
    .slice(-12);
  const budgetChartPoints = budgetMonths.flatMap((m) =>
    m.overall
      ? [{ label: shortMonthLabel(m.monthISO, tz), limit: m.overall.limit, spent: m.overall.spent }]
      : [],
  );

  const repay = repaymentBreakdown(repayments, range.start, range.end);
  const flows = investmentFlows(invOps, range.start, range.end);
  const portfolio = derivePortfolio(holdings, invOps, invValues, balances, today);
  const tracked = trackedNetWorth(balances, holdings, portfolio);
  const openLoans = loans.filter((l) => l.status !== "closed");
  const balanceById = new Map(balances.map((b) => [b.account_id, b]));
  const openGoals = goals
    .filter((g) => g.status === "active" || g.status === "paused")
    .map((g) => deriveGoal(g, goalAllocs, today));
  const goalNames = new Map(goals.map((g) => [g.id, g.name]));

  // Recorded income, refund and expense entry movement per account in the range.
  const accountActivity = new Map<string, number>();
  for (const t of activityRows) {
    if (!matchesFilter(t, filter)) continue;
    for (const entry of t.transaction_entries) {
      const amount = Number(entry.amount_paise);
      accountActivity.set(entry.account_id, (accountActivity.get(entry.account_id) ?? 0) + amount);
    }
  }

  const expectedIncome = upcoming.reduce(
    (s, u) => s + (u.type === "income" && u.amount_paise !== null ? u.amount_paise : 0),
    0,
  );
  const expectedSpending = upcoming.reduce(
    (s, u) => s + (u.type !== "income" && u.amount_paise !== null ? u.amount_paise : 0),
    0,
  );
  const varyingCount = upcoming.filter((u) => u.amount_paise === null).length;
  const filtersActive = Boolean(accountId || categoryId);

  const accountLabel = accountId ? (balanceById.get(accountId)?.name ?? "Account") : "all accounts";
  const categoryLabel = categoryId
    ? categoryId === UNCATEGORISED
      ? "uncategorised"
      : (categoryNames.get(categoryId) ?? "category")
    : "all categories";

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Recorded activity, plans and tracked value for any period, derived from the same ledger."
        actions={
          <Button asChild variant="outline">
            <Link to="/data" search={{ tab: "export" }}>
              <Download className="size-4" /> Export &amp; import
            </Link>
          </Button>
        }
      />

      <section className="rounded-lg border bg-card p-4" aria-label="Report filters">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label className="text-xs">Period</Label>
            <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="Report period">
              {REPORT_PRESETS.map((p) => (
                <Button
                  key={p.value}
                  type="button"
                  size="sm"
                  variant={preset === p.value ? "default" : "outline"}
                  aria-pressed={preset === p.value}
                  onClick={() => {
                    if (p.value === "custom" && !fromDate) {
                      setFromDate(range.fromDate);
                      setToDate(range.toDate);
                    }
                    setPreset(p.value);
                  }}
                >
                  {p.label}
                </Button>
              ))}
            </div>
          </div>
          {preset === "custom" && (
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <Label htmlFor="report-from" className="text-xs">
                  From
                </Label>
                <Input
                  id="report-from"
                  type="date"
                  value={fromDate}
                  max={toDate || undefined}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="mt-1 w-40"
                />
              </div>
              <div>
                <Label htmlFor="report-to" className="text-xs">
                  To
                </Label>
                <Input
                  id="report-to"
                  type="date"
                  value={toDate}
                  min={fromDate || undefined}
                  onChange={(e) => setToDate(e.target.value)}
                  className="mt-1 w-40"
                />
              </div>
            </div>
          )}
          <div>
            <Label className="text-xs">Account</Label>
            <Select
              value={accountId || ALL}
              onValueChange={(v) => setAccountId(v === ALL ? "" : v)}
            >
              <SelectTrigger className="mt-1 w-48" aria-label="Filter by account">
                <SelectValue placeholder="All accounts" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All accounts</SelectItem>
                {sortAccountsWithDefault(
                  balances,
                  prefs?.default_account_id,
                  (b) => b.account_id,
                ).map((b) => (
                  <SelectItem key={b.account_id} value={b.account_id}>
                    {b.name}
                    {b.archived_at ? " (archived)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Category</Label>
            <Select
              value={categoryId || ALL}
              onValueChange={(v) => setCategoryId(v === ALL ? "" : v)}
            >
              <SelectTrigger className="mt-1 w-48" aria-label="Filter by category">
                <SelectValue placeholder="All categories" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All categories</SelectItem>
                <SelectItem value={UNCATEGORISED}>Uncategorised</SelectItem>
                {sortWithOtherLast(categories).map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {filtersActive && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setAccountId("");
                setCategoryId("");
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          {range.label} · {accountLabel} · {categoryLabel}. Filters apply to recorded income,
          expenses, refunds and budgets; balances, loans, investments and goals are current
          snapshots.
        </p>
      </section>

      <section
        className={cn("mt-6", isFetching && "opacity-70 transition-opacity")}
        aria-label="Recorded activity summary"
      >
        <SectionTitle aside={`Income, expenses and refunds in ${range.label}`}>
          Recorded activity
        </SectionTitle>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="Income"
            value={totals.income}
            note={`${totals.counts.income} posted ${totals.counts.income === 1 ? "entry" : "entries"}`}
          />
          <Stat
            label="Expenses"
            value={totals.spending}
            note={
              totals.refunds > 0
                ? `Net of ${formatPaise(totals.refunds)} refunded`
                : "Expenses minus refunds"
            }
          />
          <Stat label="Net cash flow" value={totals.net} note="Income minus expenses" tone="pos" />
          <div className="rounded-lg border bg-card p-4">
            <p className="text-sm text-muted-foreground">Savings rate</p>
            <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
              {totals.savingsRatePct == null ? "—" : `${totals.savingsRatePct.toFixed(1)}%`}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {totals.savingsRatePct == null
                ? "No income recorded in this period"
                : "Share of income not spent"}
            </p>
          </div>
        </div>
      </section>

      <section className="mt-8" aria-label="Cash flow and savings">
        <SectionTitle aside={`Income, spending and savings in ${range.label}`}>
          Cash flow and savings
        </SectionTitle>
        <Suspense fallback={<ChartFallback cards={2} />}>
          <FlowCharts
            points={chartPoints}
            truncated={flow.length > 24 ? { shown: 24, total: flow.length } : null}
          />
        </Suspense>
      </section>

      <section
        className="mt-8 grid gap-4 lg:grid-cols-[minmax(0,460px)_1fr]"
        aria-label="Spending by category"
      >
        <div className="rounded-lg border bg-card p-4">
          <SectionTitle aside={`${categoryList.length} with spending`}>
            Spending by category
          </SectionTitle>
          {categoryList.length === 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              No spending recorded in this period.
            </p>
          ) : (
            <Suspense fallback={<ChartFallback />}>
              <SpendingDonut
                categories={categoryList.map((c) => ({ name: c.name, amount: c.amount }))}
              />
            </Suspense>
          )}
        </div>

        <div className="rounded-lg border bg-card p-4">
          <SectionTitle aside="Top 12 by net spending">Category breakdown</SectionTitle>
          {categoryList.length === 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              No spending recorded in this period.
            </p>
          ) : (
            <ul className="space-y-3">
              {categoryList.slice(0, 12).map((c) => (
                <li key={c.categoryId ?? "none"}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="truncate">{c.name}</span>
                    <span className="shrink-0 tabular-nums">
                      {formatPaise(c.amount)}
                      <span className="ml-2 text-xs text-muted-foreground">
                        {c.sharePct.toFixed(1)}%
                      </span>
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${Math.max(c.sharePct, 2)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Transfers and investment capital are not spending. Refunds are deducted from the
            category they belong to.
          </p>
        </div>
      </section>

      <section className="mt-8" aria-label="Balances and net worth">
        <SectionTitle aside="Current derived balances · not limited to the period">
          Balances and net worth
        </SectionTitle>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="Tracked net worth"
            value={tracked}
            note="Ledger accounts plus investment values at their latest record"
            tone={tracked < 0 ? "neg" : undefined}
          />
          <Stat
            label="Ledger net worth"
            value={ledgerNetWorth(balances)}
            note="All account balances"
          />
          <Stat
            label="Available balance"
            value={availableBalance(balances)}
            note="Bank, cash and wallet accounts"
          />
          <Stat
            label="Total owed"
            value={totalLiabilities(balances)}
            note="Credit cards and loans"
            tone="neg"
          />
        </div>
        {balances.length > 0 && (
          <div className="mt-4 overflow-hidden rounded-lg border bg-card">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
              <span>Account</span>
              <span className="text-right">In {range.label}</span>
              <span className="text-right">Balance now</span>
            </div>
            <ul className="divide-y">
              {balances.map((b) => {
                const movement = accountActivity.get(b.account_id) ?? 0;
                return (
                  <li
                    key={b.account_id}
                    className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {b.name}
                        {b.archived_at && (
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            archived
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">{b.type.replace(/_/g, " ")}</p>
                    </div>
                    <p
                      className={cn(
                        "tabular-nums text-sm",
                        movement > 0 && "text-positive",
                        movement < 0 && "text-negative",
                      )}
                    >
                      {movement > 0 ? "+" : ""}
                      {formatPaise(movement)}
                    </p>
                    <p
                      className={cn(
                        "tabular-nums font-medium",
                        b.balance_paise < 0 && "text-negative",
                      )}
                    >
                      {formatPaise(b.balance_paise)}
                    </p>
                  </li>
                );
              })}
            </ul>
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">
              “In this period” sums recorded income, refunds and expenses on each account.
              Transfers, loan principal and investment capital are excluded here and shown in their
              sections.
            </p>
          </div>
        )}
      </section>

      <section className="mt-8" aria-label="Budget performance">
        <SectionTitle aside="Recorded spending against each month's limit">
          Budget performance
        </SectionTitle>
        {budgetMonths.length === 0 ? (
          <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">
            No budgets set for the months in this period.
          </p>
        ) : (
          <div className="space-y-3">
            <Suspense fallback={<ChartFallback />}>
              <BudgetActualChart months={budgetChartPoints} />
            </Suspense>
            {budgetMonths.map((m) => (
              <div key={m.monthISO} className="rounded-lg border bg-card p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-medium">{formatMonth(m.monthISO, tz)}</h3>
                  {m.overall && (
                    <span
                      className={cn(
                        "text-xs",
                        m.overall.progress.state === "over"
                          ? "text-negative"
                          : m.overall.progress.state === "near"
                            ? "text-amber-600"
                            : "text-muted-foreground",
                      )}
                    >
                      Overall {formatPaise(m.overall.spent)} of {formatPaise(m.overall.limit)}
                    </span>
                  )}
                </div>
                {m.overall && (
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full rounded-full",
                        m.overall.progress.state === "over"
                          ? "bg-negative"
                          : m.overall.progress.state === "near"
                            ? "bg-amber-500"
                            : "bg-primary",
                      )}
                      style={{
                        width: `${Math.min(Math.max(m.overall.progress.pct ?? 0, 0), 100)}%`,
                      }}
                    />
                  </div>
                )}
                {m.categories.length > 0 && (
                  <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                    {m.categories.map((c) => (
                      <li key={c.budget.id} className="text-sm">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate">{c.name}</span>
                          <span
                            className={cn(
                              "shrink-0 tabular-nums",
                              c.progress.state === "over"
                                ? "text-negative"
                                : "text-muted-foreground",
                            )}
                          >
                            {formatPaise(c.spent)} / {formatPaise(c.budget.amount_paise)}
                          </span>
                        </div>
                        <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className={cn(
                              "h-full rounded-full",
                              c.progress.state === "over"
                                ? "bg-negative"
                                : c.progress.state === "near"
                                  ? "bg-amber-500"
                                  : "bg-primary",
                            )}
                            style={{ width: `${Math.min(Math.max(c.progress.pct ?? 0, 0), 100)}%` }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="mt-8" aria-label="Loans">
        <SectionTitle aside="Owed is derived from the ledger">Loans</SectionTitle>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-lg border bg-card p-4">
            <h3 className="text-sm font-medium">Open loans</h3>
            {openLoans.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">No open loans.</p>
            ) : (
              <ul className="mt-2 divide-y">
                {openLoans.map((loan) => {
                  const balance = balanceById.get(loan.account_id);
                  const owed = owedFromBalance(balance?.balance_paise ?? 0);
                  const diff = verifiedDifferencePaise(owed, loan.lender_outstanding_paise);
                  return (
                    <li key={loan.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 py-2">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{loan.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {loanKindLabel(loan.kind)}
                          {loan.lender ? ` · ${loan.lender}` : ""} · derived outstanding
                        </p>
                        {diff !== null && Math.abs(diff) > 0 && (
                          <p className="text-xs text-amber-600">
                            {diff > 0
                              ? `Derived is ${formatPaise(diff)} above your verified outstanding`
                              : `Your verified outstanding is ${formatPaise(-diff)} above derived`}
                          </p>
                        )}
                      </div>
                      <p className="tabular-nums font-medium text-negative">{formatPaise(owed)}</p>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              Derived outstanding comes from posted repayments. The lender's figure is shown only
              when you have recorded and verified it.
            </p>
          </div>
          <div className="rounded-lg border bg-card p-4">
            <h3 className="text-sm font-medium">Repayments in {range.label}</h3>
            {repay.count === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">
                No repayments paid in this period.
              </p>
            ) : (
              <>
                <p className="mt-1 text-lg font-semibold tabular-nums">
                  {formatPaise(repay.amount)}
                </p>
                <ul className="mt-2 space-y-1 text-sm">
                  <SplitRow label="Principal (transfer)" value={repay.principal} />
                  <SplitRow label="Interest (recorded expense)" value={repay.interest} />
                  <SplitRow label="Fees (recorded expense)" value={repay.fee} />
                  {repay.pendingCount > 0 && (
                    <SplitRow
                      label={`Unallocated pending · ${repay.pendingCount} ${
                        repay.pendingCount === 1 ? "repayment" : "repayments"
                      }`}
                      value={repay.pending}
                      pending
                    />
                  )}
                </ul>
                <p className="mt-2 text-xs text-muted-foreground">
                  Principal reduces what you owe and is not spending. Interest and fees are recorded
                  expenses and already appear in the totals above.
                </p>
              </>
            )}
          </div>
        </div>
      </section>

      <section className="mt-8" aria-label="Investments">
        <SectionTitle aside="Capital movements, never income or expense">Investments</SectionTitle>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="Tracked value"
            value={portfolio.totals.trackedPaise}
            note={
              portfolio.totals.missingCount > 0
                ? `${portfolio.totals.missingCount} holding(s) without a valuation; recorded capital shown`
                : "Latest recorded values"
            }
          />
          <Stat
            label="Cost remaining"
            value={portfolio.totals.costRemainingPaise}
            note="Capital still invested at weighted average cost"
          />
          <Stat
            label="Contributions in period"
            value={flows.contributions}
            note={`${flows.contributionCount} posted movement(s)`}
          />
          <Stat
            label="Redemptions in period"
            value={flows.redemptions}
            note={`${flows.redemptionCount} posted movement(s)`}
          />
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          {portfolio.totals.staleCount > 0
            ? `${portfolio.totals.staleCount} valuation(s) are older than 45 days and shown as recorded, not refreshed. `
            : ""}
          {flows.voidCount > 0 ? `${flows.voidCount} voided movement(s) excluded. ` : ""}
          Realised and unrealised returns are estimates from recorded operations and valuations;
          they are not tax statements.
        </p>
      </section>

      <section className="mt-8" aria-label="Savings goals">
        <SectionTitle aside="Amounts funded are earmarks, not separate assets">
          Savings goals
        </SectionTitle>
        {openGoals.length === 0 ? (
          <p className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">
            No active savings goals.
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {openGoals.map((g) => (
              <li key={g.goal.id} className="rounded-lg border bg-card p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="truncate font-medium">{goalNames.get(g.goal.id) ?? "Goal"}</p>
                  <span className="text-xs text-muted-foreground">
                    {Math.round(g.progressPct)}%
                  </span>
                </div>
                <p className="mt-1 text-sm tabular-nums">
                  {formatPaise(g.fundedPaise)} of {formatPaise(g.goal.target_paise)}
                </p>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${Math.max(g.progressPct, 2)}%` }}
                  />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {g.goal.target_date
                    ? `${formatDate(g.goal.target_date, tz)} target`
                    : "No target date"}
                  {g.requiredMonthlyPaise !== null
                    ? ` · ${formatPaise(g.requiredMonthlyPaise)}/month needed`
                    : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-8" aria-label="Expected recurring activity">
        <SectionTitle aside="Expected · excluded from every recorded figure above">
          Recurring activity ahead
        </SectionTitle>
        <div className="rounded-lg border bg-card p-4">
          {upcoming.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing scheduled. Recurring income and expenses appear here once their rule is
              active.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span>
                  Expected spending{" "}
                  <strong className="tabular-nums">{formatPaise(expectedSpending)}</strong>
                </span>
                <span>
                  Expected income{" "}
                  <strong className="tabular-nums">{formatPaise(expectedIncome)}</strong>
                </span>
                <span className="text-muted-foreground">
                  {upcoming.length} scheduled item{upcoming.length === 1 ? "" : "s"}
                  {varyingCount > 0 ? ` · ${varyingCount} with a variable amount` : ""}
                </span>
              </div>
              <ul className="mt-3 divide-y">
                {upcoming.slice(0, 5).map((u) => (
                  <li
                    key={u.occurrence_id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm">{occurrenceTitle(u)}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatDate(u.scheduled_date ?? u.local_date, tz)} ·{" "}
                        {u.type === "income" ? "Income" : "Expense"}
                        {u.account_name ? ` · ${u.account_name}` : ""}
                      </p>
                    </div>
                    <p className="tabular-nums text-sm">
                      {u.amount_paise !== null ? formatPaise(u.amount_paise) : "Varies"}
                    </p>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted-foreground">
                Scheduled items affect balances only after they are posted.
              </p>
            </>
          )}
        </div>
      </section>
    </>
  );
}

function SplitRow({ label, value, pending }: { label: string; value: number; pending?: boolean }) {
  return (
    <li className="flex items-baseline justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("tabular-nums", pending && "text-amber-600")}>{formatPaise(value)}</span>
    </li>
  );
}
