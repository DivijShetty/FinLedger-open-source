import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useRequestId } from "@/hooks/use-request-id";
import { formatDate, todayISO, zonedToISO } from "@/lib/dates";
import { EntryValidationError, errorMessage } from "@/lib/ledger";
import { activeCurrency, formatPaise, parseRupeesToPaise } from "@/lib/money";
import { INVESTMENT_KIND_OPTIONS, type Holding, type InvestmentKind } from "@/lib/investments";
import {
  balancesQuery,
  categoriesQuery,
  investmentsQuery,
  preferencesQuery,
  type InvestmentOperationRow,
} from "@/lib/queries";
import { supabase } from "@/lib/supabase";
import { sortAccountsWithDefault, sortWithOtherLast } from "@/lib/utils";
import { invalidatePlanning } from "./loanUi";

type AccountOption = {
  account_id: string;
  name: string;
  type: string;
  archived_at: string | null;
  is_liability: boolean;
  balance_paise: number;
};

/** Accounts money can move to or from for an investment movement. */
const COUNTER_ACCOUNT_TYPES = new Set([
  "bank_savings",
  "bank_current",
  "cash",
  "wallet",
  "fixed_deposit",
  "other",
]);

function FieldError({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

function optionalPaise(value: string, what: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const paise = parseRupeesToPaise(trimmed);
  if (paise === null) throw new EntryValidationError(`Enter ${what} as a number, e.g. 2500.50`);
  return paise;
}

/** The instant for a chosen date: now when it is today, noon of that day otherwise. */
function occurredAt(date: string, tz: string): string {
  if (date === todayISO(new Date(), tz)) return new Date().toISOString();
  return zonedToISO(date, "12:00", tz);
}

function useCounterAccounts(userId: string) {
  const { data: balances = [] } = useQuery(balancesQuery(userId));
  const { data: prefs } = useQuery(preferencesQuery(userId));
  return sortAccountsWithDefault(
    (balances as AccountOption[]).filter(
      (a) => !a.archived_at && !a.is_liability && COUNTER_ACCOUNT_TYPES.has(a.type),
    ),
    prefs?.default_account_id,
    (a) => a.account_id,
  );
}

export function AddHoldingDialog({
  userId,
  tz,
  onClose,
}: {
  userId: string;
  tz: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const { data: holdings = [] } = useQuery(investmentsQuery(userId));
  const { data: balances = [] } = useQuery(balancesQuery(userId));
  const linked = new Set((holdings as Holding[]).map((h) => h.account_id));
  const linkable = (balances as AccountOption[]).filter(
    (a) => a.type === "investment" && !a.archived_at && !linked.has(a.account_id),
  );

  const [name, setName] = useState("");
  const [kind, setKind] = useState<InvestmentKind>("mutual_fund");
  const [institution, setInstitution] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [openedOn, setOpenedOn] = useState(todayISO(new Date(), tz));
  const [mode, setMode] = useState<"new" | "existing">("new");
  const [accountId, setAccountId] = useState("");
  const [value, setValue] = useState("");
  const [valuedOn, setValuedOn] = useState(todayISO(new Date(), tz));
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new EntryValidationError("Give this holding a name");
      if (!openedOn) throw new EntryValidationError("Choose when the holding was opened");
      if (mode === "existing" && !accountId)
        throw new EntryValidationError("Choose the investment account to link");
      const valuePaise = optionalPaise(value, "the current value");
      if (valuePaise !== null && valuedOn > todayISO(new Date(), tz))
        throw new EntryValidationError("A valuation cannot be dated in the future");
      // Generated RPC args reject null for optional parameters, which PostgREST accepts.
      const { error } = await supabase.rpc("create_investment", {
        p_request_id: requestId,
        p_name: name.trim(),
        p_kind: kind,
        p_institution: institution.trim() || null,
        p_identifier: identifier.trim() || null,
        p_opened_on: openedOn,
        p_account_id: mode === "existing" ? accountId : null,
        p_account_name: name.trim(),
        p_value_paise: valuePaise,
        p_valued_on: valuePaise === null ? null : valuedOn,
        p_note: note.trim() || null,
      } as never);
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidatePlanning(qc);
      toast.success("Holding added");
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
          <DialogTitle>Add holding</DialogTitle>
          <DialogDescription>
            A holding gets its own investment account. Contributions and redemptions move money
            between that account and your bank, never recorded as spending.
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
                <Label htmlFor="inv-name">Name</Label>
                <Input
                  id="inv-name"
                  value={name}
                  maxLength={100}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1"
                  autoFocus
                />
              </div>
              <div>
                <Label htmlFor="inv-kind">Type</Label>
                <Select value={kind} onValueChange={(v) => setKind(v as InvestmentKind)}>
                  <SelectTrigger id="inv-kind" className="mt-1 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INVESTMENT_KIND_OPTIONS.map((k) => (
                      <SelectItem key={k.value} value={k.value}>
                        {k.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="inv-institution">Institution</Label>
                <Input
                  id="inv-institution"
                  value={institution}
                  maxLength={80}
                  onChange={(e) => setInstitution(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="inv-identifier">Folio or account no.</Label>
                <Input
                  id="inv-identifier"
                  value={identifier}
                  maxLength={40}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="inv-opened">Opened on</Label>
                <Input
                  id="inv-opened"
                  type="date"
                  value={openedOn}
                  max={todayISO(new Date(), tz)}
                  onChange={(e) => setOpenedOn(e.target.value)}
                  className="mt-1"
                />
              </div>
              {linkable.length > 0 && (
                <div>
                  <Label htmlFor="inv-mode">Investment account</Label>
                  <Select
                    value={mode === "existing" ? "existing" : "new"}
                    onValueChange={(v) => setMode(v as "new" | "existing")}
                  >
                    <SelectTrigger id="inv-mode" className="mt-1 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="new">Create a new one</SelectItem>
                      <SelectItem value="existing">Link an existing one</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
            {mode === "existing" && linkable.length > 0 && (
              <div>
                <Label htmlFor="inv-account">Account to link</Label>
                <Select value={accountId} onValueChange={setAccountId}>
                  <SelectTrigger id="inv-account" className="mt-1 w-full">
                    <SelectValue placeholder="Choose an investment account" />
                  </SelectTrigger>
                  <SelectContent>
                    {linkable.map((a) => (
                      <SelectItem key={a.account_id} value={a.account_id}>
                        {a.name} · {formatPaise(a.balance_paise ?? 0)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="inv-value">Current value ({activeCurrency()}, optional)</Label>
                <Input
                  id="inv-value"
                  inputMode="decimal"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  className="mt-1"
                  placeholder="Leave empty until you know it"
                />
              </div>
              <div>
                <Label htmlFor="inv-valued-on">Value as on</Label>
                <Input
                  id="inv-valued-on"
                  type="date"
                  value={valuedOn}
                  max={todayISO(new Date(), tz)}
                  onChange={(e) => setValuedOn(e.target.value)}
                  className="mt-1"
                  disabled={value.trim() === ""}
                />
              </div>
            </div>
            <div>
              <Label htmlFor="inv-note">Note</Label>
              <Input
                id="inv-note"
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
                className="mt-1"
              />
            </div>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Add holding
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function OperationDialog({
  userId,
  tz,
  holding,
  mode,
  unitsHeld,
  unitsComplete,
  onClose,
}: {
  userId: string;
  tz: string;
  holding: Holding;
  mode: "contribution" | "withdrawal";
  unitsHeld: number | null;
  unitsComplete: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const accounts = useCounterAccounts(userId);
  const [counter, setCounter] = useState(accounts[0]?.account_id ?? "");
  const [amount, setAmount] = useState("");
  const [units, setUnits] = useState("");
  const [full, setFull] = useState(false);
  const [date, setDate] = useState(todayISO(new Date(), tz));
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const withdrawal = mode === "withdrawal";
  const partialNeedsUnits = withdrawal && !full && !unitsComplete;

  const save = useMutation({
    mutationFn: async () => {
      if (!counter) throw new EntryValidationError("Choose the bank, cash or wallet account");
      const amountPaise = optionalPaise(amount, "the amount");
      if (amountPaise === null || amountPaise <= 0)
        throw new EntryValidationError("Enter an amount greater than zero");
      if (!date) throw new EntryValidationError("Choose when the money moved");
      let unitsValue: number | null = null;
      if (withdrawal && !full) {
        const u = Number(units);
        if (!units.trim() || !Number.isFinite(u) || u <= 0)
          throw new EntryValidationError("Enter the units sold, or redeem everything");
        if (unitsHeld !== null && u > unitsHeld)
          throw new EntryValidationError(`You hold ${unitsHeld} units of this investment`);
        unitsValue = u;
      } else if (!withdrawal && units.trim()) {
        const u = Number(units);
        if (!Number.isFinite(u) || u <= 0)
          throw new EntryValidationError("Units must be greater than zero, or left empty");
        unitsValue = u;
      }
      const { error } = await supabase.rpc("record_investment_operation", {
        p_request_id: requestId,
        p_investment_id: holding.id,
        p_kind: mode,
        p_counter_account_id: counter,
        p_amount_paise: amountPaise,
        p_full_redemption: withdrawal && full,
        p_occurred_at: occurredAt(date, tz),
        ...(unitsValue !== null ? { p_units: unitsValue } : {}),
        ...(note.trim() ? { p_note: note.trim() } : {}),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidatePlanning(qc);
      toast.success(withdrawal ? "Redemption recorded" : "Contribution recorded");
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
          <DialogTitle>
            {withdrawal ? "Redeem from" : "Contribute to"} {holding.name}
          </DialogTitle>
          <DialogDescription>
            {withdrawal
              ? "Money leaves the holding's account and arrives in the account you choose. Capital returned is not income."
              : "Money moves from your account into the holding. It counts as invested, not as spending."}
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
                <Label htmlFor="op-amount">
                  {withdrawal ? `Proceeds (${activeCurrency()})` : `Amount (${activeCurrency()})`}
                </Label>
                <Input
                  id="op-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="mt-1"
                  autoFocus
                />
              </div>
              <div>
                <Label htmlFor="op-date">Date</Label>
                <Input
                  id="op-date"
                  type="date"
                  value={date}
                  max={todayISO(new Date(), tz)}
                  onChange={(e) => setDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="op-account">{withdrawal ? "Paid into" : "Paid from"}</Label>
              <Select value={counter} onValueChange={setCounter}>
                <SelectTrigger id="op-account" className="mt-1 w-full">
                  <SelectValue placeholder="Choose an account" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((a) => (
                    <SelectItem key={a.account_id} value={a.account_id}>
                      {a.name} · {formatPaise(a.balance_paise ?? 0)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {withdrawal ? (
              <>
                <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                  <div>
                    <p className="text-sm font-medium">Redeem everything</p>
                    <p className="text-xs text-muted-foreground">
                      Releases the whole remaining cost basis and closes the position.
                    </p>
                  </div>
                  <Switch checked={full} onCheckedChange={setFull} aria-label="Redeem everything" />
                </div>
                {!full && (
                  <div>
                    <Label htmlFor="op-units">Units sold</Label>
                    <Input
                      id="op-units"
                      inputMode="decimal"
                      value={units}
                      onChange={(e) => setUnits(e.target.value)}
                      className="mt-1"
                      placeholder={unitsHeld !== null ? `You hold ${unitsHeld}` : "Units sold"}
                    />
                    {partialNeedsUnits && (
                      <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                        Earlier contributions are missing units, so a partial redemption cannot work
                        out its cost. Add the missing units, or redeem everything.
                      </p>
                    )}
                    {unitsHeld !== null && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Cost is released at the weighted average of your contributions; realized
                        gain is proceeds minus that cost.
                      </p>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div>
                <Label htmlFor="op-units">Units received (optional)</Label>
                <Input
                  id="op-units"
                  inputMode="decimal"
                  value={units}
                  onChange={(e) => setUnits(e.target.value)}
                  className="mt-1"
                  placeholder="Leave empty and add later"
                />
              </div>
            )}
            <div>
              <Label htmlFor="op-note">Note</Label>
              <Input
                id="op-note"
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
                className="mt-1"
              />
            </div>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />}
                {withdrawal ? "Record redemption" : "Record contribution"}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ValuationDialog({
  userId,
  tz,
  holding,
  onClose,
}: {
  userId: string;
  tz: string;
  holding: Holding;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [value, setValue] = useState("");
  const [asOf, setAsOf] = useState(todayISO(new Date(), tz));
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      const valuePaise = optionalPaise(value, "the value");
      if (valuePaise === null)
        throw new EntryValidationError("Enter the current value of this holding");
      if (!asOf) throw new EntryValidationError("Choose the date the value was measured");
      if (asOf < holding.opened_on)
        throw new EntryValidationError("A valuation cannot predate the holding");
      const { error } = await supabase.from("investment_valuations").insert({
        user_id: userId,
        investment_id: holding.id,
        value_paise: valuePaise,
        as_of: asOf,
        note: note.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      invalidatePlanning(qc);
      toast.success("Value recorded");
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
          <DialogTitle>Record value · {holding.name}</DialogTitle>
          <DialogDescription>
            A manual valuation is the only source of market value. It never changes your ledger
            balances.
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
                <Label htmlFor="val-value">Current value ({activeCurrency()})</Label>
                <Input
                  id="val-value"
                  inputMode="decimal"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  className="mt-1"
                  autoFocus
                />
              </div>
              <div>
                <Label htmlFor="val-date">As on</Label>
                <Input
                  id="val-date"
                  type="date"
                  value={asOf}
                  min={holding.opened_on}
                  max={todayISO(new Date(), tz)}
                  onChange={(e) => setAsOf(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="val-note">Note</Label>
              <Input
                id="val-note"
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
                className="mt-1"
              />
            </div>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Save value
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function UnitsDialog({
  operation,
  onClose,
}: {
  operation: InvestmentOperationRow;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const [units, setUnits] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      const u = Number(units);
      if (!units.trim() || !Number.isFinite(u) || u <= 0)
        throw new EntryValidationError("Enter the units received, greater than zero");
      const { error } = await supabase.rpc("update_investment_operation_units", {
        p_request_id: requestId,
        p_operation_id: operation.id,
        p_units: u,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidatePlanning(qc);
      toast.success("Units added");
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
          <DialogTitle>Add units</DialogTitle>
          <DialogDescription>
            {formatPaise(operation.amount_paise)} contributed on {formatDate(operation.occurred_at)}
            . Units can be entered once.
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
              <Label htmlFor="units-value">Units received</Label>
              <Input
                id="units-value"
                inputMode="decimal"
                value={units}
                onChange={(e) => setUnits(e.target.value)}
                className="mt-1"
                autoFocus
              />
            </div>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Save units
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const SIP_FREQUENCIES = [
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
] as const;

export function SipDialog({
  userId,
  holding,
  tz,
  onClose,
}: {
  userId: string;
  holding: Holding;
  tz: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const accounts = useCounterAccounts(userId);
  const { data: categoryRows = [] } = useQuery(categoriesQuery(userId));
  const categories = sortWithOtherLast(
    categoryRows.filter((c) => c.kind === "expense" && !c.archived_at),
  );
  const [source, setSource] = useState(accounts[0]?.account_id ?? "");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState("");
  const chosenCategory =
    category || categories.find((c) => c.name === "Investments")?.id || categories[0]?.id || "";
  const [frequency, setFrequency] = useState<(typeof SIP_FREQUENCIES)[number]["value"]>("monthly");
  const [startDate, setStartDate] = useState(todayISO(new Date(), tz));
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!source) throw new EntryValidationError("Choose the account the SIP is paid from");
      const amountPaise = optionalPaise(amount, "the SIP amount");
      if (amountPaise === null || amountPaise <= 0)
        throw new EntryValidationError("Enter the SIP amount");
      if (!startDate || startDate < todayISO(new Date(), tz))
        throw new EntryValidationError("Choose a first contribution date from today onwards");
      if (!chosenCategory)
        throw new EntryValidationError("Add an expense category first, then schedule the SIP");
      const { error } = await supabase.rpc("create_investment_sip_rule", {
        p_request_id: requestId,
        p_investment_id: holding.id,
        p_source_account_id: source,
        p_amount_paise: amountPaise,
        p_frequency: frequency,
        p_start_date: startDate,
        p_auto_post: false,
        p_category_id: chosenCategory,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidatePlanning(qc);
      toast.success("SIP scheduled — confirm each contribution when it is paid");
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
          <DialogTitle>SIP · {holding.name}</DialogTitle>
          <DialogDescription>
            Upcoming contributions wait for confirmation and never change balances by themselves.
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
                <Label htmlFor="sip-amount">Amount ({activeCurrency()})</Label>
                <Input
                  id="sip-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="mt-1"
                  autoFocus
                />
              </div>
              <div>
                <Label htmlFor="sip-frequency">Every</Label>
                <Select
                  value={frequency}
                  onValueChange={(v) =>
                    setFrequency(v as (typeof SIP_FREQUENCIES)[number]["value"])
                  }
                >
                  <SelectTrigger id="sip-frequency" className="mt-1 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SIP_FREQUENCIES.map((f) => (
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
                <Label htmlFor="sip-start">First contribution</Label>
                <Input
                  id="sip-start"
                  type="date"
                  value={startDate}
                  min={todayISO(new Date(), tz)}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="sip-source">Paid from</Label>
                <Select value={source} onValueChange={setSource}>
                  <SelectTrigger id="sip-source" className="mt-1 w-full">
                    <SelectValue placeholder="Choose an account" />
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.map((a) => (
                      <SelectItem key={a.account_id} value={a.account_id}>
                        {a.name} · {formatPaise(a.balance_paise ?? 0)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label htmlFor="sip-category">Category</Label>
              <Select value={chosenCategory} onValueChange={setCategory}>
                <SelectTrigger id="sip-category" className="mt-1 w-full">
                  <SelectValue placeholder="Choose a category" />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Used to classify each contribution when it is recorded.
              </p>
            </div>
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Create SIP
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
