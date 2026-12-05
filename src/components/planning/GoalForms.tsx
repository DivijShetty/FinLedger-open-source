import { useMemo, useState } from "react";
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
import { todayISO } from "@/lib/dates";
import { EntryValidationError, errorMessage } from "@/lib/ledger";
import { activeCurrency, formatPaise, parseRupeesToPaise } from "@/lib/money";
import {
  GOAL_CATEGORY_OPTIONS,
  type GoalCategory,
  type GoalLike,
  type Holding,
} from "@/lib/investments";
import { balancesQuery, investmentsQuery, preferencesQuery } from "@/lib/queries";
import { compareOptionNames, sortAccountsWithDefault } from "@/lib/utils";
import { supabase } from "@/lib/supabase";
import { invalidatePlanning, paiseInput } from "./loanUi";

type AccountOpt = {
  account_id: string;
  name: string;
  type: string;
  archived_at: string | null;
  is_liability: boolean;
  balance_paise: number;
};

function requiredPaise(value: string, what: string): number {
  const paise = parseRupeesToPaise(value.trim());
  if (paise === null || paise <= 0)
    throw new EntryValidationError(`Enter ${what}, greater than zero`);
  return paise;
}

function optionalPaise(value: string, what: string): number | null {
  if (value.trim() === "") return null;
  const paise = parseRupeesToPaise(value.trim());
  if (paise === null || paise < 0) throw new EntryValidationError(`Enter ${what}`);
  return paise;
}

function FieldError({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

type LinkValue = { mode: "none" | "account" | "holding"; id: string };

function GoalLinkFields({
  userId,
  link,
  setLink,
  disabled,
}: {
  userId: string;
  link: LinkValue;
  setLink: (v: LinkValue) => void;
  disabled: boolean;
}) {
  const { data: balances = [] } = useQuery(balancesQuery(userId));
  const { data: holdings = [] } = useQuery(investmentsQuery(userId));
  const { data: prefs } = useQuery(preferencesQuery(userId));
  const accounts = sortAccountsWithDefault(
    (balances as AccountOpt[]).filter(
      (a) => !a.archived_at && !a.is_liability && a.type !== "investment",
    ),
    prefs?.default_account_id,
    (a) => a.account_id,
  );
  const activeHoldings = (holdings as Holding[])
    .filter((h) => h.status === "active")
    .sort((a, b) => compareOptionNames(a.name, b.name));

  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor="goal-link">Link (optional)</Label>
        <Select
          value={link.mode}
          onValueChange={(v) => setLink({ mode: v as LinkValue["mode"], id: "" })}
          disabled={disabled}
        >
          <SelectTrigger id="goal-link" className="mt-1 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Not linked — earmarks from all funds</SelectItem>
            <SelectItem value="account">Limit to an account</SelectItem>
            <SelectItem value="holding">Limit to an investment holding</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {link.mode === "account" && (
        <div>
          <Label htmlFor="goal-account">Account</Label>
          <Select
            value={link.id}
            onValueChange={(v) => setLink({ mode: "account", id: v })}
            disabled={disabled}
          >
            <SelectTrigger id="goal-account" className="mt-1 w-full">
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
          {accounts.length === 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              Add a savings, cash or deposit account first.
            </p>
          )}
        </div>
      )}
      {link.mode === "holding" && (
        <div>
          <Label htmlFor="goal-holding">Holding</Label>
          <Select
            value={link.id}
            onValueChange={(v) => setLink({ mode: "holding", id: v })}
            disabled={disabled}
          >
            <SelectTrigger id="goal-holding" className="mt-1 w-full">
              <SelectValue placeholder="Choose a holding" />
            </SelectTrigger>
            <SelectContent>
              {activeHoldings.map((h) => (
                <SelectItem key={h.id} value={h.id}>
                  {h.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {activeHoldings.length === 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              Track an investment on the Investments page first.
            </p>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Earmarks never move money. They mark part of what you already hold as set aside for this
        goal.
      </p>
    </div>
  );
}

function GoalFields({
  userId,
  tz,
  name,
  setName,
  category,
  setCategory,
  target,
  setTarget,
  targetDate,
  setTargetDate,
  monthly,
  setMonthly,
  link,
  setLink,
  note,
  setNote,
  disabled,
}: {
  userId: string;
  tz: string;
  name: string;
  setName: (v: string) => void;
  category: GoalCategory;
  setCategory: (v: GoalCategory) => void;
  target: string;
  setTarget: (v: string) => void;
  targetDate: string;
  setTargetDate: (v: string) => void;
  monthly: string;
  setMonthly: (v: string) => void;
  link: LinkValue;
  setLink: (v: LinkValue) => void;
  note: string;
  setNote: (v: string) => void;
  disabled: boolean;
}) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor="goal-name">Name</Label>
          <Input
            id="goal-name"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            className="mt-1"
            autoFocus
          />
        </div>
        <div>
          <Label htmlFor="goal-category">Category</Label>
          <Select value={category} onValueChange={(v) => setCategory(v as GoalCategory)}>
            <SelectTrigger id="goal-category" className="mt-1 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {GOAL_CATEGORY_OPTIONS.map((c) => (
                <SelectItem key={c.value} value={c.value}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="goal-target">Target amount ({activeCurrency()})</Label>
          <Input
            id="goal-target"
            inputMode="decimal"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="mt-1"
          />
        </div>
        <div>
          <Label htmlFor="goal-date">Target date (optional)</Label>
          <Input
            id="goal-date"
            type="date"
            value={targetDate}
            min={todayISO(new Date(), tz)}
            onChange={(e) => setTargetDate(e.target.value)}
            className="mt-1"
          />
        </div>
      </div>
      <div>
        <Label htmlFor="goal-monthly">Planned monthly saving ({activeCurrency()}, optional)</Label>
        <Input
          id="goal-monthly"
          inputMode="decimal"
          value={monthly}
          onChange={(e) => setMonthly(e.target.value)}
          className="mt-1"
        />
      </div>
      <GoalLinkFields userId={userId} link={link} setLink={setLink} disabled={disabled} />
      <div>
        <Label htmlFor="goal-note">Note</Label>
        <Input
          id="goal-note"
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
          className="mt-1"
        />
      </div>
    </>
  );
}

export function AddGoalDialog({
  userId,
  tz,
  onClose,
}: {
  userId: string;
  tz: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [category, setCategory] = useState<GoalCategory>("emergency_fund");
  const [target, setTarget] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [monthly, setMonthly] = useState("");
  const [link, setLink] = useState<LinkValue>({ mode: "none", id: "" });
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new EntryValidationError("Give this goal a name");
      const targetPaise = requiredPaise(target, "the target amount");
      const monthlyPaise = optionalPaise(monthly, "the planned monthly saving");
      if (link.mode !== "none" && !link.id)
        throw new EntryValidationError(
          link.mode === "account" ? "Choose the account" : "Choose the holding",
        );
      const { error } = await supabase.from("savings_goals").insert({
        user_id: userId,
        name: name.trim(),
        category,
        target_paise: targetPaise,
        target_date: targetDate || null,
        planned_monthly_paise: monthlyPaise,
        linked_account_id: link.mode === "account" ? link.id : null,
        linked_investment_id: link.mode === "holding" ? link.id : null,
        note: note.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      invalidatePlanning(qc);
      toast.success("Goal created");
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
          <DialogTitle>New savings goal</DialogTitle>
          <DialogDescription>
            Set a target, then earmark money you already hold toward it. Nothing is moved or
            duplicated.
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
            <GoalFields
              userId={userId}
              tz={tz}
              name={name}
              setName={setName}
              category={category}
              setCategory={setCategory}
              target={target}
              setTarget={setTarget}
              targetDate={targetDate}
              setTargetDate={setTargetDate}
              monthly={monthly}
              setMonthly={setMonthly}
              link={link}
              setLink={setLink}
              note={note}
              setNote={setNote}
              disabled={save.isPending}
            />
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Create goal
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditGoalDialog({
  userId,
  tz,
  goal,
  onClose,
}: {
  userId: string;
  tz: string;
  goal: GoalLike & { name: string; category: string; note: string | null };
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(goal.name);
  const [category, setCategory] = useState<GoalCategory>(goal.category as GoalCategory);
  const [target, setTarget] = useState(paiseInput(goal.target_paise));
  const [targetDate, setTargetDate] = useState(goal.target_date ?? "");
  const [monthly, setMonthly] = useState(paiseInput(goal.planned_monthly_paise));
  const [link, setLink] = useState<LinkValue>(
    goal.linked_account_id
      ? { mode: "account", id: goal.linked_account_id }
      : goal.linked_investment_id
        ? { mode: "holding", id: goal.linked_investment_id }
        : { mode: "none", id: "" },
  );
  const [note, setNote] = useState(goal.note ?? "");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new EntryValidationError("Give this goal a name");
      const targetPaise = requiredPaise(target, "the target amount");
      const monthlyPaise = optionalPaise(monthly, "the planned monthly saving");
      if (link.mode !== "none" && !link.id)
        throw new EntryValidationError(
          link.mode === "account" ? "Choose the account" : "Choose the holding",
        );
      const { error } = await supabase
        .from("savings_goals")
        .update({
          name: name.trim(),
          category,
          target_paise: targetPaise,
          target_date: targetDate || null,
          planned_monthly_paise: monthlyPaise,
          linked_account_id: link.mode === "account" ? link.id : null,
          linked_investment_id: link.mode === "holding" ? link.id : null,
          note: note.trim() || null,
        })
        .eq("id", goal.id);
      if (error) throw error;
    },
    onSuccess: () => {
      invalidatePlanning(qc);
      toast.success("Goal updated");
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
          <DialogTitle>Edit goal</DialogTitle>
          <DialogDescription>Earmarks already made stay as they are.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-3 disabled:opacity-70">
            <GoalFields
              userId={userId}
              tz={tz}
              name={name}
              setName={setName}
              category={category}
              setCategory={setCategory}
              target={target}
              setTarget={setTarget}
              targetDate={targetDate}
              setTargetDate={setTargetDate}
              monthly={monthly}
              setMonthly={setMonthly}
              link={link}
              setLink={setLink}
              note={note}
              setNote={setNote}
              disabled={save.isPending}
            />
            {err && <FieldError>{err}</FieldError>}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose} disabled={save.isPending}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Save goal
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AllocateDialog({
  userId,
  tz,
  goal,
  earmarkablePaise,
  usedPaise,
  headroomPaise,
  headroomNote,
  onClose,
}: {
  userId: string;
  tz: string;
  goal: GoalLike & { name: string };
  earmarkablePaise: number;
  usedPaise: number;
  headroomPaise: number;
  headroomNote: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayISO(new Date(), tz));
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const available = Math.max(headroomPaise, 0);
  const freeAcrossGoals = Math.max(earmarkablePaise - usedPaise, 0);
  const suggested = useMemo(() => (available > 0 ? paiseInput(available) : ""), [available]);

  const save = useMutation({
    mutationFn: async () => {
      const amountPaise = requiredPaise(amount, "the amount to earmark");
      if (amountPaise > available)
        throw new EntryValidationError(
          `Only ${formatPaise(available)} can still be earmarked here`,
        );
      if (!date) throw new EntryValidationError("Choose the date of this earmark");
      if (date > todayISO(new Date(), tz))
        throw new EntryValidationError("An earmark cannot be dated in the future");
      const { error } = await supabase.from("goal_allocations").insert({
        user_id: userId,
        goal_id: goal.id,
        amount_paise: amountPaise,
        allocated_on: date,
        note: note.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      invalidatePlanning(qc);
      toast.success("Money earmarked");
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
          <DialogTitle>Earmark for {goal.name}</DialogTitle>
          <DialogDescription>
            This marks part of your available money as set aside. No account balance changes.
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
            <div className="rounded-lg border bg-muted/40 p-3 text-sm">
              <p>
                Available to earmark:{" "}
                <span className="font-medium tabular-nums">{formatPaise(freeAcrossGoals)}</span>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Already earmarked across goals: {formatPaise(usedPaise)} · {headroomNote}:{" "}
                <span className="tabular-nums">{formatPaise(available)}</span>
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="alloc-amount">Amount ({activeCurrency()})</Label>
                <Input
                  id="alloc-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="mt-1"
                  placeholder={suggested}
                  autoFocus
                />
              </div>
              <div>
                <Label htmlFor="alloc-date">As on</Label>
                <Input
                  id="alloc-date"
                  type="date"
                  value={date}
                  max={todayISO(new Date(), tz)}
                  onChange={(e) => setDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="alloc-note">Note</Label>
              <Input
                id="alloc-note"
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
              <Button type="submit" disabled={save.isPending || available <= 0}>
                {save.isPending && <Loader2 className="size-4 animate-spin" />} Earmark
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
