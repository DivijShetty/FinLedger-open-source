import { createFileRoute, Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Plus } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { useLedgerSheet } from "@/components/ledger/LedgerSheetContext";
import {
  activityQuery,
  balancesQuery,
  budgetsQuery,
  goalAllocationsQuery,
  investmentOperationsQuery,
  investmentsQuery,
  investmentValuationsQuery,
  loansQuery,
  preferencesQuery,
  recentTransactionsQuery,
  savingsGoalsQuery,
  trendQuery,
  upcomingQuery,
  type RecurringUpcoming,
  type TxnRow,
} from "@/lib/queries";
import { formatPaise, availableBalance, totalLiabilities } from "@/lib/money";
import { budgetProgress, owedFromBalance } from "@/lib/loans";
import { accountTypeLabel } from "@/lib/accounts";
import { isDue, occurrenceTitle } from "@/lib/recurrence";
import { deriveGoal, derivePortfolio, trackedNetWorth } from "@/lib/investments";
import {
  ACTIVITY_PERIODS,
  APP_TIMEZONE,
  currentMonthISO,
  formatDate,
  todayISO,
  type ActivityPeriod,
} from "@/lib/dates";
import { displayAmount } from "@/lib/ledger";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/_shell/dashboard")({
  head: () => ({
    meta: [
      { title: "Overview · FinLedger" },
      { name: "description", content: "Your recorded activity and scheduled items at a glance." },
      { property: "og:title", content: "Overview · FinLedger" },
      {
        property: "og:description",
        content: "Your recorded activity and scheduled items at a glance.",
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
      context.queryClient.ensureQueryData(activityQuery(id, "this-month", tz)),
      context.queryClient.ensureQueryData(trendQuery(id, tz)),
      context.queryClient.ensureQueryData(recentTransactionsQuery(id)),
      context.queryClient.ensureQueryData(upcomingQuery(id)),
      context.queryClient.ensureQueryData(budgetsQuery(id, currentMonthISO(new Date(), tz))),
      context.queryClient.ensureQueryData(loansQuery(id)),
      context.queryClient.ensureQueryData(investmentsQuery(id)),
      context.queryClient.ensureQueryData(investmentOperationsQuery(id)),
      context.queryClient.ensureQueryData(investmentValuationsQuery(id)),
      context.queryClient.ensureQueryData(savingsGoalsQuery(id)),
      context.queryClient.ensureQueryData(goalAllocationsQuery(id)),
    ]);
  },
  component: Dashboard,
});

const TYPE_LABEL: Record<string, string> = {
  expense: "Expense",
  income: "Income",
  transfer: "Transfer",
  refund: "Refund",
  adjustment: "Adjustment",
  opening_balance: "Opening balance",
  loan_repayment: "Loan repayment",
  loan_payment_pending: "Loan payment",
  investment_contribution: "Investment",
  investment_withdrawal: "Withdrawal",
};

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
    <div className="rounded-xl border bg-card p-5">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-1 text-2xl font-semibold tabular-nums",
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

const txSearch = (txn = "") => ({
  page: 1,
  tab: "all" as const,
  q: "",
  from: "",
  to: "",
  account: "",
  category: "",
  type: "",
  txn,
});

/** Compact rupees for chart axes: 950, 12k, 1.5L. */
function inrTick(value: number): string {
  if (Math.abs(value) >= 100000)
    return `${(value / 100000).toFixed(Number.isInteger(value / 100000) ? 0 : 1)}L`;
  if (Math.abs(value) >= 1000) return `${Math.round(value / 1000)}k`;
  return String(value);
}

function Dashboard() {
  const { user } = Route.useRouteContext();
  const { openQuickAdd } = useLedgerSheet();
  const [period, setPeriod] = useState<ActivityPeriod>("this-month");
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;
  const { data: rows } = useSuspenseQuery(balancesQuery(user.id));
  const { data: activity, isFetching } = useQuery({
    ...activityQuery(user.id, period, tz),
    placeholderData: keepPreviousData,
  });
  const { data: trend } = useSuspenseQuery(trendQuery(user.id, tz));
  const { data: recent } = useSuspenseQuery(recentTransactionsQuery(user.id));
  const { data: upcoming } = useSuspenseQuery(upcomingQuery(user.id));
  const { data: budgets } = useSuspenseQuery(
    budgetsQuery(user.id, currentMonthISO(new Date(), tz)),
  );
  const { data: loans } = useSuspenseQuery(loansQuery(user.id));
  const { data: holdings } = useSuspenseQuery(investmentsQuery(user.id));
  const { data: invOps } = useSuspenseQuery(investmentOperationsQuery(user.id));
  const { data: invValues } = useSuspenseQuery(investmentValuationsQuery(user.id));
  const { data: goals } = useSuspenseQuery(savingsGoalsQuery(user.id));
  const { data: goalAllocs } = useSuspenseQuery(goalAllocationsQuery(user.id));
  const { data: thisMonth } = useSuspenseQuery(activityQuery(user.id, "this-month", tz));

  const overallBudget = budgets.find((b) => b.scope === "overall") ?? null;
  const categoryBudgetCount = budgets.filter((b) => b.scope === "category").length;
  const openLoans = loans.filter((l) => l.status !== "closed");
  const loanAccountIds = new Set(openLoans.map((l) => l.account_id));
  const totalLoanOwed = rows
    .filter((r) => loanAccountIds.has(r.account_id))
    .reduce((s, r) => s + owedFromBalance(r.balance_paise), 0);
  const nextLoanEmi = upcoming.find((u) => u.loan_id !== null) ?? null;
  const overallProgress = overallBudget
    ? budgetProgress(thisMonth.spending, overallBudget.amount_paise)
    : null;

  const today = todayISO(new Date(), tz);
  const portfolio = derivePortfolio(holdings, invOps, invValues, rows, today);
  const openGoals = goals
    .filter((g) => g.status === "active" || g.status === "paused")
    .map((g) => deriveGoal(g, goalAllocs, today));
  const earmarked = openGoals.reduce((s, d) => s + d.fundedPaise, 0);
  const tracked = trackedNetWorth(rows, holdings, portfolio);
  const overdue = upcoming.filter((r) => (r.due_at ? isDue(r.due_at) : false));
  const chart = trend.map((p) => ({
    label: p.label,
    income: p.income / 100,
    spending: p.spending / 100,
  }));
  const spendTotal = activity?.byCategory.reduce((s, c) => s + c.amount, 0) ?? 0;
  const topCategories = (activity?.byCategory ?? []).slice(0, 6);

  return (
    <>
      <PageHeader
        title="Overview"
        description="Recorded activity and scheduled items at a glance."
        actions={
          <Button onClick={openQuickAdd}>
            <Plus className="size-4" /> Add
          </Button>
        }
      />

      <section aria-label="Balances">
        <div className="grid gap-4 sm:grid-cols-3">
          <Stat
            label="Tracked balance"
            value={tracked}
            note="Accounts plus investments at recorded value, including amounts owed"
            tone={tracked < 0 ? "neg" : undefined}
          />
          <Stat
            label="Available balance"
            value={availableBalance(rows)}
            note="Bank, cash and wallet accounts"
          />
          <Stat
            label="Total owed"
            value={totalLiabilities(rows)}
            note="Credit cards and loans"
            tone="neg"
          />
        </div>
      </section>

      <section className="mt-8" aria-label="Planning summaries">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-medium text-muted-foreground">Planning</h2>
          <Link
            to="/planning"
            search={{ tab: "budgets" }}
            className="text-sm text-primary hover:underline"
          >
            Open planning
          </Link>
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <Link
            to="/planning"
            search={{ tab: "budgets" }}
            className="rounded-xl border bg-card p-4 hover:bg-muted/40"
          >
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm text-muted-foreground">This month's budget</p>
              <span className="text-xs text-muted-foreground">
                {categoryBudgetCount} categor{categoryBudgetCount === 1 ? "y" : "ies"}
              </span>
            </div>
            {overallBudget && overallProgress ? (
              <>
                <p className="mt-1 text-lg font-semibold tabular-nums">
                  {formatPaise(thisMonth.spending)} of {formatPaise(overallBudget.amount_paise)}
                </p>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn(
                      "h-full rounded-full",
                      overallProgress.state === "over"
                        ? "bg-negative"
                        : overallProgress.state === "near"
                          ? "bg-amber-500"
                          : "bg-primary",
                    )}
                    style={{ width: `${Math.min(Math.max(overallProgress.pct ?? 0, 0), 100)}%` }}
                  />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {overallProgress.state === "over"
                    ? `${formatPaise(-(overallProgress.remainingPaise ?? 0))} over the limit`
                    : `${formatPaise(overallProgress.remainingPaise ?? 0)} left · ${
                        overallProgress.state === "near" ? "approaching" : "on track"
                      }`}
                </p>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">
                No overall budget for this month. Set a monthly limit to track spending.
              </p>
            )}
          </Link>
          <Link
            to="/planning"
            search={{ tab: "loans" }}
            className="rounded-xl border bg-card p-4 hover:bg-muted/40"
          >
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm text-muted-foreground">Loans</p>
              <span className="text-xs text-muted-foreground">{openLoans.length} open</span>
            </div>
            {openLoans.length > 0 ? (
              <>
                <p className="mt-1 text-lg font-semibold tabular-nums">
                  {formatPaise(totalLoanOwed)} owed
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {nextLoanEmi
                    ? `Next ${formatPaise(nextLoanEmi.amount_paise ?? 0)} on ${formatDate(
                        nextLoanEmi.scheduled_date ?? nextLoanEmi.local_date,
                        tz,
                      )} · ${nextLoanEmi.loan_name ?? "Loan"}`
                    : "No upcoming installment. Add a repayment schedule."}
                </p>
              </>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">
                No loans recorded. Track outstanding balances, rates and repayments in one place.
              </p>
            )}
          </Link>
          <div className="rounded-xl border bg-card p-4">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm text-muted-foreground">Investments &amp; goals</p>
              <span className="text-xs text-muted-foreground">
                {holdings.length} holding{holdings.length === 1 ? "" : "s"}
              </span>
            </div>
            <p className="mt-1 text-lg font-semibold tabular-nums">
              {formatPaise(portfolio.totals.trackedPaise)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {portfolio.totals.missingCount > 0
                ? `${portfolio.totals.missingCount} without a value · showing recorded capital`
                : portfolio.totals.staleCount > 0
                  ? `${portfolio.totals.staleCount} value${portfolio.totals.staleCount === 1 ? "" : "s"} need updating`
                  : "At your recorded values"}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              {openGoals.length > 0
                ? `${openGoals.length} goal${openGoals.length === 1 ? "" : "s"} · ${formatPaise(
                    earmarked,
                  )} earmarked`
                : "No savings goals yet"}
            </p>
            <div className="mt-2 flex gap-3 text-xs">
              <Link
                to="/planning"
                search={{ tab: "investments" }}
                className="text-primary hover:underline"
              >
                Investments
              </Link>
              <Link
                to="/planning"
                search={{ tab: "goals" }}
                className="text-primary hover:underline"
              >
                Goals
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className="mt-8" aria-label="Recorded activity">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">Recorded activity</h2>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Activity period">
            {ACTIVITY_PERIODS.map((p) => (
              <Button
                key={p.value}
                type="button"
                size="sm"
                variant={period === p.value ? "default" : "outline"}
                aria-pressed={period === p.value}
                onClick={() => setPeriod(p.value)}
              >
                {p.label}
              </Button>
            ))}
          </div>
        </div>
        <div
          className={cn(
            "grid grid-cols-2 gap-4 lg:grid-cols-4",
            isFetching && "opacity-70 transition-opacity",
          )}
        >
          <Stat
            label="Income"
            value={activity?.income ?? 0}
            note={`Posted in ${activity?.label ?? "…"}`}
          />
          <Stat label="Expenses" value={activity?.spending ?? 0} note="Expenses minus refunds" />
          <Stat
            label="Net cash flow"
            value={activity?.net ?? 0}
            note="Income minus expenses"
            tone="pos"
          />
          <div className="rounded-xl border bg-card p-5">
            <p className="text-sm text-muted-foreground">Savings rate</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {activity?.savingsRatePct == null ? "—" : `${activity.savingsRatePct.toFixed(1)}%`}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {activity?.savingsRatePct == null
                ? "No income recorded in this period"
                : "Share of income not spent"}
            </p>
          </div>
        </div>
      </section>

      <section className="mt-8 grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border bg-card p-4" aria-label="Income versus expenses">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium text-muted-foreground">Income vs expenses</h2>
            <span className="text-xs text-muted-foreground">Last 6 months</span>
          </div>
          <div className="mt-4 h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
                <YAxis
                  tickFormatter={inrTick}
                  tickLine={false}
                  axisLine={false}
                  width={44}
                  fontSize={12}
                />
                <Tooltip
                  formatter={(value) => formatPaise(Math.round(Number(value) * 100))}
                  labelFormatter={(label) => String(label)}
                />
                <Legend height={28} />
                <Bar dataKey="income" name="Income" fill="var(--positive)" radius={[4, 4, 0, 0]} />
                <Bar
                  dataKey="spending"
                  name="Expenses"
                  fill="var(--negative)"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border bg-card p-4" aria-label="Spending by category">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium text-muted-foreground">Spending by category</h2>
            <span className="text-xs text-muted-foreground">{activity?.label ?? ""}</span>
          </div>
          {topCategories.length === 0 ? (
            <p className="mt-4 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              No spending recorded in this period.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {topCategories.map((c) => {
                const pct = spendTotal > 0 ? (c.amount * 100) / spendTotal : 0;
                return (
                  <li key={c.category_id ?? "none"}>
                    <div className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="truncate">{c.name}</span>
                      <span className="shrink-0 tabular-nums">{formatPaise(c.amount)}</span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: `${Math.max(pct, 2)}%` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <section className="mt-8" aria-label="Recent transactions">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-medium text-muted-foreground">Recent transactions</h2>
          <Link
            to="/transactions"
            search={txSearch()}
            className="text-sm text-primary hover:underline"
          >
            View all
          </Link>
        </div>
        {recent.length === 0 ? (
          <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
            No transactions yet. Use Add to record one.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {recent.map((t) => (
              <RecentRow key={t.id} t={t} tz={tz} />
            ))}
          </ul>
        )}
      </section>

      <section className="mt-8" aria-label="Upcoming recurring items">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-muted-foreground">Upcoming</h2>
            {overdue.length > 0 && (
              <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">
                {overdue.length} overdue
              </span>
            )}
          </div>
          <Link
            to="/transactions"
            search={{ ...txSearch(), tab: "upcoming" }}
            className="text-sm text-primary hover:underline"
          >
            View all
          </Link>
        </div>
        {upcoming.length === 0 ? (
          <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
            Nothing scheduled. Turn on Repeat while recording an income or expense.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {upcoming.slice(0, 5).map((r) => (
              <UpcomingRow key={r.occurrence_id} row={r} tz={tz} />
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          Scheduled items are expected activity. They do not affect balances until they are posted.
        </p>
      </section>

      <section className="mt-8" aria-label="Accounts">
        <h2 className="mb-3 text-sm font-medium text-muted-foreground">Accounts</h2>
        {rows.length === 0 ? (
          <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
            No accounts yet.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {rows.map((r) => (
              <li
                key={r.account_id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {r.name}
                    {r.archived_at && (
                      <span className="ml-2 text-xs font-normal text-muted-foreground">
                        archived
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">{accountTypeLabel(r.type)}</p>
                </div>
                <p
                  className={cn("tabular-nums font-medium", r.balance_paise < 0 && "text-negative")}
                >
                  {formatPaise(r.balance_paise)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function RecentRow({ t, tz }: { t: TxnRow; tz: string }) {
  const entries = t.transaction_entries.map((e) => ({
    ...e,
    amount_paise: Number(e.amount_paise),
  }));
  const amount = displayAmount(t.type, entries);
  const sign = entries.length === 2 ? 0 : Math.sign(entries[0]?.amount_paise ?? 0);
  const voided = t.status === "void";
  const title = t.merchant || t.description || t.categories?.name || TYPE_LABEL[t.type] || t.type;
  return (
    <li>
      <Link
        to="/transactions"
        search={txSearch(t.id)}
        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 hover:bg-muted/50"
      >
        <div className="min-w-0">
          <p className={cn("truncate font-medium", voided && "text-muted-foreground line-through")}>
            {title}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {formatDate(t.occurred_at, tz)} · {TYPE_LABEL[t.type] ?? t.type}
            {t.source === "recurring" ? " · Recurring" : ""}
          </p>
        </div>
        <div className="text-right">
          <p
            className={cn(
              "tabular-nums font-medium",
              voided ? "text-muted-foreground line-through" : sign > 0 ? "text-positive" : "",
            )}
          >
            {sign > 0 ? "+" : sign < 0 ? "−" : ""}
            {formatPaise(amount)}
          </p>
          {voided && (
            <span className="text-xs font-medium uppercase text-muted-foreground">Voided</span>
          )}
        </div>
      </Link>
    </li>
  );
}

function UpcomingRow({ row, tz }: { row: RecurringUpcoming; tz: string }) {
  const date = row.scheduled_date ?? row.local_date;
  const overdue = row.due_at ? isDue(row.due_at) : false;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="truncate font-medium">
          {occurrenceTitle(row)}
          {row.auto_post && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">Automatic</span>
          )}
          {overdue && <span className="ml-2 text-xs font-semibold text-negative">Overdue</span>}
          {row.last_error && (
            <span className="ml-2 text-xs font-medium text-destructive">Posting failed</span>
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {formatDate(date, tz)} · {row.type === "income" ? "Income" : "Expense"}
          {row.account_name ? ` · ${row.account_name}` : ""}
        </p>
      </div>
      <p className={cn("tabular-nums font-medium", row.type === "income" && "text-positive")}>
        {row.amount_paise !== null ? formatPaise(row.amount_paise) : "Varies"}
      </p>
    </li>
  );
}
