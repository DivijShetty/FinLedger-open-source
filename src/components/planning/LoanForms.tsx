import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { invalidatePlanning, paiseInput } from "./loanUi";
import { supabase } from "@/lib/supabase";
import { useRequestId } from "@/hooks/use-request-id";
import { todayISO, zonedToISO, nowTime, formatDate } from "@/lib/dates";
import { EntryValidationError, errorMessage } from "@/lib/ledger";
import { activeCurrency, formatPaise, parseRupeesToPaise } from "@/lib/money";
import { sortWithOtherLast } from "@/lib/utils";
import {
  EMI_FREQUENCIES,
  LOAN_KINDS,
  RATE_TYPE_LABELS,
  allocationParts,
  type LoanKind,
} from "@/lib/loans";
import {
  balancesQuery,
  loansQuery,
  type LoanFrequency,
  type LoanRepaymentRow,
  type LoanRow,
} from "@/lib/queries";

function optionalPaise(input: string, label: string): number | null {
  if (input.trim() === "") return null;
  const paise = parseRupeesToPaise(input);
  if (paise === null)
    throw new EntryValidationError(`Enter ${label} as an amount with up to 2 decimals`);
  return paise;
}

function optionalRate(input: string): number | null {
  if (input.trim() === "") return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(input.trim()))
    throw new EntryValidationError("Enter the rate as a percentage with up to 2 decimals");
  const rate = Number(input);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100)
    throw new EntryValidationError("Enter a rate between 0 and 100");
  return rate;
}

function FieldError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

type AccountOption = { account_id: string; name: string; type: string; archived_at: string | null };

export function AddLoanDialog({ userId, onClose }: { userId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const { data: balances = [] } = useQuery(balancesQuery(userId));
  const { data: existingLoans = [] } = useQuery(loansQuery(userId));
  const linkedAccounts = new Set(existingLoans.map((l) => l.account_id));
  const linkable = (balances as AccountOption[]).filter(
    (a) => a.type === "loan" && !a.archived_at && !linkedAccounts.has(a.account_id),
  );

  const [name, setName] = useState("");
  const [lender, setLender] = useState("");
  const [kind, setKind] = useState<LoanKind>("personal");
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [accountId, setAccountId] = useState("");
  const [outstanding, setOutstanding] = useState("");
  const [verifiedOn, setVerifiedOn] = useState(todayISO());
  const [openingDate, setOpeningDate] = useState(todayISO());
  const [showMore, setShowMore] = useState(false);
  const [sanctioned, setSanctioned] = useState("");
  const [disbursed, setDisbursed] = useState("");
  const [scheme, setScheme] = useState("");
  const [rate, setRate] = useState("");
  const [rateType, setRateType] = useState<"fixed" | "floating">("fixed");
  const [repaymentStart, setRepaymentStart] = useState("");
  const [emi, setEmi] = useState("");
  const [frequency, setFrequency] = useState<LoanFrequency>("monthly");
  const [nextInstallment, setNextInstallment] = useState("");
  const [maturity, setMaturity] = useState("");
  const [prepay, setPrepay] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new EntryValidationError("Give this loan a name");
      if (!openingDate) throw new EntryValidationError("Choose the opening date");
      if (mode === "existing" && !accountId)
        throw new EntryValidationError("Choose the loan account to link");
      const outstandingPaise = optionalPaise(outstanding, "the amount owed");
      if (mode === "new" && outstandingPaise === null)
        throw new EntryValidationError(
          "Enter the amount currently owed so the loan appears in your balances",
        );
      const ratePct = optionalRate(rate);
      const emiPaise = optionalPaise(emi, "the EMI");
      if (emiPaise !== null && emiPaise <= 0)
        throw new EntryValidationError("The EMI must be positive");
      const args = {
        p_request_id: requestId,
        p_name: name.trim(),
        p_lender: lender.trim() || null,
        p_kind: kind,
        p_scheme: scheme.trim() || null,
        p_sanctioned_paise: optionalPaise(sanctioned, "the sanctioned amount"),
        p_disbursed_paise: optionalPaise(disbursed, "the disbursed amount"),
        p_annual_interest_rate: ratePct,
        p_rate_type: ratePct === null ? null : rateType,
        p_opening_date: openingDate,
        p_repayment_start_date: repaymentStart || null,
        p_emi_paise: emiPaise,
        p_emi_frequency: emiPaise === null ? null : frequency,
        p_next_installment_date: nextInstallment || null,
        p_maturity_date: maturity || null,
        p_prepayment_charges: prepay.trim() || null,
        p_lender_outstanding_paise: outstandingPaise,
        p_lender_verified_on: outstandingPaise === null ? null : verifiedOn,
        p_account_id: mode === "existing" ? accountId : null,
        p_account_name: name.trim(),
        p_note: note.trim() || null,
      };
      // Generated RPC args reject null for optional parameters, which PostgREST accepts.
      const { error } = await supabase.rpc("create_loan", args as never);
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidatePlanning(qc);
      toast.success("Loan added");
      onClose();
    },
    onError: (e) => {
      if (e instanceof EntryValidationError) return setErr(e.message);
      setErr(errorMessage(e));
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="max-h-[92dvh] gap-3 overflow-y-auto p-5 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add loan</DialogTitle>
          <DialogDescription>
            The amount owed becomes the linked loan account's opening balance. Nothing is recorded
            as income.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-3 disabled:opacity-70">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="loan-name">Name</Label>
                <Input
                  id="loan-name"
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="loan-lender">Lender</Label>
                <Input
                  id="loan-lender"
                  value={lender}
                  maxLength={80}
                  onChange={(e) => setLender(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label>Type</Label>
                <Select value={kind} onValueChange={(v) => setKind(v as LoanKind)}>
                  <SelectTrigger className="mt-1 w-full" aria-label="Loan type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LOAN_KINDS.map((k) => (
                      <SelectItem key={k.value} value={k.value}>
                        {k.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="loan-opening">Opening date</Label>
                <Input
                  id="loan-opening"
                  type="date"
                  max={todayISO()}
                  value={openingDate}
                  onChange={(e) => setOpeningDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label>Loan account</Label>
              <Select value={mode} onValueChange={(v) => setMode(v as "new" | "existing")}>
                <SelectTrigger className="mt-1 w-full" aria-label="Loan account">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="new">Create a new loan account</SelectItem>
                  <SelectItem value="existing" disabled={linkable.length === 0}>
                    Link an existing loan account
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            {mode === "existing" && (
              <div>
                <Label>Existing loan account</Label>
                <Select value={accountId} onValueChange={setAccountId}>
                  <SelectTrigger className="mt-1 w-full" aria-label="Existing loan account">
                    <SelectValue placeholder="Choose an account" />
                  </SelectTrigger>
                  <SelectContent>
                    {linkable.map((a) => (
                      <SelectItem key={a.account_id} value={a.account_id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="mt-1 text-xs text-muted-foreground">
                  Linking uses the account's ledger balance; no new liability is created.
                </p>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="loan-outstanding">
                  {mode === "new"
                    ? `Current amount owed (${activeCurrency()})`
                    : `Lender's outstanding (${activeCurrency()}, optional)`}
                </Label>
                <Input
                  id="loan-outstanding"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={outstanding}
                  onChange={(e) => setOutstanding(e.target.value)}
                  className="mt-1 tabular-nums"
                />
              </div>
              <div>
                <Label htmlFor="loan-verified">Verified on</Label>
                <Input
                  id="loan-verified"
                  type="date"
                  max={todayISO()}
                  min={openingDate}
                  value={verifiedOn}
                  onChange={(e) => setVerifiedOn(e.target.value)}
                  className="mt-1"
                  disabled={outstanding.trim() === ""}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              The verified figure is a reference from the lender's statement. It never changes
              balances; repayments do.
            </p>

            <Collapsible open={showMore} onOpenChange={setShowMore}>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" size="sm">
                  {showMore ? "Hide details" : "Add terms (rate, EMI, dates)"}
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 pt-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="loan-sanctioned">Sanctioned amount ({activeCurrency()})</Label>
                    <Input
                      id="loan-sanctioned"
                      inputMode="decimal"
                      value={sanctioned}
                      onChange={(e) => setSanctioned(e.target.value)}
                      className="mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <Label htmlFor="loan-disbursed">Disbursed principal ({activeCurrency()})</Label>
                    <Input
                      id="loan-disbursed"
                      inputMode="decimal"
                      value={disbursed}
                      onChange={(e) => setDisbursed(e.target.value)}
                      className="mt-1 tabular-nums"
                    />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="loan-rate">Annual interest rate (%)</Label>
                    <Input
                      id="loan-rate"
                      inputMode="decimal"
                      placeholder="8.50"
                      value={rate}
                      onChange={(e) => setRate(e.target.value)}
                      className="mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <Label>Rate type</Label>
                    <Select
                      value={rateType}
                      onValueChange={(v) => setRateType(v as "fixed" | "floating")}
                    >
                      <SelectTrigger className="mt-1 w-full" aria-label="Rate type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(RATE_TYPE_LABELS).map(([value, label]) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div>
                  <Label htmlFor="loan-scheme">Scheme</Label>
                  <Input
                    id="loan-scheme"
                    value={scheme}
                    maxLength={80}
                    onChange={(e) => setScheme(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="loan-repay-start">Repayment starts</Label>
                    <Input
                      id="loan-repay-start"
                      type="date"
                      min={openingDate}
                      value={repaymentStart}
                      onChange={(e) => setRepaymentStart(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label htmlFor="loan-maturity">Maturity</Label>
                    <Input
                      id="loan-maturity"
                      type="date"
                      min={openingDate}
                      value={maturity}
                      onChange={(e) => setMaturity(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="loan-emi">EMI ({activeCurrency()})</Label>
                    <Input
                      id="loan-emi"
                      inputMode="decimal"
                      value={emi}
                      onChange={(e) => setEmi(e.target.value)}
                      className="mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <Label>EMI frequency</Label>
                    <Select
                      value={frequency}
                      onValueChange={(v) => setFrequency(v as LoanFrequency)}
                    >
                      <SelectTrigger className="mt-1 w-full" aria-label="EMI frequency">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {EMI_FREQUENCIES.map((f) => (
                          <SelectItem key={f.value} value={f.value}>
                            {f.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div>
                  <Label htmlFor="loan-next">Next installment</Label>
                  <Input
                    id="loan-next"
                    type="date"
                    min={openingDate}
                    value={nextInstallment}
                    onChange={(e) => setNextInstallment(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="loan-prepay">Prepayment charges</Label>
                  <Input
                    id="loan-prepay"
                    value={prepay}
                    maxLength={200}
                    placeholder="e.g. 2% of outstanding principal"
                    onChange={(e) => setPrepay(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="loan-note">Note</Label>
                  <Input
                    id="loan-note"
                    value={note}
                    maxLength={500}
                    onChange={(e) => setNote(e.target.value)}
                    className="mt-1"
                  />
                </div>
              </CollapsibleContent>
            </Collapsible>

            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button variant="ghost" type="button" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Add loan
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RecordRepaymentDialog({
  loan,
  tz,
  accountOptions,
  defaultAmountPaise,
  onClose,
}: {
  loan: LoanRow;
  tz: string;
  accountOptions: AccountOption[];
  defaultAmountPaise: number | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState(defaultAmountPaise ? paiseInput(defaultAmountPaise) : "");
  const [date, setDate] = useState(todayISO());
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!accountId) throw new EntryValidationError("Choose the account the money left from");
      const amountPaise = parseRupeesToPaise(amount);
      if (amountPaise === null || amountPaise <= 0)
        throw new EntryValidationError("Enter the amount paid, greater than zero");
      if (!date) throw new EntryValidationError("Choose the payment date");
      const { error } = await supabase.rpc("record_loan_repayment", {
        p_request_id: requestId,
        p_loan_id: loan.id,
        p_source_account_id: accountId,
        p_amount_paise: amountPaise,
        p_occurred_at: zonedToISO(date, nowTime(new Date(), tz), tz),
        p_note: note.trim(),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidatePlanning(qc);
      toast.success("Repayment recorded; allocate the lender's split when known");
      onClose();
    },
    onError: (e) => {
      if (e instanceof EntryValidationError) return setErr(e.message);
      setErr(errorMessage(e));
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="gap-3 p-5 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Record repayment</DialogTitle>
          <DialogDescription>
            The payment leaves your account now. The loan balance is not reduced until you enter how
            much was principal, interest and fees.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-3 disabled:opacity-70">
            <div>
              <Label>Paid from</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger className="mt-1 w-full" aria-label="Source account">
                  <SelectValue placeholder="Choose an account" />
                </SelectTrigger>
                <SelectContent>
                  {accountOptions.map((a) => (
                    <SelectItem key={a.account_id} value={a.account_id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="repay-amount">Amount paid ({activeCurrency()})</Label>
                <Input
                  id="repay-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="mt-1 tabular-nums"
                />
              </div>
              <div>
                <Label htmlFor="repay-date">Date</Label>
                <Input
                  id="repay-date"
                  type="date"
                  max={todayISO()}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="repay-note">Note</Label>
              <Input
                id="repay-note"
                value={note}
                maxLength={200}
                placeholder="Optional"
                onChange={(e) => setNote(e.target.value)}
                className="mt-1"
              />
            </div>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button variant="ghost" type="button" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Record
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AllocateDialog({
  repayment,
  categories,
  onClose,
}: {
  repayment: LoanRepaymentRow;
  categories: { id: string; name: string; kind: string; archived_at: string | null }[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const expenseCategories = sortWithOtherLast(
    categories.filter((c) => c.kind === "expense" && !c.archived_at),
  );
  const defaultCategory =
    expenseCategories.find((c) => c.name.toLowerCase() === "loan interest")?.id ??
    expenseCategories[0]?.id ??
    "";
  const [interest, setInterest] = useState(paiseInput(repayment.interest_paise));
  const [fee, setFee] = useState(paiseInput(repayment.fee_paise));
  const [categoryId, setCategoryId] = useState(defaultCategory);
  const [note, setNote] = useState(repayment.note ?? "");
  const [err, setErr] = useState<string | null>(null);

  const interestPaise = interest.trim() === "" ? 0 : (parseRupeesToPaise(interest) ?? -1);
  const feePaise = fee.trim() === "" ? 0 : (parseRupeesToPaise(fee) ?? -1);
  const parts = allocationParts(repayment.amount_paise, interestPaise, feePaise);

  const save = useMutation({
    mutationFn: async () => {
      if (parts.error) throw new EntryValidationError(parts.error);
      if (parts.interestPaise + parts.feePaise > 0 && !categoryId)
        throw new EntryValidationError("Choose the expense category for interest and fees");
      const { error } = await supabase.rpc("allocate_loan_repayment", {
        p_request_id: requestId,
        p_repayment_id: repayment.id,
        p_principal_paise: parts.principalPaise,
        p_interest_paise: parts.interestPaise,
        p_fee_paise: parts.feePaise,
        ...(parts.interestPaise + parts.feePaise > 0 ? { p_expense_category_id: categoryId } : {}),
        p_note: note.trim(),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidatePlanning(qc);
      toast.success("Repayment allocated");
      onClose();
    },
    onError: (e) => {
      if (e instanceof EntryValidationError) return setErr(e.message);
      setErr(errorMessage(e));
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="gap-3 p-5 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Allocate repayment</DialogTitle>
          <DialogDescription>
            Amount paid {formatPaise(repayment.amount_paise)} on {formatDate(repayment.paid_at)}.
            The split must add up to the amount; principal is what remains after interest and fees.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-3 disabled:opacity-70">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="alloc-interest">Interest ({activeCurrency()})</Label>
                <Input
                  id="alloc-interest"
                  inputMode="decimal"
                  value={interest}
                  onChange={(e) => setInterest(e.target.value)}
                  className="mt-1 tabular-nums"
                />
              </div>
              <div>
                <Label htmlFor="alloc-fee">Fees ({activeCurrency()})</Label>
                <Input
                  id="alloc-fee"
                  inputMode="decimal"
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                  className="mt-1 tabular-nums"
                />
              </div>
            </div>
            <div className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
              Principal{" "}
              <span className="float-right tabular-nums font-medium">
                {parts.error ? "—" : formatPaise(parts.principalPaise)}
              </span>
            </div>
            {parts.interestPaise + parts.feePaise > 0 && (
              <div>
                <Label>Expense category for interest and fees</Label>
                <Select value={categoryId} onValueChange={setCategoryId}>
                  <SelectTrigger className="mt-1 w-full" aria-label="Interest category">
                    <SelectValue placeholder="Choose a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {expenseCategories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div>
              <Label htmlFor="alloc-note">Note</Label>
              <Input
                id="alloc-note"
                value={note}
                maxLength={200}
                placeholder="Optional"
                onChange={(e) => setNote(e.target.value)}
                className="mt-1"
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Saving replaces any previous split for this payment. Voided ledger entries stay in
              your history for audit.
            </p>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button variant="ghost" type="button" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending || !!parts.error}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Save split
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function VerifiedBalanceDialog({ loan, onClose }: { loan: LoanRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [outstanding, setOutstanding] = useState(paiseInput(loan.lender_outstanding_paise));
  const [date, setDate] = useState(loan.lender_verified_on ?? todayISO());
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      const paise = parseRupeesToPaise(outstanding);
      if (paise === null || paise < 0)
        throw new EntryValidationError("Enter the outstanding balance from the lender");
      if (!date) throw new EntryValidationError("Choose the verification date");
      const { error } = await supabase
        .from("loans")
        .update({ lender_outstanding_paise: paise, lender_verified_on: date })
        .eq("id", loan.id);
      if (error) throw error;
    },
    onSuccess: () => {
      invalidatePlanning(qc);
      toast.success("Verified balance updated");
      onClose();
    },
    onError: (e) => {
      if (e instanceof EntryValidationError) return setErr(e.message);
      setErr(errorMessage(e));
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="gap-3 p-5 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Update verified balance</DialogTitle>
          <DialogDescription>
            Copy the outstanding figure from the lender's statement. This reference is compared with
            your ledger; it does not change balances.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-3 disabled:opacity-70">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="verified-amount">Outstanding ({activeCurrency()})</Label>
                <Input
                  id="verified-amount"
                  inputMode="decimal"
                  value={outstanding}
                  onChange={(e) => setOutstanding(e.target.value)}
                  className="mt-1 tabular-nums"
                />
              </div>
              <div>
                <Label htmlFor="verified-date">Verified on</Label>
                <Input
                  id="verified-date"
                  type="date"
                  max={todayISO()}
                  min={loan.opening_date}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button variant="ghost" type="button" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Save
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ScheduleDialog({
  loan,
  accountOptions,
  categories,
  nextDate,
  onClose,
}: {
  loan: LoanRow;
  accountOptions: AccountOption[];
  categories: { id: string; name: string; kind: string; archived_at: string | null }[];
  nextDate: string | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const expenseCategories = sortWithOtherLast(
    categories.filter((c) => c.kind === "expense" && !c.archived_at),
  );
  const defaultCategory =
    expenseCategories.find((c) => c.name.toLowerCase() === "loan interest")?.id ??
    expenseCategories[0]?.id ??
    "";
  const today = todayISO();
  const [accountId, setAccountId] = useState(accountOptions[0]?.account_id ?? "");
  const [amount, setAmount] = useState(loan.emi_paise ? paiseInput(loan.emi_paise) : "");
  const [frequency, setFrequency] = useState<LoanFrequency>(loan.emi_frequency ?? "monthly");
  const [startDate, setStartDate] = useState(nextDate && nextDate >= today ? nextDate : today);
  const [autoPost, setAutoPost] = useState(false);
  const [categoryId, setCategoryId] = useState(defaultCategory);
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!accountId) throw new EntryValidationError("Choose the account repayments leave from");
      const amountPaise = parseRupeesToPaise(amount);
      if (amountPaise === null || amountPaise <= 0)
        throw new EntryValidationError("Enter the repayment amount");
      if (!startDate) throw new EntryValidationError("Choose the first repayment date");
      if (!categoryId) throw new EntryValidationError("Choose an expense category for the rule");
      const { error } = await supabase.rpc("create_loan_emi_rule", {
        p_request_id: requestId,
        p_loan_id: loan.id,
        p_source_account_id: accountId,
        p_amount_paise: amountPaise,
        p_frequency: frequency,
        p_start_date: startDate,
        p_auto_post: autoPost,
        p_category_id: categoryId,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidatePlanning(qc);
      toast.success("Repayment schedule created");
      onClose();
    },
    onError: (e) => {
      if (e instanceof EntryValidationError) return setErr(e.message);
      setErr(errorMessage(e));
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="gap-3 p-5 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Repayment schedule</DialogTitle>
          <DialogDescription>
            Each installment records the cash paid from your account. Principal, interest and fees
            stay unallocated until you enter the lender's split, so principal is not reduced in the
            meantime. Nothing posts automatically unless you enable it.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-3 disabled:opacity-70">
            <div>
              <Label>Paid from</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger className="mt-1 w-full" aria-label="Repayment account">
                  <SelectValue placeholder="Choose an account" />
                </SelectTrigger>
                <SelectContent>
                  {accountOptions.map((a) => (
                    <SelectItem key={a.account_id} value={a.account_id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="sched-amount">Amount per installment ({activeCurrency()})</Label>
                <Input
                  id="sched-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="mt-1 tabular-nums"
                />
              </div>
              <div>
                <Label>Frequency</Label>
                <Select value={frequency} onValueChange={(v) => setFrequency(v as LoanFrequency)}>
                  <SelectTrigger className="mt-1 w-full" aria-label="Schedule frequency">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EMI_FREQUENCIES.map((f) => (
                      <SelectItem key={f.value} value={f.value}>
                        {f.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="sched-start">First installment</Label>
                <Input
                  id="sched-start"
                  type="date"
                  min={today}
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Expense category</Label>
                <Select value={categoryId} onValueChange={setCategoryId}>
                  <SelectTrigger className="mt-1 w-full" aria-label="Rule category">
                    <SelectValue placeholder="Choose a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {expenseCategories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <label className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
              <span>
                Post automatically on the due date
                <span className="block text-xs text-muted-foreground">
                  Off: you confirm each installment from Transactions → Upcoming.
                </span>
              </span>
              <Switch checked={autoPost} onCheckedChange={setAutoPost} />
            </label>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button variant="ghost" type="button" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Create schedule
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
