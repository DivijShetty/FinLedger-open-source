import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Archive, ArchiveRestore, Loader2, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/PageHeader";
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
import {
  ACCOUNT_COLORS,
  ACCOUNT_ICONS,
  accountIcon,
  accountColorClass,
  accountColorKey,
} from "@/components/ledger/accountIcons";
import { supabase } from "@/lib/supabase";
import { useRequestId } from "@/hooks/use-request-id";
import {
  ACCOUNT_TYPES,
  accountTypeLabel,
  isLiabilityType,
  openingBalanceToLedger,
  type AccountType,
} from "@/lib/accounts";
import { todayISO } from "@/lib/dates";
import { EntryValidationError, errorMessage, isDefinitiveError } from "@/lib/ledger";
import { activeCurrency, formatPaise, parseRupeesToPaise } from "@/lib/money";
import { balancesQuery, invalidateLedger } from "@/lib/queries";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/_shell/accounts")({
  head: () => ({
    meta: [
      { title: "Accounts · FinLedger" },
      { name: "description", content: "Accounts and current balances in your private ledger." },
      { property: "og:title", content: "Accounts · FinLedger" },
      {
        property: "og:description",
        content: "Accounts and current balances in your private ledger.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(balancesQuery(context.user.id)),
  component: AccountsPage,
});

type Acc = {
  account_id: string;
  name: string;
  type: AccountType;
  is_liability: boolean;
  archived_at: string | null;
  balance_paise: number;
  institution: string | null;
  last4: string | null;
  color: string | null;
  icon: string | null;
};

function AccountsPage() {
  const { user } = Route.useRouteContext();
  const qc = useQueryClient();
  const { data: rows } = useSuspenseQuery(balancesQuery(user.id));
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Acc | null>(null);
  const [archiving, setArchiving] = useState<Acc | null>(null);
  const visible = rows.filter((r) => r.type !== "investment");
  const active = visible.filter((r) => !r.archived_at);
  const archived = visible.filter((r) => r.archived_at);

  const setArchived = useMutation({
    mutationFn: async ({ id, archive }: { id: string; archive: boolean }) => {
      const { error } = await supabase
        .from("accounts")
        .update({ archived_at: archive ? new Date().toISOString() : null })
        .eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["balances"] });
      toast.success(v.archive ? "Account archived" : "Account restored");
      setArchiving(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  function requestArchive(a: Acc) {
    if (a.balance_paise === 0) setArchived.mutate({ id: a.account_id, archive: true });
    else setArchiving(a);
  }

  return (
    <>
      <PageHeader
        title="Accounts"
        description="Balances are derived from posted ledger entries."
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add account
          </Button>
        }
      />
      <AccountList
        rows={active}
        onEdit={setEditing}
        onArchive={requestArchive}
        onAdd={() => setAdding(true)}
      />
      {rows.some((r) => r.type === "investment") && (
        <p className="mt-3 text-xs text-muted-foreground">
          Investment accounts are managed with their holdings on the Investments page.
        </p>
      )}
      {archived.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-1 text-sm font-medium text-muted-foreground">Archived</h2>
          <p className="mb-3 text-xs text-muted-foreground">
            Archived balances still count in your totals and net worth.
          </p>
          <AccountList
            rows={archived}
            onEdit={setEditing}
            onRestore={(a) => setArchived.mutate({ id: a.account_id, archive: false })}
          />
        </section>
      )}

      <AddAccountDialog open={adding} onOpenChange={setAdding} />
      {editing && <EditAccountDialog account={editing} onClose={() => setEditing(null)} />}

      <AlertDialog open={!!archiving} onOpenChange={(o) => !o && setArchiving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {archiving?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This account still has a balance of{" "}
              {archiving ? formatPaise(archiving.balance_paise) : ""}. It will keep counting in your
              totals and net worth, but you won't be able to add new transactions to it until you
              restore it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                archiving && setArchived.mutate({ id: archiving.account_id, archive: true })
              }
            >
              Archive
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function AccountList({
  rows,
  onEdit,
  onArchive,
  onRestore,
  onAdd,
}: {
  rows: Acc[];
  onEdit: (a: Acc) => void;
  onArchive?: (a: Acc) => void;
  onRestore?: (a: Acc) => void;
  onAdd?: () => void;
}) {
  if (rows.length === 0)
    return (
      <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
        <p>No accounts yet. Add a bank account, card, cash or wallet to start recording.</p>
        {onAdd && (
          <Button variant="outline" size="sm" className="mt-3" onClick={onAdd}>
            <Plus className="size-4" /> Add account
          </Button>
        )}
      </div>
    );
  return (
    <ul className="divide-y rounded-lg border bg-card">
      {rows.map((a) => {
        const Icon = accountIcon(a.icon, a.type);
        return (
          <li
            key={a.account_id}
            className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3"
          >
            <span
              className={cn(
                "flex size-9 items-center justify-center rounded-full text-account-icon",
                accountColorClass(a.color),
              )}
            >
              <Icon className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="truncate font-medium">{a.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {accountTypeLabel(a.type)}
                {a.institution ? ` · ${a.institution}` : ""}
                {a.last4 ? ` · ••${a.last4}` : ""}
              </p>
            </div>
            <div className="flex items-center gap-1">
              <div className="mr-1 text-right">
                <p
                  className={cn("tabular-nums font-medium", a.balance_paise < 0 && "text-negative")}
                >
                  {a.is_liability ? formatPaise(-a.balance_paise) : formatPaise(a.balance_paise)}
                </p>
                {a.is_liability && <p className="text-xs text-muted-foreground">owed</p>}
              </div>
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Edit ${a.name}`}
                onClick={() => onEdit(a)}
              >
                <Pencil className="size-4" />
              </Button>
              {onArchive && (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Archive ${a.name}`}
                  onClick={() => onArchive(a)}
                >
                  <Archive className="size-4" />
                </Button>
              )}
              {onRestore && (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Restore ${a.name}`}
                  onClick={() => onRestore(a)}
                >
                  <ArchiveRestore className="size-4" />
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function AppearancePicker({
  color,
  icon,
  onColor,
  onIcon,
}: {
  color: string;
  icon: string;
  onColor: (c: string) => void;
  onIcon: (i: string) => void;
}) {
  return (
    <>
      <fieldset>
        <legend className="text-sm font-medium">Colour</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {ACCOUNT_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Colour ${c}`}
              aria-pressed={color === c}
              onClick={() => onColor(c)}
              className={cn(
                "size-8 rounded-full ring-offset-2 ring-offset-background focus-visible:outline-2 focus-visible:outline-ring",
                color === c && "ring-2 ring-foreground",
                accountColorClass(c),
              )}
            />
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Icon</legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {Object.entries(ACCOUNT_ICONS).map(([k, I]) => (
            <button
              key={k}
              type="button"
              aria-label={`Icon ${k}`}
              aria-pressed={icon === k}
              onClick={() => onIcon(k)}
              className={cn(
                "flex size-9 items-center justify-center rounded-md border focus-visible:outline-2 focus-visible:outline-ring",
                icon === k && "border-primary bg-primary/10 text-primary",
              )}
            >
              <I className="size-4" />
            </button>
          ))}
        </div>
      </fieldset>
    </>
  );
}

function AddAccountDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const [requestId, renew] = useRequestId();
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("bank_savings");
  const [opening, setOpening] = useState("");
  const [date, setDate] = useState(todayISO());
  const [institution, setInstitution] = useState("");
  const [last4, setLast4] = useState("");
  const [color, setColor] = useState(ACCOUNT_COLORS[0] ?? "teal");
  const [icon, setIcon] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);

  const save = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new EntryValidationError("Give the account a name");
      const paise = opening.trim() === "" ? 0 : parseRupeesToPaise(opening);
      if (paise === null)
        throw new EntryValidationError(
          "Enter the opening balance as a positive amount with up to 2 decimals",
        );
      if (last4 && !/^\d{4}$/.test(last4))
        throw new EntryValidationError("Last 4 digits must be four numbers");
      const { error } = await supabase.rpc("create_account", {
        p_request_id: requestId,
        p_name: name.trim(),
        p_type: type,
        p_opening_date: date,
        p_opening_balance_paise: openingBalanceToLedger(type, paise),
        ...(institution.trim() ? { p_institution: institution.trim() } : {}),
        ...(last4 ? { p_last4: last4 } : {}),
        p_color: color,
        ...(icon ? { p_icon: icon } : {}),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      invalidateLedger(qc);
      toast.success("Account added");
      setName("");
      setOpening("");
      setInstitution("");
      setLast4("");
      setErr(null);
      setUncertain(false);
      onOpenChange(false);
    },
    onError: (e) => {
      if (e instanceof EntryValidationError) return setErr(e.message);
      if (isDefinitiveError(e)) {
        renew();
        setUncertain(false);
      } else setUncertain(true);
      setErr(errorMessage(e));
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o && (save.isPending || uncertain)) {
          toast.error("Resolve this submission before closing; retry if the connection failed.");
          return;
        }
        onOpenChange(o);
      }}
    >
      <DialogContent className="max-h-[92dvh] gap-3 overflow-y-auto p-5 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add account</DialogTitle>
          <DialogDescription>
            The opening balance is recorded once, dated on the opening date.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <fieldset
            disabled={save.isPending || uncertain}
            className="min-w-0 space-y-3 disabled:opacity-70"
          >
            <div>
              <Label htmlFor="acc-name">Name</Label>
              <Input
                id="acc-name"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label>Type</Label>
              <Select value={type} onValueChange={(v) => setType(v as AccountType)}>
                <SelectTrigger className="mt-1 w-full" aria-label="Account type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ACCOUNT_TYPES.filter((t) => t.value !== "investment").map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Investment accounts are created with a holding on the Investments page.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="acc-open">
                  {isLiabilityType(type)
                    ? `Amount owed (${activeCurrency()})`
                    : `Opening balance (${activeCurrency()})`}
                </Label>
                <Input
                  id="acc-open"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={opening}
                  onChange={(e) => setOpening(e.target.value)}
                  className="mt-1 tabular-nums"
                />
              </div>
              <div>
                <Label htmlFor="acc-date">Opening date</Label>
                <Input
                  id="acc-date"
                  type="date"
                  max={todayISO()}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="acc-inst">Institution (optional)</Label>
                <Input
                  id="acc-inst"
                  value={institution}
                  maxLength={80}
                  onChange={(e) => setInstitution(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="acc-last4">Last 4 digits (optional)</Label>
                <Input
                  id="acc-last4"
                  inputMode="numeric"
                  maxLength={4}
                  value={last4}
                  onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))}
                  className="mt-1"
                />
              </div>
            </div>
            <AppearancePicker color={color} icon={icon} onColor={setColor} onIcon={setIcon} />
          </fieldset>
          {err && (
            <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
              {err}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="size-4 animate-spin" />}{" "}
              {uncertain ? "Retry submission" : "Add account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditAccountDialog({ account, onClose }: { account: Acc; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState(account.name);
  const [institution, setInstitution] = useState(account.institution ?? "");
  const [last4, setLast4] = useState(account.last4 ?? "");
  const [color, setColor] = useState(accountColorKey(account.color));
  const [icon, setIcon] = useState(account.icon ?? "");
  const [err, setErr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new EntryValidationError("Give the account a name");
      if (last4 && !/^\d{4}$/.test(last4))
        throw new EntryValidationError("Last 4 digits must be four numbers");
      const { error } = await supabase
        .from("accounts")
        .update({
          name: name.trim(),
          institution: institution.trim() || null,
          last4: last4 || null,
          color,
          icon: icon || null,
        })
        .eq("id", account.account_id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["balances"] });
      toast.success("Account updated");
      onClose();
    },
    onError: (e) => setErr(e instanceof Error && !("code" in e) ? e.message : errorMessage(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] gap-3 overflow-y-auto p-5 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit account</DialogTitle>
          <DialogDescription>
            Type and opening balance can't change once recorded.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div>
            <Label htmlFor="edit-name">Name</Label>
            <Input
              id="edit-name"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              className="mt-1"
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="edit-inst">Institution</Label>
              <Input
                id="edit-inst"
                value={institution}
                maxLength={80}
                onChange={(e) => setInstitution(e.target.value)}
                className="mt-1"
              />
            </div>
            <div>
              <Label htmlFor="edit-last4">Last 4 digits</Label>
              <Input
                id="edit-last4"
                inputMode="numeric"
                maxLength={4}
                value={last4}
                onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))}
                className="mt-1"
              />
            </div>
          </div>
          <AppearancePicker color={color} icon={icon} onColor={setColor} onIcon={setIcon} />
          {err && (
            <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
              {err}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
