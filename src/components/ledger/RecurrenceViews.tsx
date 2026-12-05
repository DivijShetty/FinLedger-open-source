import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { useRequestId } from "@/hooks/use-request-id";
import { supabase } from "@/lib/supabase";
import { formatDate, nowTime, todayISO, zonedToISO } from "@/lib/dates";
import { errorMessage, isDefinitiveError } from "@/lib/ledger";
import { activeCurrency, formatPaise, parseRupeesToPaise } from "@/lib/money";
import {
  LEDGER_KEYS,
  balancesQuery,
  categoriesQuery,
  upcomingQuery,
  recurrenceRulesQuery,
  type RecurrenceRule,
  type RecurringUpcoming,
} from "@/lib/queries";
import {
  nextDateByRule,
  occurrenceTitle,
  isSipOccurrence,
  scheduleSummary,
} from "@/lib/recurrence";
import { cn } from "@/lib/utils";

function invalidate(qc: ReturnType<typeof useQueryClient>) {
  LEDGER_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}

function paiseToInput(p: number | null): string {
  if (p === null) return "";
  const r = Math.floor(p / 100);
  const f = p % 100;
  return f === 0 ? String(r) : `${r}.${String(f).padStart(2, "0")}`;
}

export function UpcomingList({ userId, tz }: { userId: string; tz: string }) {
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery(upcomingQuery(userId));
  const [confirming, setConfirming] = useState<RecurringUpcoming | null>(null);
  const [early, setEarly] = useState<RecurringUpcoming | null>(null);
  const [postponing, setPostponing] = useState<RecurringUpcoming | null>(null);
  const [skipping, setSkipping] = useState<RecurringUpcoming | null>(null);
  const [busy, setBusy] = useState(false);

  const skip = async () => {
    if (!skipping) return;
    setBusy(true);
    const { error } = await supabaseCall({
      name: "skip_occurrence",
      args: { p_occurrence_id: skipping.occurrence_id },
    });
    setBusy(false);
    if (error) {
      toast.error(errorMessage(error));
      return;
    }
    setSkipping(null);
    invalidate(qc);
    toast.success("Scheduled payment skipped");
  };

  if (isLoading)
    return (
      <div className="flex justify-center p-10">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    );
  if (isError)
    return (
      <div className="rounded-xl border p-6 text-sm">
        Couldn't load upcoming activity.{" "}
        <Button variant="link" onClick={() => refetch()}>
          Try again
        </Button>
      </div>
    );
  if (!data || data.length === 0)
    return (
      <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        Nothing scheduled yet. Add an income or bill with <strong>Repeat</strong> turned on.
      </p>
    );

  return (
    <>
      <p className="mb-2 text-xs text-muted-foreground">
        Scheduled items do not affect balances until they are posted.
      </p>
      <ul className="divide-y rounded-xl border bg-card">
        {data.map((row) => {
          const due = new Date(row.due_at).getTime() < Date.now();
          return (
            <li key={row.occurrence_id} className="space-y-2 px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5 font-medium">
                    <CalendarClock className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{occurrenceTitle(row)}</span>
                    {row.auto_post ? (
                      <Badge variant="secondary">Automatic</Badge>
                    ) : (
                      <Badge variant="outline">Confirm first</Badge>
                    )}
                    {due && (
                      <Badge variant="destructive" className="bg-destructive/10 text-destructive">
                        Overdue
                      </Badge>
                    )}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {formatDate(row.scheduled_date ?? row.local_date, tz)} ·{" "}
                    {isSipOccurrence(row)
                      ? `SIP contribution · ${row.account_name} → ${row.investment_name ?? "investment"}`
                      : `${row.type === "income" ? "Income" : "Expense"} · ${row.account_name}${
                          row.category_name ? ` · ${row.category_name}` : ""
                        }`}
                  </p>
                  {row.last_error && <p className="text-xs text-destructive">{row.last_error}</p>}
                </div>
                <p
                  className={cn(
                    "shrink-0 text-right text-sm tabular-nums",
                    row.type === "income" && "text-positive",
                  )}
                >
                  {row.amount_paise !== null
                    ? formatPaise(row.amount_paise)
                    : row.is_variable
                      ? "Amount varies"
                      : "—"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {due ? (
                  <Button size="sm" onClick={() => setConfirming(row)}>
                    Confirm
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => setEarly(row)}>
                    Record now
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setPostponing(row)}>
                  Postpone
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSkipping(row)}>
                  Skip
                </Button>
              </div>
              {!due && (
                <p className="text-xs text-muted-foreground">
                  Not due until {formatDate(row.scheduled_date ?? row.local_date, tz)}. Confirm
                  becomes available on the scheduled date; use Record now if you already paid or
                  received it.
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {confirming && (
        <ConfirmDialog
          key={confirming.occurrence_id}
          row={confirming}
          onClose={() => setConfirming(null)}
        />
      )}
      {early && (
        <EarlyRecordDialog key={early.occurrence_id} row={early} onClose={() => setEarly(null)} />
      )}
      {postponing && (
        <PostponeDialog
          key={postponing.occurrence_id}
          row={postponing}
          onClose={() => setPostponing(null)}
        />
      )}
      <AlertDialog open={Boolean(skipping)} onOpenChange={(o) => !o && setSkipping(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Skip this payment?</AlertDialogTitle>
            <AlertDialogDescription>
              Only this scheduled payment is skipped. The rest of the schedule stays unchanged.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void skip();
              }}
            >
              Skip
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ConfirmDialog({ row, onClose }: { row: RecurringUpcoming; onClose: () => void }) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const [amount, setAmount] = useState(paiseToInput(row.amount_paise));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const paise = parseRupeesToPaise(amount);
    if (paise === null || paise <= 0) {
      setError("Enter an amount greater than zero");
      return;
    }
    setPending(true);
    const { error: rpcError } = await supabaseCall({
      name: "confirm_occurrence",
      args: { p_request_id: requestId, p_occurrence_id: row.occurrence_id, p_amount_paise: paise },
    });
    setPending(false);
    if (rpcError) {
      if (isDefinitiveError(rpcError)) renew();
      setError(errorMessage(rpcError));
      return;
    }
    invalidate(qc);
    toast.success(isSipOccurrence(row) ? "SIP contribution recorded" : "Occurrence recorded");
    onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="gap-3 p-5 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {isSipOccurrence(row) ? "Confirm SIP contribution" : `Confirm scheduled ${row.type}`}
          </DialogTitle>
          <DialogDescription>
            {occurrenceTitle(row)} ·{" "}
            {formatDate(row.scheduled_date ?? row.local_date, row.timezone)}
          </DialogDescription>
        </DialogHeader>
        <div>
          <Label htmlFor="occ-amount">Amount ({activeCurrency()})</Label>
          <Input
            id="occ-amount"
            autoFocus
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="mt-1"
          />
          {row.is_variable && (
            <p className="mt-1 text-xs text-muted-foreground">
              This rule expects a variable amount. Enter the amount for this occurrence.
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={pending}>
            {pending && <Loader2 className="size-4 animate-spin" />} Record
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EarlyRecordDialog({ row, onClose }: { row: RecurringUpcoming; onClose: () => void }) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const [amount, setAmount] = useState(paiseToInput(row.amount_paise));
  const [when, setWhen] = useState(
    () => `${todayISO(new Date(), row.timezone)}T${nowTime(new Date(), row.timezone)}`,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const paise = parseRupeesToPaise(amount);
    if (paise === null || paise <= 0) {
      setError("Enter an amount greater than zero");
      return;
    }
    const [date, time] = when.split("T");
    if (!date || !time) {
      setError("Choose when you actually paid or received this");
      return;
    }
    const occurredAt = zonedToISO(date, time, row.timezone);
    if (!occurredAt || new Date(occurredAt).getTime() > Date.now()) {
      setError("The actual date and time cannot be in the future");
      return;
    }
    setPending(true);
    const { error: rpcError } = await supabaseCall({
      name: "confirm_occurrence",
      args: {
        p_request_id: requestId,
        p_occurrence_id: row.occurrence_id,
        p_amount_paise: paise,
        p_occurred_at: occurredAt,
      },
    });
    setPending(false);
    if (rpcError) {
      if (isDefinitiveError(rpcError)) renew();
      setError(errorMessage(rpcError));
      return;
    }
    invalidate(qc);
    toast.success("Recorded now; the scheduled date is kept for reconciliation");
    onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="gap-3 p-5 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {isSipOccurrence(row)
              ? "Record this SIP contribution now"
              : `Record this ${row.type} now`}
          </DialogTitle>
          <DialogDescription>
            Actually paid or received before{" "}
            {formatDate(row.scheduled_date ?? row.local_date, row.timezone)}? Record the real date
            and time. The scheduled occurrence stays for reconciliation.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="early-amount">Amount ({activeCurrency()})</Label>
            <Input
              id="early-amount"
              autoFocus
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="mt-1"
            />
            {row.is_variable && (
              <p className="mt-1 text-xs text-muted-foreground">
                This rule expects a variable amount. Enter the amount for this occurrence.
              </p>
            )}
          </div>
          <div>
            <Label htmlFor="early-when">Actual date and time</Label>
            <Input
              id="early-when"
              type="datetime-local"
              max={`${todayISO(new Date(), row.timezone)}T${nowTime(new Date(), row.timezone)}`}
              value={when}
              onChange={(e) => setWhen(e.target.value)}
              className="mt-1"
            />
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={pending}>
            {pending && <Loader2 className="size-4 animate-spin" />} Record
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PostponeDialog({ row, onClose }: { row: RecurringUpcoming; onClose: () => void }) {
  const qc = useQueryClient();
  const [to, setTo] = useState(() => addDays(row.scheduled_date ?? row.local_date, 1));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setPending(true);
    const { error: rpcError } = await supabaseCall({
      name: "postpone_occurrence",
      args: { p_occurrence_id: row.occurrence_id, p_to: to },
    });
    setPending(false);
    if (rpcError) {
      setError(errorMessage(rpcError));
      return;
    }
    invalidate(qc);
    toast.success("Payment moved");
    onClose();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="gap-3 p-5 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Move this payment</DialogTitle>
          <DialogDescription>
            Only this payment moves. The rest of the schedule keeps its original dates.
          </DialogDescription>
        </DialogHeader>
        <div>
          <Label htmlFor="occ-date">New date</Label>
          <Input
            id="occ-date"
            type="date"
            min={addDays(row.local_date, 1)}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="mt-1"
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={pending || !to}>
            {pending && <Loader2 className="size-4 animate-spin" />} Postpone
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RulesList({ userId, tz }: { userId: string; tz: string }) {
  const qc = useQueryClient();
  const { data: rules, isLoading, isError, refetch } = useQuery(recurrenceRulesQuery(userId));
  const { data: upcoming = [] } = useQuery(upcomingQuery(userId));
  const { data: accounts = [] } = useQuery(balancesQuery(userId));
  const { data: categories = [] } = useQuery(categoriesQuery(userId));
  const [ending, setEnding] = useState<RecurrenceRule | null>(null);
  const [busy, setBusy] = useState(false);

  const next = nextDateByRule(upcoming);
  const accName = new Map(accounts.map((a) => [a.account_id, a.name]));
  const catName = new Map(categories.map((c) => [c.id, c.name]));

  const setStatus = async (rule: RecurrenceRule, status: "active" | "paused" | "ended") => {
    setBusy(true);
    const { error } = await supabaseCall({
      name: "set_recurrence_status",
      args: { p_rule_id: rule.id, p_status: status },
    });
    setBusy(false);
    if (error) {
      toast.error(errorMessage(error));
      return;
    }
    invalidate(qc);
    toast.success(
      status === "paused"
        ? "Repeating item paused"
        : status === "ended"
          ? "Repeating item stopped"
          : "Repeating item resumed",
    );
  };

  if (isLoading)
    return (
      <div className="flex justify-center p-10">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
      </div>
    );
  if (isError)
    return (
      <div className="rounded-xl border p-6 text-sm">
        Couldn't load repeating items.{" "}
        <Button variant="link" onClick={() => refetch()}>
          Try again
        </Button>
      </div>
    );
  if (!rules || rules.length === 0)
    return (
      <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">
        Nothing repeats yet. Turn on <strong>Repeat</strong> while adding an income or bill.
      </p>
    );

  return (
    <>
      <ul className="divide-y rounded-xl border bg-card">
        {rules.map((rule) => {
          const nextDate = next.get(rule.id);
          const isSip = rule.investment_id !== null;
          const title = isSip
            ? rule.description || "Investment SIP"
            : rule.merchant ||
              catName.get(rule.category_id) ||
              (rule.type === "income" ? "Income" : "Expense");
          return (
            <li key={rule.id} className="space-y-2 px-4 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5 font-medium">
                    <span className="truncate">{title}</span>
                    <Badge variant={rule.status === "active" ? "default" : "secondary"}>
                      {rule.status === "active"
                        ? "Active"
                        : rule.status === "paused"
                          ? "Paused"
                          : "Ended"}
                    </Badge>
                    <Badge variant="outline">
                      {rule.auto_post ? "Automatic" : "Confirm first"}
                    </Badge>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {scheduleSummary(rule)} · {accName.get(rule.account_id) ?? "Account"}
                    {!isSip && catName.get(rule.category_id)
                      ? ` · ${catName.get(rule.category_id)}`
                      : ""}
                    {isSip ? " · SIP contribution" : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {rule.status === "ended"
                      ? "No further occurrences"
                      : nextDate
                        ? `Next: ${formatDate(nextDate, tz)}`
                        : "Next date pending"}
                  </p>
                </div>
                <p
                  className={cn(
                    "shrink-0 text-right text-sm tabular-nums",
                    rule.type === "income" && "text-positive",
                  )}
                >
                  {rule.is_variable
                    ? "Amount varies"
                    : rule.amount_paise !== null
                      ? formatPaise(rule.amount_paise)
                      : "—"}
                </p>
              </div>
              {rule.status !== "ended" && (
                <div className="flex flex-wrap gap-2">
                  {rule.status === "active" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void setStatus(rule, "paused")}
                    >
                      Pause
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void setStatus(rule, "active")}
                    >
                      Resume
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setEnding(rule)}>
                    Stop
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <AlertDialog open={Boolean(ending)} onOpenChange={(o) => !o && setEnding(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop repeating this item?</AlertDialogTitle>
            <AlertDialogDescription>
              Future scheduled payments are removed and no new ones are created. Transactions
              already recorded stay in your ledger.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                if (ending) void setStatus(ending, "ended").then(() => setEnding(null));
              }}
            >
              Stop repeating
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

type RecurrenceCall =
  | { name: "skip_occurrence"; args: { p_occurrence_id: string } }
  | {
      name: "confirm_occurrence";
      args: {
        p_request_id: string;
        p_occurrence_id: string;
        p_amount_paise: number;
        p_occurred_at?: string;
      };
    }
  | { name: "postpone_occurrence"; args: { p_occurrence_id: string; p_to: string } }
  | {
      name: "set_recurrence_status";
      args: { p_rule_id: string; p_status: "active" | "paused" | "ended" };
    };

// Thin wrapper so the wrappers above stay readable.
async function supabaseCall(call: RecurrenceCall): Promise<{ error: unknown }> {
  switch (call.name) {
    case "skip_occurrence": {
      const { error } = await supabase.rpc("skip_occurrence", call.args);
      return { error };
    }
    case "confirm_occurrence": {
      const { error } = await supabase.rpc("confirm_occurrence", call.args);
      return { error };
    }
    case "postpone_occurrence": {
      const { error } = await supabase.rpc("postpone_occurrence", call.args);
      return { error };
    }
    case "set_recurrence_status": {
      const { error } = await supabase.rpc("set_recurrence_status", call.args);
      return { error };
    }
  }
}
