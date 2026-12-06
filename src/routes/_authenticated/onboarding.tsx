import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Lock, LogOut, Plus, Trash2 } from "lucide-react";
import { useSignOut } from "@/hooks/use-sign-out";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/lib/supabase";
import {
  ACCOUNT_TYPES,
  accountTypeLabel,
  isLiabilityType,
  openingBalanceToLedger,
  type AccountType,
} from "@/lib/accounts";
import { formatDate, todayISO } from "@/lib/dates";
import { activeCurrency, formatPaise, parseRupeesToPaise } from "@/lib/money";

export const Route = createFileRoute("/_authenticated/onboarding")({
  head: () => ({
    meta: [
      { title: "Set up · FinLedger" },
      { name: "description", content: "Enter your starting balances to begin." },
      { property: "og:title", content: "Set up · FinLedger" },
      { property: "og:description", content: "Enter your starting balances to begin." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Onboarding,
});

type Draft = {
  key: number;
  name: string;
  type: AccountType;
  institution: string;
  last4: string;
  openingDate: string;
  amount: string;
};

let nextKey = 1;
const blank = (): Draft => ({
  key: nextKey++,
  name: "",
  type: "bank_savings",
  institution: "",
  last4: "",
  openingDate: todayISO(),
  amount: "",
});

function validate(d: Draft): string | null {
  if (!d.name.trim()) return "Name is required";
  if (d.last4 && !/^\d{4}$/.test(d.last4)) return "Last four digits must be 4 numbers";
  if (!d.openingDate || d.openingDate > todayISO()) return "Opening date can't be in the future";
  if (d.amount.trim() && parseRupeesToPaise(d.amount) === null)
    return "Enter an amount like 19500 or 19,500.50";
  return null;
}

function Onboarding() {
  const { signOut, signingOut } = useSignOut();
  const { user } = Route.useRouteContext();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([blank()]);
  const [confirmed, setConfirmed] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  const update = (key: number, patch: Partial<Draft>) =>
    setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const errors = drafts.map(validate);

  const save = useMutation({
    mutationFn: async () => {
      const accounts = drafts.map((d) => ({
        name: d.name.trim(),
        type: d.type,
        institution: d.institution.trim(),
        last4: d.last4,
        opening_date: d.openingDate,
        opening_balance_paise: openingBalanceToLedger(
          d.type,
          parseRupeesToPaise(d.amount || "0") ?? 0,
        ),
      }));
      const { error } = await supabase.rpc("complete_onboarding", {
        p_display_name: name,
        p_accounts: accounts,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: async () => {
      await qc.invalidateQueries();
      navigate({ to: "/dashboard", replace: true });
    },
  });

  return (
    <main className="mx-auto min-h-screen w-full max-w-2xl px-4 py-10">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Step {step} of 3</p>
        <Button variant="ghost" size="sm" onClick={signOut} disabled={signingOut}>
          <LogOut /> {signingOut ? "Signing out…" : "Sign out"}
        </Button>
      </div>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Set up FinLedger</h1>
      <p className="mt-2 flex items-start gap-2 text-sm text-muted-foreground">
        <Lock className="mt-0.5 size-4 shrink-0" />
        What you enter here is saved only to your private database, visible only to {user.email}.
      </p>

      {step === 1 && (
        <section className="mt-8 rounded-lg border bg-card p-4">
          <Label htmlFor="ob-name">What should we call you?</Label>
          <Input
            id="ob-name"
            className="mt-2"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            placeholder="Optional"
          />
          <div className="mt-6 flex justify-end">
            <Button onClick={() => setStep(2)}>Continue</Button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="mt-8 space-y-4">
          <p className="text-sm text-muted-foreground">
            Add the accounts you use today with their actual balance on the opening date. For credit
            cards and loans, enter the amount you owe. Leave the amount empty for zero.
          </p>
          {drafts.map((d, i) => {
            const err = showErrors ? errors[i] : null;
            return (
              <div
                key={d.key}
                className="rounded-lg border bg-card p-4"
                data-testid="account-draft"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label htmlFor={`n-${d.key}`}>Account name</Label>
                    <Input
                      id={`n-${d.key}`}
                      value={d.name}
                      maxLength={60}
                      onChange={(e) => update(d.key, { name: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label>Type</Label>
                    <Select
                      value={d.type}
                      onValueChange={(v) => update(d.key, { type: v as AccountType })}
                    >
                      <SelectTrigger aria-label="Account type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ACCOUNT_TYPES.map((t) => (
                          <SelectItem key={t.value} value={t.value}>
                            {t.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor={`a-${d.key}`}>
                      {isLiabilityType(d.type)
                        ? `Amount owed (${activeCurrency()})`
                        : `Balance (${activeCurrency()})`}
                    </Label>
                    <Input
                      id={`a-${d.key}`}
                      inputMode="decimal"
                      value={d.amount}
                      placeholder="0"
                      onChange={(e) => update(d.key, { amount: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor={`d-${d.key}`}>Balance as of</Label>
                    <Input
                      id={`d-${d.key}`}
                      type="date"
                      max={todayISO()}
                      value={d.openingDate}
                      onChange={(e) => update(d.key, { openingDate: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor={`i-${d.key}`}>Bank or provider</Label>
                    <Input
                      id={`i-${d.key}`}
                      value={d.institution}
                      maxLength={80}
                      placeholder="Optional"
                      onChange={(e) => update(d.key, { institution: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor={`l-${d.key}`}>Last 4 digits</Label>
                    <Input
                      id={`l-${d.key}`}
                      inputMode="numeric"
                      maxLength={4}
                      value={d.last4}
                      placeholder="Optional"
                      onChange={(e) => update(d.key, { last4: e.target.value.replace(/\D/g, "") })}
                    />
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                  <p className="min-w-0 text-sm text-destructive">{err}</p>
                  {drafts.length > 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))}
                    >
                      <Trash2 className="size-4" /> Remove
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          <Button variant="outline" onClick={() => setDrafts((ds) => [...ds, blank()])}>
            <Plus className="size-4" /> Add another account
          </Button>
          <div className="flex justify-between pt-2">
            <Button variant="ghost" onClick={() => setStep(1)}>
              Back
            </Button>
            <Button
              onClick={() => {
                if (errors.some(Boolean)) {
                  setShowErrors(true);
                  return;
                }
                setStep(3);
              }}
            >
              Review
            </Button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="mt-8 space-y-4">
          <ul className="divide-y rounded-lg border bg-card">
            {drafts.map((d) => {
              const p = openingBalanceToLedger(d.type, parseRupeesToPaise(d.amount || "0") ?? 0);
              return (
                <li key={d.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{d.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {accountTypeLabel(d.type)} · as of {formatDate(d.openingDate)}
                    </p>
                  </div>
                  <p className={p < 0 ? "tabular-nums text-negative" : "tabular-nums"}>
                    {formatPaise(p)}
                  </p>
                </li>
              );
            })}
          </ul>
          <label className="flex items-start gap-3 rounded-lg border p-4 text-sm">
            <Checkbox
              checked={confirmed}
              onCheckedChange={(v) => setConfirmed(v === true)}
              aria-label="I confirm these balances are correct"
            />
            <span>
              I confirm these are my actual balances on the dates shown. They'll be saved as opening
              balances, and later corrections are recorded as adjustments.
            </span>
          </label>
          {save.error && (
            <p role="alert" className="text-sm text-destructive">
              {save.error.message}
            </p>
          )}
          <div className="flex justify-between">
            <Button variant="ghost" onClick={() => setStep(2)} disabled={save.isPending}>
              Back
            </Button>
            <Button disabled={!confirmed || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? "Saving…" : "Confirm and save"}
            </Button>
          </div>
        </section>
      )}
    </main>
  );
}
