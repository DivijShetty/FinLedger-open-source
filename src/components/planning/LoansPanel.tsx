import { useState } from "react";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { LOAN_STATUS_LABELS, loanKindLabel, owedFromBalance } from "@/lib/loans";
import {
  balancesQuery,
  categoriesQuery,
  loanRepaymentsQuery,
  loansQuery,
  preferencesQuery,
  recurrenceRulesQuery,
  upcomingQuery,
  type LoanRow,
} from "@/lib/queries";
import { sortAccountsWithDefault } from "@/lib/utils";
import { AddLoanDialog } from "./LoanForms";
import { LoanSheet } from "./LoanSheet";

type AccountInfo = {
  account_id: string;
  name: string;
  type: string;
  balance_paise: number;
  archived_at: string | null;
};

function nextDateFor(
  loan: LoanRow,
  upcoming: { loan_id: string | null; scheduled_date: string | null; local_date: string }[],
): string | null {
  const row = upcoming.find((u) => u.loan_id === loan.id);
  return row?.scheduled_date ?? row?.local_date ?? loan.next_installment_date ?? null;
}

export function LoansPanel({ userId, tz }: { userId: string; tz: string }) {
  const { data: loans } = useSuspenseQuery(loansQuery(userId));
  const { data: accounts } = useSuspenseQuery(balancesQuery(userId));
  const { data: repayments } = useSuspenseQuery(loanRepaymentsQuery(userId));
  const { data: rules } = useSuspenseQuery(recurrenceRulesQuery(userId));
  const { data: upcoming } = useSuspenseQuery(upcomingQuery(userId));
  const { data: categories } = useSuspenseQuery(categoriesQuery(userId));
  const { data: prefs } = useQuery(preferencesQuery(userId));
  const [adding, setAdding] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const accountList = sortAccountsWithDefault(
    accounts as AccountInfo[],
    prefs?.default_account_id,
    (a) => a.account_id,
  );
  const open = loans.filter((l) => l.status !== "closed");
  const closed = loans.filter((l) => l.status === "closed");
  const ordered = [...open, ...closed];
  const accountById = new Map(accountList.map((a) => [a.account_id, a]));
  const owedFor = (loan: LoanRow) =>
    owedFromBalance(accountById.get(loan.account_id)?.balance_paise ?? 0);
  const totalOwed = open.reduce((s, l) => s + owedFor(l), 0);
  const openIds = new Set(open.map((l) => l.id));
  const unallocated = repayments.filter(
    (r) => r.status === "unallocated" && openIds.has(r.loan_id),
  );
  const pendingPaise = unallocated.reduce((s, r) => s + r.unallocated_paise, 0);
  const nextLoanUpcoming = upcoming.find((u) => u.loan_id !== null) ?? null;
  const selected = loans.find((l) => l.id === selectedId) ?? null;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          See what you owe, your monthly payment and the next due date. Record payments as you make
          them.
        </p>
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Add loan
        </Button>
      </div>

      {loans.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center">
          <p className="text-sm font-medium">No loans yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            Add the outstanding balance, interest rate and monthly payment. Then record each payment
            to keep the balance up to date.
          </p>
          <Button className="mt-3" variant="outline" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add your first loan
          </Button>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3" aria-label="Loan summary">
            <div className="rounded-lg border bg-card p-4">
              <p className="text-sm text-muted-foreground">Total owed</p>
              <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
                {formatPaise(totalOwed)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Across {open.length} open {open.length === 1 ? "loan" : "loans"}
              </p>
            </div>
            <div className="rounded-lg border bg-card p-4">
              <p className="text-sm text-muted-foreground">Payments to review</p>
              <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
                {formatPaise(pendingPaise)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {unallocated.length === 0
                  ? "All recorded payments are up to date"
                  : `${unallocated.length} payment${
                      unallocated.length === 1 ? "" : "s"
                    } need the principal/interest split`}
              </p>
            </div>
            <div className="rounded-lg border bg-card p-4">
              <p className="text-sm text-muted-foreground">Next installment</p>
              <p className="mt-1 text-lg font-semibold tabular-nums">
                {nextLoanUpcoming
                  ? formatPaise(nextLoanUpcoming.amount_paise ?? 0)
                  : "None scheduled"}
              </p>
              <p className="mt-1 truncate text-xs text-muted-foreground">
                {nextLoanUpcoming
                  ? `${nextLoanUpcoming.loan_name ?? "Loan"} · ${formatDate(
                      nextLoanUpcoming.scheduled_date ?? nextLoanUpcoming.local_date,
                      tz,
                    )}`
                  : "Add a repayment schedule to a loan"}
              </p>
            </div>
          </div>

          <ul className="mt-6 divide-y rounded-lg border bg-card" aria-label="Loans">
            {ordered.map((loan) => {
              const next = nextDateFor(loan, upcoming);
              const owed = owedFor(loan);
              return (
                <li key={loan.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(loan.id)}
                    className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-3 text-left hover:bg-muted/50"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {loan.name}
                        {loan.status !== "active" && (
                          <Badge
                            variant={loan.status === "closed" ? "outline" : "secondary"}
                            className="ml-2 align-middle"
                          >
                            {LOAN_STATUS_LABELS[loan.status] ?? loan.status}
                          </Badge>
                        )}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {loanKindLabel(loan.kind)}
                        {loan.lender ? ` · ${loan.lender}` : ""}
                        {loan.annual_interest_rate !== null
                          ? ` · ${Number(loan.annual_interest_rate).toFixed(2)}%`
                          : ""}
                        {loan.emi_paise ? ` · EMI ${formatPaise(loan.emi_paise)}` : ""}
                        {next && loan.status !== "closed"
                          ? ` · Next ${formatDate(next, tz)}`
                          : loan.closed_on
                            ? ` · Closed ${formatDate(loan.closed_on, tz)}`
                            : ""}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="tabular-nums font-medium">{formatPaise(owed)}</p>
                      <p className="text-xs text-muted-foreground">owed</p>
                    </div>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">
            A payment updates your balance when you record its principal and interest split. Open a
            loan to record a payment or update the verified balance.
          </p>
        </>
      )}

      {adding && <AddLoanDialog userId={userId} onClose={() => setAdding(false)} />}
      {selected && (
        <LoanSheet
          tz={tz}
          loan={selected}
          accounts={accountList}
          repayments={repayments}
          rules={rules}
          upcoming={upcoming}
          categories={categories}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}
