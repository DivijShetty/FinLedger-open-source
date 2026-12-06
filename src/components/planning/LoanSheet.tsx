import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, ChevronDown, Loader2, Pause, Play, Plus, Square, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/lib/supabase";
import { formatDate, todayISO } from "@/lib/dates";
import { errorMessage } from "@/lib/ledger";
import { formatPaise } from "@/lib/money";
import { frequencyLabel } from "@/lib/recurrence";
import {
  LOAN_STATUS_LABELS,
  RATE_TYPE_LABELS,
  estimateRangeInterestPaise,
  loanKindLabel,
  owedFromBalance,
  projectRepayments,
  verifiedDifferencePaise,
} from "@/lib/loans";
import {
  invalidateLedger,
  type LoanRepaymentRow,
  type LoanRow,
  type RecurrenceRule,
  type RecurringUpcoming,
} from "@/lib/queries";
import {
  AllocateDialog,
  RecordRepaymentDialog,
  ScheduleDialog,
  VerifiedBalanceDialog,
} from "./LoanForms";
import { cn } from "@/lib/utils";

type AccountInfo = {
  account_id: string;
  name: string;
  type: string;
  balance_paise: number;
  archived_at: string | null;
};

type CategoryInfo = { id: string; name: string; kind: string; archived_at: string | null };

function StatusBadge({ status }: { status: LoanRow["status"] }) {
  if (status === "closed") return <Badge variant="outline">Closed</Badge>;
  if (status === "moratorium") return <Badge variant="secondary">Moratorium</Badge>;
  return <Badge>{LOAN_STATUS_LABELS[status] ?? status}</Badge>;
}

function Term({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm">{value}</dd>
    </div>
  );
}

export function LoanSheet({
  tz,
  loan,
  accounts,
  repayments,
  rules,
  upcoming,
  categories,
  onClose,
}: {
  tz: string;
  loan: LoanRow;
  accounts: AccountInfo[];
  repayments: LoanRepaymentRow[];
  rules: RecurrenceRule[];
  upcoming: RecurringUpcoming[];
  categories: CategoryInfo[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const account = accounts.find((a) => a.account_id === loan.account_id);
  const owed = owedFromBalance(account?.balance_paise ?? 0);
  const accountName = (id: string) => accounts.find((a) => a.account_id === id)?.name ?? "Account";
  const sourceOptions = accounts.filter(
    (a) => a.type !== "loan" && !a.archived_at && a.account_id !== loan.account_id,
  );
  const loanRepayments = repayments.filter((r) => r.loan_id === loan.id);
  const unallocated = loanRepayments.filter((r) => r.status === "unallocated");
  const pendingPaise = unallocated.reduce((s, r) => s + r.unallocated_paise, 0);
  const loanUpcoming = upcoming.filter((r) => r.loan_id === loan.id);
  const rule = rules.find((r) => r.loan_id === loan.id && r.status !== "ended") ?? null;

  const [recording, setRecording] = useState(false);
  const [allocating, setAllocating] = useState<LoanRepaymentRow | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [closing, setClosing] = useState(false);
  const [endingSchedule, setEndingSchedule] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const difference = verifiedDifferencePaise(owed, loan.lender_outstanding_paise);
  const projection = useMemo(() => {
    if (loan.status === "closed" || !loan.emi_paise || owed <= 0) return null;
    return projectRepayments(
      owed,
      loan.annual_interest_rate,
      loan.emi_paise,
      loan.emi_frequency ?? "monthly",
    );
  }, [loan.status, loan.emi_paise, loan.annual_interest_rate, loan.emi_frequency, owed]);
  const moratoriumInterest =
    loan.status === "moratorium" && loan.annual_interest_rate !== null && owed > 0
      ? estimateRangeInterestPaise(
          owed,
          loan.annual_interest_rate,
          loan.opening_date,
          todayISO(new Date(), tz),
        )
      : null;

  const setScheduleStatus = useMutation({
    mutationFn: async (status: "active" | "paused" | "ended") => {
      if (!rule) return;
      const { error } = await supabase.rpc("set_recurrence_status", {
        p_rule_id: rule.id,
        p_status: status,
      });
      if (error) throw error;
    },
    onSuccess: (_d, status) => {
      invalidateLedger(qc);
      toast.success(
        status === "paused"
          ? "Schedule paused"
          : status === "ended"
            ? "Schedule ended"
            : "Schedule resumed",
      );
      setEndingSchedule(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const setLoanStatus = useMutation({
    mutationFn: async (action: "close" | "reopen") => {
      if (action === "close" && rule && rule.status !== "ended") {
        const { error } = await supabase.rpc("set_recurrence_status", {
          p_rule_id: rule.id,
          p_status: "ended",
        });
        if (error) throw error;
      }
      const today = todayISO(new Date(), tz);
      const patch =
        action === "close"
          ? { status: "closed" as const, closed_on: today }
          : {
              status: (loan.repayment_start_date && loan.repayment_start_date > today
                ? "moratorium"
                : "active") as "moratorium" | "active",
              closed_on: null,
            };
      const { error } = await supabase.from("loans").update(patch).eq("id", loan.id);
      if (error) throw error;
    },
    onSuccess: (_d, action) => {
      invalidateLedger(qc);
      toast.success(action === "close" ? "Loan closed" : "Loan reopened");
      setClosing(false);
      if (action === "close") onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <>
      <Sheet open onOpenChange={(o) => !o && onClose()}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <SheetTitle className="truncate">{loan.name}</SheetTitle>
                <SheetDescription>
                  {loanKindLabel(loan.kind)}
                  {loan.lender ? ` · ${loan.lender}` : ""}
                  {loan.scheme ? ` · ${loan.scheme}` : ""}
                </SheetDescription>
              </div>
              <StatusBadge status={loan.status} />
            </div>
          </SheetHeader>

          <div className="mt-5 space-y-6 pb-8">
            <section aria-label="Outstanding balance" className="rounded-lg border bg-card p-4">
              <p className="text-sm text-muted-foreground">Outstanding balance</p>
              <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">
                {formatPaise(owed)}
              </p>
              {pendingPaise > 0 && (
                <p className="mt-2 rounded-lg bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground">
                  {formatPaise(pendingPaise)} of recorded payments still need their principal and
                  interest split. Until then, this balance may be a little higher than reality.
                </p>
              )}
              {loan.lender_outstanding_paise !== null && loan.lender_verified_on ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  Lender: {formatPaise(loan.lender_outstanding_paise)} on{" "}
                  {formatDate(loan.lender_verified_on, tz)}
                  {difference === null
                    ? ""
                    : difference === 0
                      ? " · matches your ledger"
                      : difference > 0
                        ? ` · your ledger shows ${formatPaise(difference)} more`
                        : ` · the lender shows ${formatPaise(-difference)} more`}
                  {pendingPaise > 0 ? " · payments not yet allocated are excluded" : ""}
                </p>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">
                  No verified figure yet. Add one from the lender's statement to reconcile.
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {loan.status !== "closed" && (
                  <Button
                    size="sm"
                    onClick={() => setRecording(true)}
                    disabled={sourceOptions.length === 0}
                  >
                    <Plus className="size-4" /> Record repayment
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setVerifying(true)}>
                  Update verified balance
                </Button>
                {loan.status !== "closed" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => setClosing(true)}
                  >
                    <X className="size-4" /> Close loan
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setLoanStatus.mutate("reopen")}
                    disabled={setLoanStatus.isPending}
                  >
                    Reopen loan
                  </Button>
                )}
              </div>
              {sourceOptions.length === 0 && loan.status !== "closed" && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Add a bank, cash or wallet account before recording a repayment.
                </p>
              )}
            </section>

            <section aria-label="Loan terms">
              <h3 className="mb-2 text-sm font-medium text-muted-foreground">Terms</h3>
              <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-card p-4 sm:grid-cols-3">
                <Term
                  label="Rate"
                  value={
                    loan.annual_interest_rate === null
                      ? "Not set"
                      : `${Number(loan.annual_interest_rate).toFixed(2)}%${
                          loan.rate_type ? ` ${RATE_TYPE_LABELS[loan.rate_type]}` : ""
                        }`
                  }
                />
                <Term
                  label="EMI"
                  value={
                    loan.emi_paise === null
                      ? null
                      : `${formatPaise(loan.emi_paise)} ${
                          loan.emi_frequency ? frequencyLabel(loan.emi_frequency) : ""
                        }`
                  }
                />
                <Term
                  label="Sanctioned"
                  value={loan.sanctioned_paise === null ? null : formatPaise(loan.sanctioned_paise)}
                />
                <Term
                  label="Disbursed"
                  value={loan.disbursed_paise === null ? null : formatPaise(loan.disbursed_paise)}
                />
                <Term label="Opened" value={formatDate(loan.opening_date, tz)} />
                <Term
                  label="Repayment starts"
                  value={
                    loan.repayment_start_date ? formatDate(loan.repayment_start_date, tz) : null
                  }
                />
                <Term
                  label="Next installment"
                  value={
                    loan.next_installment_date ? formatDate(loan.next_installment_date, tz) : null
                  }
                />
                <Term
                  label="Maturity"
                  value={loan.maturity_date ? formatDate(loan.maturity_date, tz) : null}
                />
                <Term label="Prepayment" value={loan.prepayment_charges} />
              </dl>
              {loan.note && <p className="mt-2 text-xs text-muted-foreground">{loan.note}</p>}
            </section>

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="space-y-3">
              <CollapsibleTrigger asChild>
                <Button variant="outline" size="sm" className="w-full justify-between">
                  Advanced details
                  <ChevronDown
                    className={cn("size-4 transition-transform", advancedOpen && "rotate-180")}
                  />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-6">
                {moratoriumInterest !== null && (
                  <section
                    aria-label="Moratorium estimate"
                    className="rounded-lg border bg-card p-4"
                  >
                    <p className="text-sm font-medium">Moratorium interest estimate</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {formatPaise(moratoriumInterest)}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Simple daily interest on the current balance from{" "}
                      {formatDate(loan.opening_date, tz)} to today at{" "}
                      {Number(loan.annual_interest_rate).toFixed(2)}%. Moratorium terms vary by
                      lender: confirm the actual accrual and repayment start.
                    </p>
                  </section>
                )}

                <section aria-label="Repayment schedule">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-sm font-medium text-muted-foreground">Schedule</h3>
                    {rule ? (
                      <div className="flex gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={setScheduleStatus.isPending}
                          onClick={() =>
                            setScheduleStatus.mutate(rule.status === "paused" ? "active" : "paused")
                          }
                        >
                          {rule.status === "paused" ? (
                            <>
                              <Play className="size-4" /> Resume
                            </>
                          ) : (
                            <>
                              <Pause className="size-4" /> Pause
                            </>
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive"
                          onClick={() => setEndingSchedule(true)}
                        >
                          <Square className="size-4" /> End
                        </Button>
                      </div>
                    ) : (
                      loan.status !== "closed" && (
                        <Button size="sm" variant="outline" onClick={() => setScheduling(true)}>
                          <CalendarClock className="size-4" /> Add schedule
                        </Button>
                      )
                    )}
                  </div>
                  {rule ? (
                    <div className="rounded-lg border bg-card p-4 text-sm">
                      <p className="font-medium">
                        {rule.amount_paise === null
                          ? "Variable amount"
                          : formatPaise(rule.amount_paise)}{" "}
                        {frequencyLabel(rule.frequency, rule.interval_count)}
                        {rule.status === "paused" && (
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            Paused
                          </span>
                        )}
                        {rule.auto_post && (
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            Automatic
                          </span>
                        )}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {rule.loan_id
                          ? "Each installment records the cash paid from the chosen account. The split is allocated later, and principal is not reduced until then."
                          : ""}
                        {loanUpcoming[0]
                          ? ` Next due ${formatDate(loanUpcoming[0].scheduled_date ?? loanUpcoming[0].local_date, tz)}.`
                          : " No upcoming installments."}
                      </p>
                      {loanUpcoming.length > 0 && (
                        <ul className="mt-3 divide-y rounded-lg border">
                          {loanUpcoming.slice(0, 5).map((u) => (
                            <li
                              key={u.occurrence_id}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                            >
                              <span>{formatDate(u.scheduled_date ?? u.local_date, tz)}</span>
                              <span className="tabular-nums">
                                {u.amount_paise === null ? "Varies" : formatPaise(u.amount_paise)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="mt-2 text-xs text-muted-foreground">
                        Expected installments do not affect balances until posted. Confirm them from
                        Transactions → Scheduled.
                      </p>
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                      {loan.status === "closed"
                        ? "This loan is closed."
                        : "No repayment schedule. Add one to see upcoming installments and confirm each payment."}
                    </p>
                  )}
                </section>

                {projection && (
                  <section
                    aria-label="Repayment estimate"
                    className="rounded-lg border bg-card p-4"
                  >
                    <p className="text-sm font-medium">Repayment estimate</p>
                    {projection.stalled ? (
                      <p className="mt-1 text-sm text-destructive">
                        At this rate, the installment does not cover the interest, so the balance
                        would not reduce. Check the EMI or rate.
                      </p>
                    ) : (
                      <p className="mt-1 text-sm">
                        At {formatPaise(loan.emi_paise ?? 0)}{" "}
                        {frequencyLabel(loan.emi_frequency ?? "monthly")}, the balance closes in{" "}
                        <strong>{projection.closesInPeriods ?? "600+"}</strong> installments with
                        about <strong>{formatPaise(projection.totalInterestPaise)}</strong>{" "}
                        interest.
                      </p>
                    )}
                    <p className="mt-1 text-xs text-muted-foreground">
                      Estimate only, using today's balance, rate and payment with half-up rounding.
                      The lender's amortisation schedule is the authority.
                    </p>
                  </section>
                )}
              </CollapsibleContent>
            </Collapsible>

            <section aria-label="Repayment history">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-medium text-muted-foreground">Repayments</h3>
                <span className="text-xs text-muted-foreground">
                  {loanRepayments.length} recorded
                  {unallocated.length > 0 ? ` · ${unallocated.length} unallocated` : ""}
                </span>
              </div>
              {loanRepayments.length === 0 ? (
                <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                  No repayments recorded yet.
                </p>
              ) : (
                <ul className="divide-y rounded-lg border bg-card">
                  {loanRepayments.map((r) => (
                    <li key={r.id} className="px-4 py-3">
                      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {formatPaise(r.amount_paise)}
                            <span className="ml-2 font-normal text-muted-foreground">
                              {formatDate(r.paid_at, tz)} · {accountName(r.account_id)}
                            </span>
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {r.status === "allocated"
                              ? advancedOpen
                                ? `Principal ${formatPaise(r.principal_paise)} · Interest ${formatPaise(
                                    r.interest_paise,
                                  )} · Fees ${formatPaise(r.fee_paise)}`
                                : "Payment split recorded"
                              : "Split pending — this payment has not reduced the balance yet"}
                            {r.source === "recurring" ? " · Scheduled" : ""}
                          </p>
                          {r.note && (
                            <p className="mt-0.5 text-xs text-muted-foreground">{r.note}</p>
                          )}
                        </div>
                        <div className="flex flex-col items-end gap-1">
                          <Badge variant={r.status === "allocated" ? "secondary" : "outline"}>
                            {r.status === "allocated" ? "Split recorded" : "Split pending"}
                          </Badge>
                          {advancedOpen && loan.status !== "closed" && (
                            <Button size="sm" variant="ghost" onClick={() => setAllocating(r)}>
                              {r.status === "allocated" ? "Edit split" : "Allocate"}
                            </Button>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {loan.status === "closed" && unallocated.length > 0 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Reopen the loan to allocate these payments.
                </p>
              )}
            </section>

            {advancedOpen && (
              <p className="text-xs text-muted-foreground">
                Principal reduces the linked loan account; interest and fees are expenses. Every
                change is recorded in the ledger and audit log.
              </p>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {recording && (
        <RecordRepaymentDialog
          loan={loan}
          tz={tz}
          accountOptions={sourceOptions}
          defaultAmountPaise={loan.emi_paise}
          onClose={() => setRecording(false)}
        />
      )}
      {allocating && (
        <AllocateDialog
          repayment={allocating}
          categories={categories}
          onClose={() => setAllocating(null)}
        />
      )}
      {verifying && <VerifiedBalanceDialog loan={loan} onClose={() => setVerifying(false)} />}
      {scheduling && (
        <ScheduleDialog
          loan={loan}
          accountOptions={sourceOptions}
          categories={categories}
          nextDate={loanUpcoming[0]?.scheduled_date ?? loan.next_installment_date}
          onClose={() => setScheduling(false)}
        />
      )}

      <AlertDialog open={endingSchedule} onOpenChange={setEndingSchedule}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>End this repayment schedule?</AlertDialogTitle>
            <AlertDialogDescription>
              Future unposted installments are removed. Repayments already recorded stay in the
              ledger. You can create a new schedule afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={setScheduleStatus.isPending}
              onClick={(e) => {
                e.preventDefault();
                setScheduleStatus.mutate("ended");
              }}
            >
              {setScheduleStatus.isPending && <Loader2 className="size-4 animate-spin" />} End
              schedule
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={closing} onOpenChange={setClosing}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close {loan.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Closing ends any active repayment schedule and marks the loan closed today. Recorded
              repayments stay in your ledger.
              {unallocated.length > 0 &&
                ` ${unallocated.length} payment${
                  unallocated.length === 1 ? " is" : "s are"
                } still unallocated, so their principal is not in the ledger yet. Allocate them for an accurate record.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={setLoanStatus.isPending}
              onClick={(e) => {
                e.preventDefault();
                setLoanStatus.mutate("close");
              }}
            >
              {setLoanStatus.isPending && <Loader2 className="size-4 animate-spin" />} Close loan
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
