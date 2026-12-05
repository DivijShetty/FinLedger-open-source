import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ChevronLeft, ChevronRight, Loader2, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { currentMonthISO, formatMonth, shiftMonthISO } from "@/lib/dates";
import { EntryValidationError, errorMessage } from "@/lib/ledger";
import { activeCurrency, formatPaise, parseRupeesToPaise } from "@/lib/money";
import { budgetProgress, type BudgetState } from "@/lib/loans";
import { budgetSpendingQuery, budgetsQuery, categoriesQuery, type BudgetRow } from "@/lib/queries";
import { cn } from "@/lib/utils";

function stateLabel(state: BudgetState): string {
  switch (state) {
    case "over":
      return "Exceeded";
    case "near":
      return "Approaching";
    case "under":
      return "On track";
    case "none":
      return "No limit";
  }
}

function ProgressBar({ pct, state }: { pct: number | null; state: BudgetState }) {
  if (pct === null) return null;
  return (
    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className={cn(
          "h-full rounded-full",
          state === "over" ? "bg-negative" : state === "near" ? "bg-amber-500" : "bg-primary",
        )}
        style={{ width: `${Math.min(Math.max(pct, 0), 100)}%` }}
      />
    </div>
  );
}

function StateBadge({ state }: { state: BudgetState }) {
  if (state === "none") return null;
  return (
    <Badge variant={state === "over" ? "destructive" : "secondary"}>{stateLabel(state)}</Badge>
  );
}

function BudgetFigures({ spentPaise, amountPaise }: { spentPaise: number; amountPaise: number }) {
  const progress = budgetProgress(spentPaise, amountPaise);
  return (
    <>
      <ProgressBar pct={progress.pct} state={progress.state} />
      <p className="mt-1 text-xs text-muted-foreground">
        {formatPaise(spentPaise)} of {formatPaise(amountPaise)}
        {progress.remainingPaise !== null &&
          (progress.remainingPaise >= 0
            ? ` · ${formatPaise(progress.remainingPaise)} left`
            : ` · ${formatPaise(-progress.remainingPaise)} over`)}
        {progress.pct !== null ? ` · ${Math.round(progress.pct)}%` : ""}
      </p>
    </>
  );
}

export function BudgetsPanel({ userId, tz }: { userId: string; tz: string }) {
  const qc = useQueryClient();
  const [month, setMonth] = useState(() => currentMonthISO(new Date(), tz));
  const thisMonth = currentMonthISO(new Date(), tz);
  const { data: budgets } = useQuery(budgetsQuery(userId, month));
  const { data: spending } = useQuery(budgetSpendingQuery(userId, month, tz));
  const { data: categories = [] } = useQuery(categoriesQuery(userId));
  const [creating, setCreating] = useState<"overall" | "category" | null>(null);
  const [editing, setEditing] = useState<BudgetRow | null>(null);
  const [archiving, setArchiving] = useState<BudgetRow | null>(null);

  const overall = budgets?.find((b) => b.scope === "overall") ?? null;
  const categoryBudgets = budgets?.filter((b) => b.scope === "category") ?? [];
  const expenseCategories = categories.filter((c) => c.kind === "expense" && !c.archived_at);
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const budgetedCategoryIds = new Set(categoryBudgets.map((b) => b.category_id));
  const availableCategories = expenseCategories.filter((c) => !budgetedCategoryIds.has(c.id));
  const totalSpent = spending?.totalPaise ?? 0;

  const archive = useMutation({
    mutationFn: async (budget: BudgetRow) => {
      const { error } = await supabase
        .from("budgets")
        .update({ archived_at: new Date().toISOString() })
        .eq("id", budget.id);
      if (error) throw error;
    },
    onSuccess: (_d, budget) => {
      qc.invalidateQueries({ queryKey: ["budgets"] });
      toast.success(`${budget.name} archived`);
      setArchiving(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="outline"
            aria-label="Previous month"
            onClick={() => setMonth(shiftMonthISO(month, -1))}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <p className="min-w-[9.5rem] text-center text-sm font-medium capitalize">
            {formatMonth(month, tz)}
          </p>
          <Button
            size="icon"
            variant="outline"
            aria-label="Next month"
            onClick={() => setMonth(shiftMonthISO(month, 1))}
          >
            <ChevronRight className="size-4" />
          </Button>
          {month !== thisMonth && (
            <Button size="sm" variant="ghost" onClick={() => setMonth(thisMonth)}>
              This month
            </Button>
          )}
        </div>
        <div className="flex gap-2">
          {availableCategories.length > 0 && (
            <Button variant="outline" onClick={() => setCreating("category")}>
              <Plus className="size-4" /> Category budget
            </Button>
          )}
          {!overall && (
            <Button onClick={() => setCreating("overall")}>
              <Plus className="size-4" /> Overall budget
            </Button>
          )}
        </div>
      </div>

      <section aria-label="Overall monthly budget">
        {overall ? (
          <div className="rounded-xl border bg-card p-5">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
              <div className="min-w-0">
                <p className="text-sm text-muted-foreground">Overall monthly budget</p>
                <p className="mt-1 break-words text-lg font-semibold">{overall.name}</p>
              </div>
              <div className="flex items-center gap-1">
                <StateBadge state={budgetProgress(totalSpent, overall.amount_paise).state} />
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Edit overall budget"
                  onClick={() => setEditing(overall)}
                >
                  <Pencil className="size-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Archive overall budget"
                  onClick={() => setArchiving(overall)}
                >
                  <Archive className="size-4" />
                </Button>
              </div>
            </div>
            <div className="mt-3">
              <BudgetFigures spentPaise={totalSpent} amountPaise={overall.amount_paise} />
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed p-5">
            <p className="text-sm font-medium">No overall budget for {formatMonth(month, tz)}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Set one monthly limit for all spending in this month.
            </p>
            <Button className="mt-3" size="sm" onClick={() => setCreating("overall")}>
              <Plus className="size-4" /> Set overall budget
            </Button>
          </div>
        )}
      </section>

      <section className="mt-8" aria-label="Category budgets">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-medium text-muted-foreground">Category budgets</h2>
          <span className="text-xs text-muted-foreground">
            {categoryBudgets.length} {categoryBudgets.length === 1 ? "category" : "categories"}
          </span>
        </div>
        {categoryBudgets.length === 0 ? (
          <p className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
            No category limits this month. Category budgets track one expense category each,
            independently of the overall limit.
          </p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {categoryBudgets.map((budget) => {
              const spent = spending?.byCategoryPaise[budget.category_id ?? ""] ?? 0;
              const progress = budgetProgress(spent, budget.amount_paise);
              return (
                <li key={budget.id} className="px-4 py-3">
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {budget.name}
                        {budget.category_id &&
                          categoryName.get(budget.category_id) !== budget.name && (
                            <span className="ml-2 text-xs font-normal text-muted-foreground">
                              {categoryName.get(budget.category_id)}
                            </span>
                          )}
                      </p>
                      <BudgetFigures spentPaise={spent} amountPaise={budget.amount_paise} />
                    </div>
                    <div className="flex items-center gap-1">
                      <StateBadge state={progress.state} />
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit ${budget.name}`}
                        onClick={() => setEditing(budget)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Archive ${budget.name}`}
                        onClick={() => setArchiving(budget)}
                      >
                        <Archive className="size-4" />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p className="mt-4 text-xs text-muted-foreground">
        Spending is derived from posted expenses and refunds in your timezone. Transfers, loan
        principal repayments and expected recurring items are not counted. The overall limit and
        category limits are reported independently, so spending is counted once in each view.
      </p>

      {(creating || editing) && (
        <BudgetDialog
          userId={userId}
          month={month}
          budget={editing}
          defaultScope={creating ?? "overall"}
          availableCategories={availableCategories}
          onClose={() => {
            setCreating(null);
            setEditing(null);
          }}
        />
      )}

      <AlertDialog open={!!archiving} onOpenChange={(o) => !o && setArchiving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {archiving?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The limit stops applying for {formatMonth(month, tz)} and no longer counts towards
              this month. Spending history is unchanged, and you can set a new limit afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={archive.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (archiving) archive.mutate(archiving);
              }}
            >
              {archive.isPending && <Loader2 className="size-4 animate-spin" />} Archive
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function paiseToInput(paise: number): string {
  const rupees = Math.floor(paise / 100);
  const fraction = paise % 100;
  return fraction === 0 ? String(rupees) : `${rupees}.${String(fraction).padStart(2, "0")}`;
}

function BudgetDialog({
  userId,
  month,
  budget,
  defaultScope,
  availableCategories,
  onClose,
}: {
  userId: string;
  month: string;
  budget: BudgetRow | null;
  defaultScope: "overall" | "category";
  availableCategories: { id: string; name: string }[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const scope = budget?.scope ?? defaultScope;
  const [name, setName] = useState(
    budget?.name ?? (defaultScope === "overall" ? "Overall monthly budget" : ""),
  );
  const [categoryId, setCategoryId] = useState(budget?.category_id ?? "");
  const [amount, setAmount] = useState(budget ? paiseToInput(budget.amount_paise) : "");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      const paise = parseRupeesToPaise(amount);
      if (paise === null || paise <= 0)
        throw new EntryValidationError("Enter the limit as an amount with up to 2 decimals");
      if (!name.trim()) throw new EntryValidationError("Give this budget a name");
      if (scope === "category" && !categoryId)
        throw new EntryValidationError("Choose an expense category");
      if (budget) {
        const { error } = await supabase
          .from("budgets")
          .update({ name: name.trim(), amount_paise: paise })
          .eq("id", budget.id);
        if (error) throw error;
        return;
      }
      const { error } = await supabase.from("budgets").insert({
        user_id: userId,
        name: name.trim(),
        scope,
        category_id: scope === "category" ? categoryId : null,
        period_month: `${month}-01`,
        amount_paise: paise,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["budgets"] });
      qc.invalidateQueries({ queryKey: ["budget-spending"] });
      toast.success(budget ? "Budget updated" : "Budget created");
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
            {budget ? "Edit budget" : scope === "overall" ? "Overall budget" : "Category budget"}
          </DialogTitle>
          <DialogDescription>
            {formatMonth(month)}. Limits apply to this month only; spending is net of refunds.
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
            {!budget && scope === "category" && (
              <div>
                <Label>Category</Label>
                <Select
                  value={categoryId}
                  onValueChange={(v) => {
                    setCategoryId(v);
                    const picked = availableCategories.find((c) => c.id === v);
                    if (picked && !name.trim()) setName(picked.name);
                  }}
                >
                  <SelectTrigger className="mt-1 w-full" aria-label="Expense category">
                    <SelectValue placeholder="Choose a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableCategories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div>
              <Label htmlFor="budget-name">Name</Label>
              <Input
                id="budget-name"
                value={name}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="budget-amount">Monthly limit ({activeCurrency()})</Label>
              <Input
                id="budget-amount"
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="mt-1 tabular-nums"
              />
            </div>
            {err && (
              <p role="alert" className="text-sm text-destructive">
                {err}
              </p>
            )}
            <DialogFooter>
              <Button variant="ghost" type="button" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />}
                {budget ? "Save" : "Create budget"}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
