import { useMemo, useState } from "react";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Loader2, Plus, Trash2 } from "lucide-react";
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
import { formatDate, todayISO } from "@/lib/dates";
import { errorMessage } from "@/lib/ledger";
import { formatPaise } from "@/lib/money";
import {
  GOAL_STATUS_LABELS,
  deriveGoal,
  goalCategoryLabel,
  type GoalDerived,
  type Holding,
} from "@/lib/investments";
import {
  balancesQuery,
  earmarkableQuery,
  goalAllocationsQuery,
  investmentsQuery,
  savingsGoalsQuery,
  type GoalAllocationRow,
  type SavingsGoalRow,
} from "@/lib/queries";
import { supabase } from "@/lib/supabase";
import { AllocateDialog, AddGoalDialog, EditGoalDialog } from "./GoalForms";
import { invalidatePlanning } from "./loanUi";

type AccountInfo = {
  account_id: string;
  name: string;
  type: string;
  balance_paise: number;
  archived_at: string | null;
  is_liability: boolean;
};

const OPEN_STATUSES = new Set(["active", "paused"]);

function ProgressBar({ pct, done }: { pct: number; done: boolean }) {
  return (
    <div
      className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted"
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={done ? "h-full rounded-full bg-positive" : "h-full rounded-full bg-primary"}
        style={{ width: `${Math.min(Math.max(pct, 0), 100)}%` }}
      />
    </div>
  );
}

function GoalCard({
  d,
  linkLabel,
  allocations,
  onEdit,
  onAllocate,
  onStatus,
  onDeleteAllocation,
}: {
  d: GoalDerived;
  linkLabel: string | null;
  allocations: GoalAllocationRow[];
  onEdit: () => void;
  onAllocate: () => void;
  onStatus: (status: "active" | "paused" | "completed" | "archived") => void;
  onDeleteAllocation: (a: GoalAllocationRow) => void;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const g = d.goal as SavingsGoalRow;
  const open = OPEN_STATUSES.has(g.status);
  const done = d.progressPct >= 100;

  return (
    <li className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            {g.name}
            <Badge variant="secondary">{goalCategoryLabel(g.category)}</Badge>
            {g.status !== "active" && (
              <Badge variant="outline">{GOAL_STATUS_LABELS[g.status]}</Badge>
            )}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {linkLabel ?? "Against all available funds"}
            {g.target_date ? ` · by ${formatDate(g.target_date)}` : ""}
          </p>
        </div>
        <p className="text-right text-sm">
          <span className="font-medium tabular-nums">{formatPaise(d.fundedPaise)}</span>
          <span className="text-muted-foreground"> of {formatPaise(g.target_paise)}</span>
        </p>
      </div>
      <ProgressBar pct={d.progressPct} done={done} />
      <div className="mt-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {done
            ? d.overTarget
              ? `${formatPaise(d.fundedPaise - g.target_paise)} beyond target`
              : "Target reached"
            : `${formatPaise(d.remainingPaise)} remaining`}
        </span>
        <span>
          {g.planned_monthly_paise !== null
            ? `Planned ${formatPaise(g.planned_monthly_paise)}/month`
            : "No monthly plan"}
          {d.requiredMonthlyPaise !== null && open
            ? ` · needs ${formatPaise(d.requiredMonthlyPaise)}/month`
            : ""}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {open && (
          <Button size="sm" onClick={onAllocate}>
            Earmark
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onEdit}>
          Edit
        </Button>
        {g.status === "active" && (
          <Button size="sm" variant="ghost" onClick={() => onStatus("paused")}>
            Pause
          </Button>
        )}
        {g.status === "paused" && (
          <Button size="sm" variant="ghost" onClick={() => onStatus("active")}>
            Resume
          </Button>
        )}
        {open && (
          <Button size="sm" variant="ghost" onClick={() => onStatus("completed")}>
            Complete
          </Button>
        )}
        {g.status === "completed" && (
          <Button size="sm" variant="ghost" onClick={() => onStatus("archived")}>
            Archive
          </Button>
        )}
        {!open && (
          <Button size="sm" variant="ghost" onClick={() => onStatus("active")}>
            Reopen
          </Button>
        )}
        {allocations.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setShowHistory((v) => !v)}>
            {showHistory ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
            {allocations.length} earmark{allocations.length === 1 ? "" : "s"}
          </Button>
        )}
      </div>

      {showHistory && allocations.length > 0 && (
        <ul className="mt-3 divide-y rounded-lg border">
          {allocations.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <div className="min-w-0">
                <p className="text-sm tabular-nums">{formatPaise(a.amount_paise)}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {formatDate(a.allocated_on)}
                  {a.note ? ` · ${a.note}` : ""}
                </p>
              </div>
              <Button
                size="icon"
                variant="ghost"
                aria-label="Remove this earmark"
                onClick={() => onDeleteAllocation(a)}
              >
                <Trash2 className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function GoalsPanel({ userId, tz }: { userId: string; tz: string }) {
  const qc = useQueryClient();
  const { data: goals } = useSuspenseQuery(savingsGoalsQuery(userId));
  const { data: allocations } = useSuspenseQuery(goalAllocationsQuery(userId));
  const { data: earmarkable } = useSuspenseQuery(earmarkableQuery(userId));
  const { data: balances } = useSuspenseQuery(balancesQuery(userId));
  const { data: holdings } = useSuspenseQuery(investmentsQuery(userId));
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SavingsGoalRow | null>(null);
  const [allocating, setAllocating] = useState<SavingsGoalRow | null>(null);
  const [deleting, setDeleting] = useState<GoalAllocationRow | null>(null);

  const today = todayISO(new Date(), tz);
  const accountById = useMemo(
    () => new Map((balances as AccountInfo[]).map((a) => [a.account_id, a])),
    [balances],
  );
  const holdingById = useMemo(
    () => new Map((holdings as Holding[]).map((h) => [h.id, h])),
    [holdings],
  );
  const derived = useMemo(
    () => goals.map((g) => deriveGoal(g, allocations, today)),
    [goals, allocations, today],
  );
  const openGoals = derived.filter((d) => OPEN_STATUSES.has(d.goal.status));
  const closedGoals = derived.filter((d) => !OPEN_STATUSES.has(d.goal.status));
  const used = openGoals.reduce((s, d) => s + d.fundedPaise, 0);
  const available = Math.max(earmarkable - used, 0);
  const completedCount = goals.filter((g) => g.status === "completed").length;

  const linkLabelFor = (g: SavingsGoalRow): string | null => {
    if (g.linked_account_id) {
      const a = accountById.get(g.linked_account_id);
      return a ? `Only ${a.name}` : "Linked account";
    }
    if (g.linked_investment_id) {
      const h = holdingById.get(g.linked_investment_id);
      return h ? `Only ${h.name}` : "Linked holding";
    }
    return null;
  };

  const openHeadroomFor = (g: SavingsGoalRow): { headroom: number; note: string } => {
    let headroom = available;
    let note = "Across all funds";
    if (g.linked_account_id) {
      const base = Math.max(accountById.get(g.linked_account_id)?.balance_paise ?? 0, 0);
      const usedHere = openGoals
        .filter((d) => (d.goal as SavingsGoalRow).linked_account_id === g.linked_account_id)
        .reduce((s, d) => s + d.fundedPaise, 0);
      headroom = Math.min(headroom, base - usedHere);
      note = "In the linked account";
    } else if (g.linked_investment_id) {
      const h = holdingById.get(g.linked_investment_id);
      const base = Math.max(accountById.get(h?.account_id ?? "")?.balance_paise ?? 0, 0);
      const usedHere = openGoals
        .filter((d) => (d.goal as SavingsGoalRow).linked_investment_id === g.linked_investment_id)
        .reduce((s, d) => s + d.fundedPaise, 0);
      headroom = Math.min(headroom, base - usedHere);
      note = "Recorded in the linked holding";
    }
    return { headroom, note };
  };

  const setStatus = useMutation({
    mutationFn: async ({
      id,
      status,
    }: {
      id: string;
      status: "active" | "paused" | "completed" | "archived";
    }) => {
      const { error } = await supabase.from("savings_goals").update({ status }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_d, v) => {
      invalidatePlanning(qc);
      toast.success(`Goal ${GOAL_STATUS_LABELS[v.status]?.toLowerCase() ?? "updated"}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const deleteAllocation = useMutation({
    mutationFn: async (a: GoalAllocationRow) => {
      const { error } = await supabase.from("goal_allocations").delete().eq("id", a.id);
      if (error) throw error;
    },
    onSuccess: () => {
      invalidatePlanning(qc);
      toast.success("Earmark removed");
      setDeleting(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Goals earmark money you already have. They never move funds or count as extra assets.
        </p>
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Add goal
        </Button>
      </div>

      {goals.length === 0 ? (
        <div className="rounded-xl border border-dashed p-8 text-center">
          <p className="text-sm font-medium">No savings goals yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            Create a goal for an emergency fund, a purchase or a loan payoff, then earmark part of
            your available money toward it.
          </p>
          <Button className="mt-3" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add your first goal
          </Button>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3" aria-label="Goal summary">
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm text-muted-foreground">Earmarked</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatPaise(used)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Across {openGoals.length} open {openGoals.length === 1 ? "goal" : "goals"}
              </p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm text-muted-foreground">Available to earmark</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatPaise(available)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Positive balances not yet set aside
              </p>
            </div>
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm text-muted-foreground">Completed</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{completedCount}</p>
              <p className="mt-1 text-xs text-muted-foreground">Reopen any goal to earmark again</p>
            </div>
          </div>

          {openGoals.length > 0 && (
            <section className="mt-6" aria-label="Open goals">
              <h2 className="mb-2 text-sm font-medium text-muted-foreground">In progress</h2>
              <ul className="space-y-3">
                {openGoals.map((d) => {
                  const g = d.goal as SavingsGoalRow;
                  return (
                    <GoalCard
                      key={g.id}
                      d={d}
                      linkLabel={linkLabelFor(g)}
                      allocations={allocations.filter((a) => a.goal_id === g.id)}
                      onEdit={() => setEditing(g)}
                      onAllocate={() => setAllocating(g)}
                      onStatus={(status) => setStatus.mutate({ id: g.id, status })}
                      onDeleteAllocation={setDeleting}
                    />
                  );
                })}
              </ul>
            </section>
          )}

          {closedGoals.length > 0 && (
            <section className="mt-6" aria-label="Completed and archived goals">
              <h2 className="mb-2 text-sm font-medium text-muted-foreground">
                Completed and archived
              </h2>
              <ul className="space-y-3">
                {closedGoals.map((d) => {
                  const g = d.goal as SavingsGoalRow;
                  return (
                    <GoalCard
                      key={g.id}
                      d={d}
                      linkLabel={linkLabelFor(g)}
                      allocations={allocations.filter((a) => a.goal_id === g.id)}
                      onEdit={() => setEditing(g)}
                      onAllocate={() => setAllocating(g)}
                      onStatus={(status) => setStatus.mutate({ id: g.id, status })}
                      onDeleteAllocation={setDeleting}
                    />
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}

      {adding && <AddGoalDialog userId={userId} tz={tz} onClose={() => setAdding(false)} />}
      {editing && (
        <EditGoalDialog userId={userId} tz={tz} goal={editing} onClose={() => setEditing(null)} />
      )}
      {allocating &&
        (() => {
          const headroom = openHeadroomFor(allocating);
          return (
            <AllocateDialog
              userId={userId}
              tz={tz}
              goal={allocating}
              earmarkablePaise={earmarkable}
              usedPaise={used}
              headroomPaise={headroom.headroom}
              headroomNote={headroom.note}
              onClose={() => setAllocating(null)}
            />
          );
        })()}

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this earmark?</AlertDialogTitle>
            <AlertDialogDescription>
              The money returns to what is available for other goals. No account balance changes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteAllocation.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (deleting) deleteAllocation.mutate(deleting);
              }}
              disabled={deleteAllocation.isPending}
            >
              {deleteAllocation.isPending && <Loader2 className="size-4 animate-spin" />} Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
