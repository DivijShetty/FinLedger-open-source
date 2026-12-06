import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarClock, Loader2, Plus, RotateCcw, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { useRequestId } from "@/hooks/use-request-id";
import { formatDate, todayISO } from "@/lib/dates";
import { errorMessage } from "@/lib/ledger";
import { formatPaise } from "@/lib/money";
import {
  cashFlows,
  investmentKindLabel,
  xirrPct,
  type HoldingDerived,
  type Valuation,
} from "@/lib/investments";
import { frequencyLabel } from "@/lib/recurrence";
import {
  invalidateLedger,
  type InvestmentOperationRow,
  type RecurrenceRule,
  type RecurringUpcoming,
} from "@/lib/queries";
import { supabase } from "@/lib/supabase";
import { OperationDialog, SipDialog, UnitsDialog, ValuationDialog } from "./InvestmentForms";

type Mode = "contribute" | "redeem" | "value" | "sip" | null;

function Stat({ label, value, note }: { label: string; value: string; note?: string | undefined }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-medium tabular-nums">{value}</p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

export function InvestmentSheet({
  userId,
  tz,
  derived,
  operations,
  valuations,
  rule,
  upcoming,
  onClose,
}: {
  userId: string;
  tz: string;
  derived: HoldingDerived;
  operations: InvestmentOperationRow[];
  valuations: Valuation[];
  rule: RecurrenceRule | null;
  upcoming: RecurringUpcoming[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const [mode, setMode] = useState<Mode>(null);
  const [voiding, setVoiding] = useState<InvestmentOperationRow | null>(null);
  const [unitsFor, setUnitsFor] = useState<InvestmentOperationRow | null>(null);
  const [confirmStatus, setConfirmStatus] = useState<"closed" | "archived" | null>(null);
  const today = todayISO(new Date(), tz);
  const { holding } = derived;
  const active = holding.status === "active";

  const holdingOps = useMemo(
    () =>
      operations
        .filter((o) => o.investment_id === holding.id)
        .sort((a, b) =>
          a.occurred_at < b.occurred_at ? 1 : a.occurred_at > b.occurred_at ? -1 : 0,
        ),
    [operations, holding.id],
  );
  const holdingValuations = useMemo(
    () =>
      valuations
        .filter((v) => v.investment_id === holding.id)
        .sort((a, b) => (a.as_of < b.as_of ? 1 : a.as_of > b.as_of ? -1 : 0)),
    [valuations, holding.id],
  );
  const rate = useMemo(() => {
    const flows = cashFlows(holdingOps, new Set([holding.id]), derived.trackedPaise, today);
    return xirrPct(flows);
  }, [holdingOps, holding.id, derived.trackedPaise, today]);

  const nextSip = upcoming.find((u) => u.investment_id === holding.id) ?? null;

  const voidOp = useMutation({
    mutationFn: async (op: InvestmentOperationRow) => {
      const { error } = await supabase.rpc("void_investment_operation", {
        p_request_id: requestId,
        p_operation_id: op.id,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidateLedger(qc);
      toast.success("Investment entry voided");
      setVoiding(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const setStatus = useMutation({
    mutationFn: async (target: "active" | "closed" | "archived") => {
      const { error } = await supabase
        .from("investments")
        .update({
          status: target,
          closed_on: target === "closed" ? today : null,
        })
        .eq("id", holding.id);
      if (error) throw error;
    },
    onSuccess: (_d, target) => {
      invalidateLedger(qc);
      toast.success(
        target === "closed"
          ? "Holding closed"
          : target === "archived"
            ? "Holding archived"
            : "Holding reopened",
      );
      setConfirmStatus(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const endSip = useMutation({
    mutationFn: async () => {
      if (!rule) return;
      const { error } = await supabase.rpc("set_recurrence_status", {
        p_rule_id: rule.id,
        p_status: "ended",
      });
      if (error) throw error;
    },
    onSuccess: () => {
      invalidateLedger(qc);
      toast.success("SIP schedule ended");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2">
            {holding.name}
            <Badge variant="secondary">{investmentKindLabel(holding.kind)}</Badge>
            {holding.status !== "active" && (
              <Badge variant="outline">{holding.status === "closed" ? "Closed" : "Archived"}</Badge>
            )}
            {derived.stale && <Badge variant="outline">Value stale</Badge>}
          </SheetTitle>
          <SheetDescription>
            {[holding.institution, holding.identifier].filter(Boolean).join(" · ") ||
              `Opened ${formatDate(holding.opened_on, tz)}`}
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <Stat
            label="Current value"
            value={
              derived.valueSource === "none"
                ? "No valuation"
                : formatPaise(derived.currentValuePaise ?? 0)
            }
            note={
              derived.valueSource === "none"
                ? `Showing ${formatPaise(derived.trackedPaise)} recorded capital`
                : derived.valueSource === "redeemed"
                  ? "Fully redeemed"
                  : derived.valuationAsOf
                    ? `As on ${formatDate(derived.valuationAsOf, tz)}`
                    : undefined
            }
          />
          <Stat label="Invested" value={formatPaise(derived.investedPaise)} note="Contributions" />
          <Stat label="Redeemed" value={formatPaise(derived.redeemedPaise)} note="Proceeds out" />
          <Stat
            label="Units held"
            value={derived.unitsHeld === null ? "Not tracked" : String(derived.unitsHeld)}
            note={derived.unitsComplete ? undefined : "Some contributions are missing units"}
          />
          <Stat
            label="Cost remaining"
            value={formatPaise(derived.costRemainingPaise)}
            note="Weighted average basis"
          />
          <Stat
            label="Unrealized"
            value={derived.unrealizedPaise === null ? "—" : formatPaise(derived.unrealizedPaise)}
            note={
              derived.unrealizedPaise === null
                ? derived.currentValuePaise === null
                  ? "Needs a value"
                  : "No cost recorded"
                : "Value minus cost"
            }
          />
          <Stat
            label="Realized"
            value={formatPaise(derived.realizedPaise)}
            note="Proceeds minus cost released"
          />
          <Stat
            label="XIRR"
            value={rate === null ? "—" : `${rate.toFixed(1)}%`}
            note={rate === null ? "Needs dated cash flows" : "Annualized, estimate only"}
          />
        </div>

        {active && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setMode("contribute")}>
              <Plus className="size-4" /> Contribute
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMode("redeem")}>
              Redeem
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMode("value")}>
              Record value
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMode("sip")} disabled={!!rule}>
              <CalendarClock className="size-4" /> SIP
            </Button>
          </div>
        )}
        {!active && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setStatus.mutate("active")}>
              <RotateCcw className="size-4" /> Reopen
            </Button>
          </div>
        )}
        {active && (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => setConfirmStatus("closed")}
            >
              <Square className="size-4" /> Close holding
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-muted-foreground"
              onClick={() => setConfirmStatus("archived")}
            >
              Archive
            </Button>
          </div>
        )}

        {rule && (
          <section className="mt-6 rounded-lg border p-4" aria-label="SIP schedule">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium">SIP · {frequencyLabel(rule.frequency)}</p>
                <p className="text-xs text-muted-foreground">
                  {formatPaise(rule.amount_paise ?? 0)} from {rule.start_date}
                  {nextSip
                    ? ` · next ${formatPaise(nextSip.amount_paise ?? 0)} on ${formatDate(
                        nextSip.scheduled_date ?? nextSip.local_date,
                        tz,
                      )}`
                    : " · no upcoming contribution"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Each contribution waits for confirmation in{" "}
                  <Link
                    to="/transactions"
                    search={{
                      page: 1,
                      sort: "recent",
                      tab: "upcoming",
                      q: "",
                      from: "",
                      to: "",
                      account: "",
                      category: "",
                      type: "",
                      txn: "",
                    }}
                    className="text-primary hover:underline"
                  >
                    Transactions → Upcoming
                  </Link>
                  .
                </p>
              </div>
              {rule.status !== "ended" && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => endSip.mutate()}
                  disabled={endSip.isPending}
                >
                  End schedule
                </Button>
              )}
            </div>
          </section>
        )}

        <section className="mt-6" aria-label="Investment history">
          <h3 className="mb-2 text-sm font-medium text-muted-foreground">
            Contributions and redemptions
          </h3>
          {holdingOps.length === 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              No movements yet. Record a contribution when money goes in.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {holdingOps.map((op) => {
                const voided = op.status === "void";
                const missingUnits = op.kind === "contribution" && op.units === null && !voided;
                return (
                  <li
                    key={op.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p
                        className={
                          voided
                            ? "truncate text-sm text-muted-foreground line-through"
                            : "truncate text-sm"
                        }
                      >
                        {op.kind === "contribution"
                          ? "Contribution"
                          : op.is_full_redemption
                            ? "Full redemption"
                            : "Redemption"}
                        {op.units !== null && ` · ${op.units} units`}
                        {voided && " · voided"}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {formatDate(op.occurred_at, tz)}
                        {op.note ? ` · ${op.note}` : ""}
                        {op.source === "recurring" ? " · SIP" : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <p
                        className={
                          op.kind === "contribution"
                            ? "tabular-nums text-sm"
                            : "tabular-nums text-sm text-positive"
                        }
                      >
                        {op.kind === "contribution" ? "−" : "+"}
                        {formatPaise(op.amount_paise)}
                      </p>
                      {missingUnits && (
                        <Button size="sm" variant="ghost" onClick={() => setUnitsFor(op)}>
                          Add units
                        </Button>
                      )}
                      {!voided && (
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label="Void this entry"
                          onClick={() => setVoiding(op)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="mt-6" aria-label="Valuation history">
          <h3 className="mb-2 text-sm font-medium text-muted-foreground">Recorded values</h3>
          {holdingValuations.length === 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              No value recorded. Change is not estimated — record what it is worth when you know.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {holdingValuations.slice(0, 12).map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm tabular-nums">{formatPaise(v.value_paise)}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {formatDate(v.as_of, tz)}
                      {v.note ? ` · ${v.note}` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {mode === "contribute" && (
          <OperationDialog
            userId={userId}
            tz={tz}
            holding={holding}
            mode="contribution"
            unitsHeld={derived.unitsHeld}
            unitsComplete={derived.unitsComplete}
            onClose={() => setMode(null)}
          />
        )}
        {mode === "redeem" && (
          <OperationDialog
            userId={userId}
            tz={tz}
            holding={holding}
            mode="withdrawal"
            unitsHeld={derived.unitsHeld}
            unitsComplete={derived.unitsComplete}
            onClose={() => setMode(null)}
          />
        )}
        {mode === "value" && (
          <ValuationDialog
            userId={userId}
            tz={tz}
            holding={holding}
            onClose={() => setMode(null)}
          />
        )}
        {mode === "sip" && (
          <SipDialog userId={userId} holding={holding} tz={tz} onClose={() => setMode(null)} />
        )}
        {unitsFor && <UnitsDialog operation={unitsFor} onClose={() => setUnitsFor(null)} />}

        <AlertDialog open={!!voiding} onOpenChange={(o) => !o && setVoiding(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Void this investment entry?</AlertDialogTitle>
              <AlertDialogDescription>
                The cash movement is reversed and both rows stay visible as voided for audit. Cost
                basis and unit counts are recalculated.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={voidOp.isPending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={(e) => {
                  e.preventDefault();
                  if (voiding) voidOp.mutate(voiding);
                }}
                disabled={voidOp.isPending}
              >
                {voidOp.isPending && <Loader2 className="size-4 animate-spin" />} Void entry
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={!!confirmStatus} onOpenChange={(o) => !o && setConfirmStatus(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {confirmStatus === "closed" ? "Close this holding?" : "Archive this holding?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {confirmStatus === "closed"
                  ? "Closing stops new movements. The recorded value and history stay available and can be reopened."
                  : "Archiving hides it as finished. Its value still counts in tracked net worth until the position is zero."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={setStatus.isPending}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  if (confirmStatus) setStatus.mutate(confirmStatus);
                }}
                disabled={setStatus.isPending}
              >
                {setStatus.isPending && <Loader2 className="size-4 animate-spin" />}
                {confirmStatus === "closed" ? "Close" : "Archive"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
