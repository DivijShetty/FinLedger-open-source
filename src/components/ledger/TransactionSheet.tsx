import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { toast } from "sonner";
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/lib/supabase";
import { useRequestId } from "@/hooks/use-request-id";
import { APP_TIMEZONE, todayISO, formatDate, nowTime, zonedParts, zonedToISO } from "@/lib/dates";
import { FREQUENCY_OPTIONS } from "@/lib/recurrence";
import type { Database } from "@/integrations/supabase/types";
import {
  EntryValidationError,
  buildEntries,
  displayAmount,
  errorMessage,
  isDefinitiveError,
  refundRemaining,
  type EntryType,
} from "@/lib/ledger";
import { formatPaise, parseRupeesToPaise } from "@/lib/money";
import {
  LEDGER_KEYS,
  balancesQuery,
  categoriesQuery,
  preferencesQuery,
  recentCategoriesQuery,
  refundsOfQuery,
  type TxnRow,
} from "@/lib/queries";
import { cn } from "@/lib/utils";

const TYPES: { value: EntryType; label: string }[] = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income" },
  { value: "transfer", label: "Transfer" },
];

type Frequency = Database["public"]["Enums"]["recurrence_frequency"];

type RuleLink = {
  requestId: string;
  transactionId: string;
  frequency: Frequency;
  intervalCount: number;
  endDate: string | null;
  autoPost: boolean;
};

async function linkRuleCall(p: RuleLink): Promise<string | null> {
  const { error } = await supabase.rpc("create_recurring_rule_from_transaction", {
    p_request_id: p.requestId,
    p_transaction_id: p.transactionId,
    p_frequency: p.frequency,
    p_interval_count: p.intervalCount,
    p_auto_post: p.autoPost,
    ...(p.endDate ? { p_end_date: p.endDate } : {}),
  });
  return error ? error.message : null;
}

function paiseToInput(p: number): string {
  const r = Math.floor(p / 100);
  const f = p % 100;
  return f === 0 ? String(r) : `${r}.${String(f).padStart(2, "0")}`;
}

export function TransactionSheet({
  userId,
  open,
  onOpenChange,
  edit,
  refundSource,
}: {
  userId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  edit: TxnRow | null;
  refundSource: TxnRow | null;
}) {
  const blocked = useRef(false);
  const closeSafely = (o: boolean) => {
    if (!o && blocked.current) {
      toast.error("Resolve this submission before closing. Retry if the connection failed.");
      return;
    }
    onOpenChange(o);
  };
  return (
    <Sheet open={open} onOpenChange={closeSafely}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-xl p-0 sm:bottom-4 sm:rounded-xl"
      >
        <SheetHeader className="px-4 pb-0 pt-4">
          <SheetTitle>
            {edit ? "Edit transaction" : refundSource ? "Record refund" : "Add transaction"}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {edit
              ? "Update the details of this transaction."
              : refundSource
                ? "Return money from this expense into an account."
                : "Record money in or out of your accounts."}
          </SheetDescription>
        </SheetHeader>
        {open && (
          <TransactionForm
            key={edit?.id ?? refundSource?.id ?? "new"}
            userId={userId}
            edit={edit}
            refundSource={refundSource}
            onDone={() => {
              blocked.current = false;
              onOpenChange(false);
            }}
            onBlocked={(v) => {
              blocked.current = v;
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function TransactionForm({
  userId,
  edit,
  refundSource,
  onDone,
  onBlocked,
}: {
  userId: string;
  edit: TxnRow | null;
  refundSource: TxnRow | null;
  onDone: () => void;
  onBlocked: (v: boolean) => void;
}) {
  const qc = useQueryClient();
  const { data: accounts = [] } = useQuery(balancesQuery(userId));
  const { data: categories = [] } = useQuery(categoriesQuery(userId));
  const { data: recent = [] } = useQuery(recentCategoriesQuery(userId));
  const { data: prefs } = useQuery(preferencesQuery(userId));
  const tz = prefs?.timezone ?? APP_TIMEZONE;
  const [requestId, renewRequestId] = useRequestId();

  const editEntries = (edit?.transaction_entries ?? []).map((e) => ({
    ...e,
    amount_paise: Number(e.amount_paise),
  }));
  const sourceEntries = (refundSource?.transaction_entries ?? []).map((e) => ({
    ...e,
    amount_paise: Number(e.amount_paise),
  }));
  const { data: sourceRefunds = [], isSuccess: sourceRefundsLoaded } = useQuery({
    ...refundsOfQuery(userId, refundSource?.id ?? ""),
    enabled: Boolean(refundSource),
  });
  const sourceRefunded = sourceRefunds
    .filter((r) => r.status === "posted")
    .reduce(
      (s, r) =>
        s +
        displayAmount(
          r.type,
          r.transaction_entries.map((e) => ({ ...e, amount_paise: Number(e.amount_paise) })),
        ),
      0,
    );
  const sourceRemaining = refundRemaining(displayAmount("expense", sourceEntries), sourceRefunded);
  const [type, setType] = useState<EntryType>(
    (edit?.type as EntryType) ?? (refundSource ? "refund" : "expense"),
  );
  const [amount, setAmount] = useState(
    edit ? paiseToInput(displayAmount(edit.type, editEntries)) : "",
  );
  const [accountId, setAccountId] = useState<string>(() => {
    if (edit)
      return (
        (edit.type === "transfer" ? editEntries.find((e) => e.amount_paise < 0) : editEntries[0])
          ?.account_id ?? ""
      );
    return refundSource ? (sourceEntries[0]?.account_id ?? "") : "";
  });
  const [toAccountId, setToAccountId] = useState(
    edit?.type === "transfer"
      ? (editEntries.find((e) => e.amount_paise > 0)?.account_id ?? "")
      : "",
  );
  const [categoryId, setCategoryId] = useState(
    edit?.category_id ?? refundSource?.category_id ?? "",
  );
  const [refundOf, setRefundOf] = useState(edit?.refund_of_id ?? refundSource?.id ?? "");
  const [date, setDate] = useState(() =>
    edit ? zonedParts(edit.occurred_at, tz).date : todayISO(new Date(), tz),
  );
  const [time, setTime] = useState(() =>
    edit ? zonedParts(edit.occurred_at, tz).time : nowTime(new Date(), tz),
  );
  const [merchant, setMerchant] = useState(edit?.merchant ?? "");
  const [description, setDescription] = useState(edit?.description ?? "");
  const [paymentMethod, setPaymentMethod] = useState(edit?.payment_method ?? "");
  const [showMore, setShowMore] = useState(
    Boolean(edit?.merchant || edit?.description || edit?.payment_method),
  );
  // Older entries were stored with an artificial noon; never present that as an actual time.
  const [exactTime, setExactTime] = useState(edit ? edit.time_precision !== "date" : true);
  const [repeat, setRepeat] = useState(false);
  const [frequency, setFrequency] = useState<Frequency>("monthly");
  const [intervalCount, setIntervalCount] = useState(1);
  const [endDate, setEndDate] = useState("");
  const [autoPost, setAutoPost] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const [uncertain, setUncertain] = useState(false);

  // Ordinary entries only go to active accounts; an edit or refund may keep its original (possibly archived) accounts.
  const keep = new Set([...editEntries, ...sourceEntries].map((e) => e.account_id));
  const usable = accounts.filter((a) => !a.archived_at || keep.has(a.account_id));

  useEffect(() => {
    if (accountId || usable.length === 0) return;
    const pref = prefs?.default_account_id;
    setAccountId(
      usable.find((a) => a.account_id === pref)?.account_id ?? usable[0]?.account_id ?? "",
    );
  }, [accountId, usable, prefs]);

  const kind = type === "income" ? "income" : "expense";
  const catOptions = useMemo(() => {
    const list = categories.filter(
      (c) => c.kind === kind && (!c.archived_at || c.id === categoryId),
    );
    const rank = new Map(recent.map((id, i) => [id, i]));
    return [...list].sort(
      (a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999) || a.name.localeCompare(b.name),
    );
  }, [categories, kind, recent, categoryId]);
  useEffect(() => {
    if (categoryId || edit || type === "transfer" || uncertain) return;
    const last = recent.find((id) => catOptions.some((c) => c.id === id));
    if (last) setCategoryId(last);
  }, [recent, catOptions, categoryId, edit, type, uncertain]);
  const chips = catOptions.slice(0, 8);
  const selectedNotInChips = categoryId && !chips.some((c) => c.id === categoryId);

  const prefilled = useRef(false);
  useEffect(() => {
    if (!refundSource || prefilled.current || amount !== "" || sourceRemaining <= 0) return;
    prefilled.current = true;
    setAmount(paiseToInput(sourceRemaining));
  }, [refundSource, sourceRemaining, amount]);

  // The preference row loads after first render; re-derive the entry date and
  // time once in the user's own timezone instead of assuming Asia/Kolkata.
  const zonedInit = useRef(false);
  useEffect(() => {
    if (!prefs || zonedInit.current) return;
    zonedInit.current = true;
    if (edit) {
      const p = zonedParts(edit.occurred_at, prefs.timezone);
      setDate(p.date);
      setTime(p.time);
    } else {
      setDate(todayISO(new Date(), prefs.timezone));
      setTime(nowTime(new Date(), prefs.timezone));
    }
  }, [prefs, edit]);

  const attemptRuleLink = async (p: RuleLink): Promise<string | null> => {
    const message = await linkRuleCall(p);
    if (message) return message;
    const { error: syncError } = await supabase.rpc("recurrence_sync");
    return syncError ? syncError.message : null;
  };

  const offerRuleRetry = (p: RuleLink, message: string) => {
    toast.error("Transaction saved, but the repeat rule wasn't created.", {
      description: message,
      duration: 15000,
      action: {
        label: "Retry",
        onClick: async () => {
          const retryMessage = await attemptRuleLink(p);
          if (retryMessage) {
            offerRuleRetry(p, retryMessage);
            return;
          }
          toast.success("Repeat rule created");
          LEDGER_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
        },
      },
    });
  };

  const save = useMutation({
    mutationFn: async (_again: boolean) => {
      onBlocked(true);
      const paise = parseRupeesToPaise(amount);
      if (paise === null || paise <= 0)
        throw new EntryValidationError("Enter an amount greater than zero, with up to 2 decimals");
      if (type !== "transfer" && !categoryId) throw new EntryValidationError("Choose a category");
      if (!date) throw new EntryValidationError("Choose a date");
      if (exactTime && !time) throw new EntryValidationError("Choose a time");
      if (
        !uncertain &&
        type === "refund" &&
        refundSource &&
        sourceRefundsLoaded &&
        paise > sourceRemaining
      )
        throw new EntryValidationError(
          `Only ${formatPaise(sourceRemaining)} of that expense can still be refunded`,
        );
      const entries = buildEntries(type, paise, accountId, toAccountId);
      // Editing a date-only entry keeps its stored instant unless the date itself changed.
      const occurredAt = exactTime
        ? zonedToISO(date, time, tz)
        : edit && zonedParts(edit.occurred_at, tz).date === date
          ? edit.occurred_at
          : zonedToISO(date, "12:00", tz);
      const common = {
        p_request_id: requestId,
        p_occurred_at: occurredAt,
        p_entries: entries,
        p_time_precision: exactTime ? "exact" : "date",
        ...(type !== "transfer" ? { p_category_id: categoryId } : {}),
        ...(merchant.trim() ? { p_merchant: merchant.trim() } : {}),
        ...(paymentMethod.trim() ? { p_payment_method: paymentMethod.trim() } : {}),
        ...(description.trim() ? { p_description: description.trim() } : {}),
      };
      let postedId: string | null = null;
      if (edit) {
        const { error } = await supabase.rpc("update_transaction", { ...common, p_id: edit.id });
        if (error) throw error;
      } else {
        const { data, error } = await supabase.rpc("post_transaction", {
          ...common,
          p_type: type,
          ...(type === "refund" && refundOf ? { p_refund_of_id: refundOf } : {}),
        });
        if (error) throw error;
        postedId = data as string;
      }

      // The server links the saved transaction as the rule's first occurrence; a
      // failure here never loses the transaction and can be retried with the same id.
      let ruleFailure: { params: RuleLink; message: string } | null = null;
      if (!edit && postedId && repeat && (type === "expense" || type === "income")) {
        const params: RuleLink = {
          requestId: crypto.randomUUID(),
          transactionId: postedId,
          frequency,
          intervalCount,
          endDate: endDate || null,
          autoPost,
        };
        const message = await attemptRuleLink(params);
        if (message) ruleFailure = { params, message };
      }
      return { ruleFailure };
    },
    onSuccess: (res, again) => {
      renewRequestId();
      setFormError(null);
      setUncertain(false);
      onBlocked(false);
      LEDGER_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      if (res.ruleFailure) offerRuleRetry(res.ruleFailure.params, res.ruleFailure.message);
      else toast.success(edit ? "Transaction updated" : "Transaction saved");
      if (!edit) {
        setRepeat(false);
        setAutoPost(false);
        setEndDate("");
      }
      if (again) {
        setAmount("");
        setMerchant("");
        setDescription("");
        setRefundOf("");
        amountRef.current?.focus();
      } else onDone();
    },
    onError: (err) => {
      // Local validation and server rejections mean nothing was saved: the next attempt is a new request.
      // A network failure keeps the same request id so a retry can't double-post.
      if (err instanceof EntryValidationError) {
        onBlocked(false);
        setFormError(err.message);
      } else if (isDefinitiveError(err)) {
        renewRequestId();
        onBlocked(false);
        setUncertain(false);
        setFormError(errorMessage(err));
      } else {
        // Freeze inputs and prevent dismissal until this same request has a definitive outcome.
        setUncertain(true);
        onBlocked(true);
        setFormError(errorMessage(err));
      }
    },
  });

  const accountLabel = (a: (typeof accounts)[number]) =>
    `${a.name}${a.archived_at ? " (archived)" : ""}`;

  const occurredPreview =
    date && (exactTime ? time : true) ? zonedToISO(date, exactTime ? time : "12:00", tz) : "";
  const futureEntry =
    !edit && Boolean(occurredPreview) && new Date(occurredPreview).getTime() > Date.now();

  if (accounts.length === 0)
    return <p className="p-4 text-sm text-muted-foreground">Add an account first.</p>;

  return (
    <form
      className="space-y-4 p-4 pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!save.isPending) save.mutate(false);
      }}
    >
      <fieldset
        disabled={save.isPending || uncertain}
        className="min-w-0 space-y-4 disabled:opacity-70"
      >
        {!edit && type !== "refund" && (
          <div
            role="tablist"
            aria-label="Transaction type"
            className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1"
          >
            {TYPES.map((t) => (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={type === t.value}
                onClick={() => {
                  setType(t.value);
                  setCategoryId("");
                  setRefundOf("");
                  setFormError(null);
                }}
                className={cn(
                  "min-h-10 rounded-md text-sm font-medium text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring",
                  type === t.value && "bg-background text-foreground shadow-xs",
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}

        <div>
          <Label htmlFor="txn-amount">Amount (₹)</Label>
          <Input
            id="txn-amount"
            ref={amountRef}
            autoFocus
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="mt-1 h-14 text-2xl font-semibold tabular-nums"
          />
        </div>

        {type === "refund" && !edit && (
          <div className="flex items-start justify-between gap-3 rounded-lg bg-muted p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Refund for</p>
              <p className="truncate text-sm text-muted-foreground">
                {refundSource
                  ? `${formatDate(refundSource.occurred_at, tz)} · ${refundSource.merchant || refundSource.categories?.name || "Expense"}${sourceRefundsLoaded ? ` · ${formatPaise(sourceRemaining)} left` : ""}`
                  : "Original expense"}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setType("expense");
                setRefundOf("");
              }}
            >
              Cancel
            </Button>
          </div>
        )}

        <div className={cn("grid gap-3", type === "transfer" && "sm:grid-cols-2")}>
          <div>
            <Label>
              {type === "transfer" ? "From" : type === "expense" ? "Paid from" : "Received into"}
            </Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger className="mt-1 w-full" aria-label="Account">
                <SelectValue placeholder="Account" />
              </SelectTrigger>
              <SelectContent>
                {usable.map((a) => (
                  <SelectItem key={a.account_id} value={a.account_id}>
                    {accountLabel(a)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {type === "transfer" && (
            <div>
              <Label>To</Label>
              <Select value={toAccountId} onValueChange={setToAccountId}>
                <SelectTrigger className="mt-1 w-full" aria-label="To account">
                  <SelectValue placeholder="Account" />
                </SelectTrigger>
                <SelectContent>
                  {usable
                    .filter((a) => a.account_id !== accountId)
                    .map((a) => (
                      <SelectItem key={a.account_id} value={a.account_id}>
                        {accountLabel(a)}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        {type !== "transfer" && (
          <fieldset>
            <legend className="text-sm font-medium">Category</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {chips.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={categoryId === c.id}
                  onClick={() => setCategoryId(c.id)}
                  className={cn(
                    "min-h-9 rounded-full border px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring",
                    categoryId === c.id
                      ? "border-primary bg-primary text-primary-foreground"
                      : "hover:bg-muted",
                  )}
                >
                  {c.name}
                </button>
              ))}
              {catOptions.length > chips.length && (
                <Select value={selectedNotInChips ? categoryId : ""} onValueChange={setCategoryId}>
                  <SelectTrigger
                    className={cn(
                      "h-9 w-auto rounded-full",
                      selectedNotInChips && "border-primary",
                    )}
                    aria-label="More categories"
                  >
                    <SelectValue placeholder="More…" />
                  </SelectTrigger>
                  <SelectContent>
                    {catOptions.slice(chips.length).map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </fieldset>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="txn-date">Date</Label>
            <Input
              id="txn-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="mt-1"
            />
          </div>
          {exactTime ? (
            <div>
              <Label htmlFor="txn-time">Time</Label>
              <Input
                id="txn-time"
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="mt-1"
              />
            </div>
          ) : (
            <div className="flex flex-col justify-end">
              <p className="text-xs text-muted-foreground">
                This entry was saved as a date only. No exact time is recorded.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2 self-start"
                onClick={() => setExactTime(true)}
              >
                Add exact time
              </Button>
            </div>
          )}
        </div>

        {futureEntry && (
          <p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">
            Future-dated. It is recorded now, but won&apos;t affect balances, recent activity or
            summaries until {formatDate(occurredPreview, tz)}.
          </p>
        )}

        <button
          type="button"
          onClick={() => setShowMore((s) => !s)}
          aria-expanded={showMore}
          className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={cn("size-4 transition-transform", showMore && "rotate-180")} />{" "}
          More details
        </button>
        {showMore && (
          <div className="space-y-3">
            <div>
              <Label htmlFor="txn-merchant">Merchant / payee</Label>
              <Input
                id="txn-merchant"
                value={merchant}
                maxLength={120}
                onChange={(e) => setMerchant(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="txn-desc">Description</Label>
              <Input
                id="txn-desc"
                value={description}
                maxLength={500}
                onChange={(e) => setDescription(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="txn-pm">Payment method</Label>
              <Input
                id="txn-pm"
                value={paymentMethod}
                maxLength={40}
                placeholder="UPI, card, cash…"
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="mt-1"
              />
            </div>
            {!edit && (type === "expense" || type === "income") && (
              <div className="space-y-3 rounded-lg border p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <Label htmlFor="txn-repeat">Repeat this transaction</Label>
                    <p className="text-xs text-muted-foreground">
                      Creates a recurring rule from this {type}.
                    </p>
                  </div>
                  <Switch id="txn-repeat" checked={repeat} onCheckedChange={setRepeat} />
                </div>
                {repeat && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label htmlFor="txn-freq">Frequency</Label>
                        <Select
                          value={frequency}
                          onValueChange={(v) => setFrequency(v as Frequency)}
                        >
                          <SelectTrigger id="txn-freq" className="mt-1 w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {FREQUENCY_OPTIONS.map((f) => (
                              <SelectItem key={f.value} value={f.value}>
                                {f.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <Label htmlFor="txn-interval">Every</Label>
                        <Input
                          id="txn-interval"
                          type="number"
                          min={1}
                          max={24}
                          value={intervalCount}
                          onChange={(e) =>
                            setIntervalCount(Math.min(24, Math.max(1, Number(e.target.value) || 1)))
                          }
                          className="mt-1"
                        />
                      </div>
                    </div>
                    <div>
                      <Label htmlFor="txn-end">Ends (optional)</Label>
                      <Input
                        id="txn-end"
                        type="date"
                        min={date}
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="mt-1"
                      />
                    </div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Label htmlFor="txn-auto">Post automatically</Label>
                        <p className="text-xs text-muted-foreground">
                          Off by default. Automatic posting records expected activity; it does not
                          verify or make the payment.
                        </p>
                      </div>
                      <Switch id="txn-auto" checked={autoPost} onCheckedChange={setAutoPost} />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </fieldset>
      {formError && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {formError}
        </p>
      )}

      <div className="sticky bottom-0 z-10 -mx-4 -mb-4 flex flex-col-reverse gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:flex-row sm:justify-end">
        {!edit && !refundSource && (
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={() => save.mutate(true)}
          >
            Save and add another
          </Button>
        )}
        <Button type="submit" disabled={save.isPending}>
          {save.isPending && <Loader2 className="size-4 animate-spin" />}{" "}
          {uncertain ? "Retry submission" : "Save"}
        </Button>
      </div>
    </form>
  );
}
