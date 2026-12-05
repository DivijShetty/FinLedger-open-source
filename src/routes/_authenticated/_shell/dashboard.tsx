import { createFileRoute, Link } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { useLedgerSheet } from "@/components/ledger/LedgerSheetContext";
import {
  activityQuery,
  balancesQuery,
  budgetsQuery,
  loansQuery,
  preferencesQuery,
  recentTransactionsQuery,
  recurrenceRulesQuery,
  upcomingQuery,
  type RecurringUpcoming,
  type TxnRow,
} from "@/lib/queries";
import { availableBalance, formatPaise, totalLiabilities } from "@/lib/money";
import { budgetProgress, owedFromBalance } from "@/lib/loans";
import { isDue, occurrenceTitle } from "@/lib/recurrence";
import { APP_TIMEZONE, currentMonthISO, formatDate } from "@/lib/dates";
import { displayAmount } from "@/lib/ledger";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/_shell/dashboard")({
  head: () => ({
    meta: [
      { title: "Home · FinLedger" },
      { name: "description", content: "Your balance, monthly activity and upcoming payments." },
      { property: "og:title", content: "Home · FinLedger" },
      {
        property: "og:description",
        content: "Your balance, monthly activity and upcoming payments.",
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
      context.queryClient.ensureQueryData(recentTransactionsQuery(id)),
      context.queryClient.ensureQueryData(upcomingQuery(id)),
      context.queryClient.ensureQueryData(loansQuery(id)),
      context.queryClient.ensureQueryData(recurrenceRulesQuery(id)),
    ];
    const prefs = await prefsPromise;
    const tz = prefs?.timezone ?? APP_TIMEZONE;
    await Promise.all([
      ...timezoneIndependent,
      context.queryClient.ensureQueryData(activityQuery(id, "this-month", tz)),
      context.queryClient.ensureQueryData(budgetsQuery(id, currentMonthISO(new Date(), tz))),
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

function Dashboard() {
  const { user } = Route.useRouteContext();
  const { openQuickAdd } = useLedgerSheet();
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;
  const { data: rows } = useSuspenseQuery(balancesQuery(user.id));
  const { data: thisMonth } = useSuspenseQuery(activityQuery(user.id, "this-month", tz));
  const { data: recent } = useSuspenseQuery(recentTransactionsQuery(user.id));
  const { data: upcoming } = useSuspenseQuery(upcomingQuery(user.id));
  const { data: budgets } = useSuspenseQuery(
    budgetsQuery(user.id, currentMonthISO(new Date(), tz)),
  );
  const { data: loans } = useSuspenseQuery(loansQuery(user.id));
  const { data: rules } = useSuspenseQuery(recurrenceRulesQuery(user.id));

  const overallBudget = budgets.find((b) => b.scope === "overall") ?? null;
  const plan = overallBudget
    ? budgetProgress(thisMonth.spending, overallBudget.amount_paise)
    : null;
  const incomeRules = rules.filter(
    (r) => r.status === "active" && r.type === "income" && !r.loan_id && !r.investment_id,
  );
  const billRules = rules.filter(
    (r) => r.status === "active" && r.type === "expense" && !r.loan_id && !r.investment_id,
  );
  const nextIncome = upcoming.find((u) => u.type === "income" && u.investment_id === null) ?? null;
  const overdue = upcoming.filter((r) => (r.due_at ? isDue(r.due_at) : false));
  const openLoans = loans.filter((l) => l.status !== "closed");
  const loanAccountIds = new Set(openLoans.map((l) => l.account_id));
  const totalLoanOwed = rows
    .filter((r) => loanAccountIds.has(r.account_id))
    .reduce((s, r) => s + owedFromBalance(r.balance_paise), 0);

  return (
    <>
      <PageHeader
        title="Home"
        description="Your money at a glance."
        actions={
          <Button onClick={() => openQuickAdd()}>
            <Plus className="size-4" /> Add transaction
          </Button>
        }
      />

      <section className="rounded-xl border bg-card p-5" aria-label="Balance">
        <p className="text-sm text-muted-foreground">Available balance</p>
        <p className="mt-1 text-3xl font-semibold tabular-nums">
          {formatPaise(availableBalance(rows))}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">Bank, cash and wallet accounts</p>
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <p>
            <span className="text-muted-foreground">Owed</span>{" "}
            <span className={cn("tabular-nums", totalLiabilities(rows) > 0 && "text-negative")}>
              {formatPaise(totalLiabilities(rows))}
            </span>
          </p>
          {openLoans.length > 0 && (
            <p>
              <span className="text-muted-foreground">Loans</span>{" "}
              <span className="tabular-nums">{formatPaise(totalLoanOwed)}</span>
            </p>
          )}
          <Link to="/accounts" className="text-primary hover:underline">
            All accounts
          </Link>
        </div>
      </section>

      <section className="mt-4 grid gap-4 sm:grid-cols-2" aria-label="This month">
        <div className="rounded-xl border bg-card p-5">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-medium">This month</h2>
            <Link to="/analytics" className="text-sm text-primary hover:underline">
              Analytics
            </Link>
          </div>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">Income</dt>
              <dd className="tabular-nums text-positive">{formatPaise(thisMonth.income)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">Spending</dt>
              <dd className="tabular-nums">{formatPaise(thisMonth.spending)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">Plan left</dt>
              <dd className="tabular-nums">
                {plan?.remainingPaise == null ? (
                  <Link to="/planning" search={{ tab: "budgets" }} className="text-primary">
                    Set a budget
                  </Link>
                ) : plan.remainingPaise >= 0 ? (
                  formatPaise(plan.remainingPaise)
                ) : (
                  <span className="text-negative">{formatPaise(-plan.remainingPaise)} over</span>
                )}
              </dd>
            </div>
          </dl>
          {plan && (
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  "h-full rounded-full",
                  plan.state === "over"
                    ? "bg-negative"
                    : plan.state === "near"
                      ? "bg-amber-500"
                      : "bg-primary",
                )}
                style={{ width: `${Math.min(Math.max(plan.pct ?? 0, 0), 100)}%` }}
              />
            </div>
          )}
        </div>

        <div className="rounded-xl border bg-card p-5">
          <h2 className="font-medium">Salary &amp; repeating bills</h2>
          {incomeRules.length === 0 ? (
            <>
              <p className="mt-2 text-sm text-muted-foreground">
                Add your salary once and let each month be ready automatically.
              </p>
              <Button
                className="mt-3"
                size="sm"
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
            </>
          ) : (
            <div className="mt-2 space-y-1 text-sm">
              <p>
                <span className="text-muted-foreground">Next income</span>{" "}
                {nextIncome
                  ? `${formatPaise(nextIncome.amount_paise ?? 0)} on ${formatDate(
                      nextIncome.scheduled_date ?? nextIncome.local_date,
                      tz,
                    )}`
                  : "Scheduled"}
              </p>
              <Link
                to="/transactions"
                search={{ ...txSearch(), tab: "rules" }}
                className="inline-block text-primary hover:underline"
              >
                Manage repeating income
              </Link>
            </div>
          )}
          {billRules.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">No repeating bills yet.</p>
          ) : (
            <p className="mt-3 text-sm">
              <span className="text-muted-foreground">Bills</span> {billRules.length} repeating{" "}
              {billRules.length === 1 ? "bill" : "bills"}
            </p>
          )}
          <Link
            to="/transactions"
            search={{ ...txSearch(), tab: "upcoming" }}
            className="mt-1 inline-block text-sm text-primary hover:underline"
          >
            View schedule
          </Link>
        </div>
      </section>

      <section className="mt-8" aria-label="Upcoming payments">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-muted-foreground">Upcoming payments</h2>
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
          <div className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
            <p>Nothing scheduled yet.</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => openQuickAdd({ type: "expense", repeatMonthly: true })}
            >
              <Plus className="size-4" /> Add a repeating bill
            </Button>
          </div>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {upcoming.slice(0, 4).map((r) => (
              <UpcomingRow key={r.occurrence_id} row={r} tz={tz} />
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          Scheduled items do not affect your balance until you confirm them.
        </p>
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
            No transactions yet. Add your first expense or income.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {recent.slice(0, 6).map((t) => (
              <RecentRow key={t.id} t={t} tz={tz} />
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
          {overdue && <span className="ml-2 text-xs font-semibold text-negative">Overdue</span>}
        </p>
        <p className="text-xs text-muted-foreground">
          {formatDate(date, tz)} · {row.type === "income" ? "Income" : "Payment"}
        </p>
      </div>
      <p className={cn("tabular-nums font-medium", row.type === "income" && "text-positive")}>
        {row.amount_paise !== null ? formatPaise(row.amount_paise) : "Varies"}
      </p>
    </li>
  );
}
