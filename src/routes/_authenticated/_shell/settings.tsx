import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSignOut } from "@/hooks/use-sign-out";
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
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { supabase } from "@/lib/supabase";
import {
  APP_TIMEZONE,
  COMMON_TIMEZONES,
  DATE_FORMATS,
  DEFAULT_DATE_FORMAT,
  DEFAULT_TIME_FORMAT,
  TIME_FORMATS,
  formatDate,
  formatTime,
  isDateFormat,
  isTimeFormat,
  isValidTimeZone,
  setDisplayPreferences,
  todayISO,
  zonedToISO,
  type DateFormat,
  type TimeFormat,
} from "@/lib/dates";
import {
  CURRENCIES,
  DEFAULT_CURRENCY,
  currencyName,
  formatPaise,
  isCurrency,
  setDisplayCurrency,
} from "@/lib/money";
import { balancesQuery, preferencesQuery, profileQuery } from "@/lib/queries";
import { compareOptionNames, sortAccountsWithDefault } from "@/lib/utils";
import {
  initInstallPrompt,
  installAvailable,
  isStandalone,
  promptInstall,
  subscribeInstall,
} from "@/lib/pwa";

export const Route = createFileRoute("/_authenticated/_shell/settings")({
  head: () => ({
    meta: [
      { title: "Settings · FinLedger" },
      { name: "description", content: "Profile, regional preferences and data." },
      { property: "og:title", content: "Settings · FinLedger" },
      { property: "og:description", content: "Profile, regional preferences and data." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: async ({ context }) => {
    const id = context.user.id;
    await Promise.all([
      context.queryClient.ensureQueryData(profileQuery(id)),
      context.queryClient.ensureQueryData(preferencesQuery(id)),
      context.queryClient.ensureQueryData(balancesQuery(id)),
    ]);
  },
  component: SettingsPage,
});

const ALL_TIME_ZONES: string[] = (() => {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  try {
    const zones = intl.supportedValuesOf?.("timeZone") ?? [];
    return [...new Set([...zones, ...COMMON_TIMEZONES])].sort((a, b) => a.localeCompare(b));
  } catch {
    return [...COMMON_TIMEZONES];
  }
})();

const TIMEZONE_OPTIONS = ALL_TIME_ZONES.map((zone) => ({ value: zone, label: zone }));

const CURRENCY_OPTIONS = CURRENCIES.map((code) => ({
  value: code,
  label: `${code} · ${currencyName(code)}`,
})).sort((a, b) => compareOptionNames(currencyName(a.value), currencyName(b.value)));

type PickerOption = { value: string; label: string };

function SearchPicker({
  value,
  options,
  onChange,
  placeholder,
  searchPlaceholder,
  emptyText,
  ariaLabel,
  disabled,
}: {
  value: string;
  options: PickerOption[];
  onChange: (value: string) => void;
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
    return list.slice(0, 80);
  }, [query, options]);

  const selected = options.find((o) => o.value === value);

  return (
    <div
      ref={boxRef}
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          setQuery("");
        }}
        className="mt-1 flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
      >
        <span className="truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown className="size-4 shrink-0 opacity-60" />
      </button>
      {open && (
        <div className="absolute left-0 right-0 z-50 mt-1 overflow-hidden rounded-md border bg-popover shadow-md">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches[0]) {
                onChange(matches[0].value);
                setOpen(false);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                listRef.current?.querySelector<HTMLElement>("[role=option]")?.focus();
              } else if (e.key === "Escape") {
                setOpen(false);
                triggerRef.current?.focus();
              }
            }}
            placeholder={searchPlaceholder}
            autoComplete="off"
            spellCheck={false}
            className="h-9 w-full border-b bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground"
          />
          <div
            ref={listRef}
            role="listbox"
            aria-label={ariaLabel}
            className="max-h-60 overflow-y-auto p-1"
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
                triggerRef.current?.focus();
                return;
              }
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const items = Array.from(
                e.currentTarget.querySelectorAll<HTMLElement>("[role=option]"),
              );
              const i = items.indexOf(document.activeElement as HTMLElement);
              if (i === -1) {
                items[0]?.focus();
                return;
              }
              const step = e.key === "ArrowDown" ? 1 : -1;
              items[(i + step + items.length) % items.length]?.focus();
            }}
          >
            {matches.map((option) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:outline-none"
              >
                <Check
                  className={
                    option.value === value
                      ? "size-4 shrink-0 opacity-100"
                      : "size-4 shrink-0 opacity-0"
                  }
                />
                <span className="truncate">{option.label}</span>
              </button>
            ))}
            {matches.length === 0 && (
              <p className="px-2 py-2 text-sm text-muted-foreground">{emptyText}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function SettingsPage() {
  const { user } = Route.useRouteContext();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: profile } = useSuspenseQuery(profileQuery(user.id));
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const { data: accounts } = useSuspenseQuery(balancesQuery(user.id));
  const [name, setName] = useState(profile?.display_name ?? "");
  const [installReady, setInstallReady] = useState(() => installAvailable());
  const [standalone] = useState(() => isStandalone());

  const savedTz = prefs?.timezone ?? APP_TIMEZONE;
  const savedDateFormat: DateFormat = isDateFormat(prefs?.date_format)
    ? prefs.date_format
    : DEFAULT_DATE_FORMAT;
  const savedTimeFormat: TimeFormat = isTimeFormat(prefs?.time_format)
    ? prefs.time_format
    : DEFAULT_TIME_FORMAT;
  const savedCurrency = isCurrency(prefs?.currency) ? prefs.currency : DEFAULT_CURRENCY;
  const [timezone, setTimezone] = useState(savedTz);
  const [currency, setCurrency] = useState(savedCurrency);
  const [dateFormat, setDateFormat] = useState<DateFormat>(savedDateFormat);
  const [timeFormat, setTimeFormat] = useState<TimeFormat>(savedTimeFormat);
  const { signOut, signingOut } = useSignOut();

  useEffect(() => {
    initInstallPrompt();
    setInstallReady(installAvailable());
    return subscribeInstall(() => setInstallReady(installAvailable()));
  }, []);

  const browserZone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return "";
    }
  }, []);

  const timeZoneValid = isValidTimeZone(timezone);
  const regionalDirty =
    timezone !== savedTz ||
    currency !== savedCurrency ||
    dateFormat !== savedDateFormat ||
    timeFormat !== savedTimeFormat;
  const exampleZone = timeZoneValid ? timezone : savedTz;
  const exampleDate = todayISO(new Date(), exampleZone);
  const example = `${formatDate(exampleDate, exampleZone, dateFormat)}, ${formatTime(
    zonedToISO(exampleDate, "15:45", exampleZone),
    exampleZone,
    timeFormat,
  )} · ${formatPaise(150000, currency)}`;

  const saveRegional = useMutation({
    mutationFn: async () => {
      if (!isValidTimeZone(timezone)) throw new Error("Unknown time zone");
      if (!isCurrency(currency)) throw new Error("Unsupported currency");
      const { error } = await supabase
        .from("user_preferences")
        .update({
          timezone,
          currency,
          date_format: dateFormat,
          time_format: timeFormat,
        })
        .eq("user_id", user.id);
      if (error) throw error;
    },
    onSuccess: () => {
      setDisplayPreferences({ dateFormat, timeFormat });
      setDisplayCurrency(currency);
      qc.setQueryData(preferencesQuery(user.id).queryKey, (old) =>
        old
          ? { ...old, timezone, currency, date_format: dateFormat, time_format: timeFormat }
          : old,
      );
      qc.invalidateQueries({ queryKey: ["preferences", user.id] });
      toast.success("Preferences saved");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const saveName = useMutation({
    mutationFn: async () => {
      const { error } = await supabase
        .from("profiles")
        .update({ display_name: name.trim().slice(0, 80) || null })
        .eq("id", user.id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profile", user.id] });
      toast.success("Name saved");
    },
    onError: () => toast.error("Couldn't save your name"),
  });

  const savePref = useMutation({
    mutationFn: async (patch: { theme?: string; default_account_id?: string | null }) => {
      const { error } = await supabase
        .from("user_preferences")
        .update(patch)
        .eq("user_id", user.id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["preferences", user.id] }),
    onError: () => toast.error("Couldn't save the preference"),
  });

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [confirmPhrase, setConfirmPhrase] = useState("");
  const deleteAccount = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("delete_my_account", {
        p_email: confirmEmail.trim(),
        p_phrase: confirmPhrase.trim(),
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      await qc.cancelQueries();
      qc.clear();
      await supabase.auth.signOut({ scope: "local" });
      toast.success("Your account and its financial records were deleted");
      navigate({ to: "/login", replace: true });
    },
    onError: (error: Error) => {
      if (error.message.toLowerCase().includes("sign in again")) {
        toast.error("For your security, sign out and sign in again, then retry deletion.");
        return;
      }
      toast.error(error.message);
    },
  });
  const canDelete =
    confirmEmail.trim().toLowerCase() === user.email.toLowerCase() &&
    confirmPhrase.trim() === "DELETE";

  return (
    <>
      <PageHeader title="Settings" />
      <div className="space-y-6">
        <section className="rounded-lg border bg-card p-4">
          <h2 className="font-medium">Profile</h2>
          <p className="mt-1 text-sm text-muted-foreground">{user.email}</p>
          <form
            className="mt-4 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              saveName.mutate();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="display-name">Display name</Label>
              <Input
                id="display-name"
                value={name}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <Button type="submit" disabled={saveName.isPending}>
              Save name
            </Button>
          </form>
        </section>

        <section className="rounded-lg border bg-card p-4">
          <h2 className="font-medium">Regional preferences</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Used for dates, times, monthly totals and reminders.
          </p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Time zone</Label>
              <SearchPicker
                value={timezone}
                options={TIMEZONE_OPTIONS}
                onChange={setTimezone}
                placeholder="Choose time zone"
                searchPlaceholder="Search time zones"
                emptyText="No matching time zone"
                ariaLabel="Time zone"
                disabled={saveRegional.isPending}
              />
              {!timeZoneValid ? (
                <p className="text-xs text-destructive">Pick a time zone from the list.</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {browserZone && browserZone !== timezone && isValidTimeZone(browserZone) ? (
                    <button
                      type="button"
                      onClick={() => setTimezone(browserZone)}
                      className="text-primary hover:underline"
                    >
                      Use {browserZone} (this device)
                    </button>
                  ) : (
                    "Defaults to Asia/Kolkata."
                  )}
                </p>
              )}
            </div>

            <div className="grid gap-1.5">
              <Label>Currency</Label>
              <SearchPicker
                value={currency}
                options={CURRENCY_OPTIONS}
                onChange={(next) => {
                  if (isCurrency(next)) setCurrency(next);
                }}
                placeholder="Choose currency"
                searchPlaceholder="Search currencies"
                emptyText="No matching currency"
                ariaLabel="Currency"
                disabled={saveRegional.isPending}
              />
              <p className="text-xs text-muted-foreground">
                Switching currency changes the symbol used for amounts. Stored values are not
                converted or altered.
              </p>
            </div>

            <div className="grid gap-1.5">
              <Label>Date format</Label>
              <Select
                value={dateFormat}
                onValueChange={(v) => {
                  if (isDateFormat(v)) setDateFormat(v);
                }}
                disabled={saveRegional.isPending}
              >
                <SelectTrigger aria-label="Date format">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DATE_FORMATS.map((f) => (
                    <SelectItem key={f.value} value={f.value}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-1.5">
              <Label>Time format</Label>
              <div
                role="group"
                aria-label="Time format"
                className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1"
              >
                {TIME_FORMATS.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={timeFormat === f.value}
                    disabled={saveRegional.isPending}
                    onClick={() => setTimeFormat(f.value)}
                    className={
                      timeFormat === f.value
                        ? "min-h-7 rounded-md bg-background px-2 text-xs font-medium text-foreground shadow-xs"
                        : "min-h-7 rounded-md px-2 text-xs text-muted-foreground"
                    }
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p className="text-sm text-muted-foreground">
              Example: <span className="text-foreground">{example}</span>
            </p>
            <Button
              type="button"
              onClick={() => saveRegional.mutate()}
              disabled={!regionalDirty || !timeZoneValid || saveRegional.isPending}
            >
              {saveRegional.isPending ? "Saving…" : "Save preferences"}
            </Button>
          </div>
        </section>

        <section className="rounded-lg border bg-card p-4">
          <h2 className="font-medium">Appearance</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>Theme</Label>
              <Select
                value={prefs?.theme ?? "system"}
                onValueChange={(v) => savePref.mutate({ theme: v })}
              >
                <SelectTrigger aria-label="Theme">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="system">Match device</SelectItem>
                  <SelectItem value="light">Light</SelectItem>
                  <SelectItem value="dark">Dark</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label>Default account</Label>
              <Select
                value={prefs?.default_account_id ?? ""}
                onValueChange={(v) => savePref.mutate({ default_account_id: v })}
              >
                <SelectTrigger aria-label="Default account">
                  <SelectValue placeholder="None" />
                </SelectTrigger>
                <SelectContent>
                  {sortAccountsWithDefault(
                    accounts.filter((a) => !a.archived_at),
                    prefs?.default_account_id,
                    (a) => a.account_id,
                  ).map((a) => (
                    <SelectItem key={a.account_id} value={a.account_id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {!standalone && (
            <div className="mt-5 flex flex-wrap items-start justify-between gap-3 border-t pt-4">
              <div>
                <h3 className="text-sm font-medium">Install on this device</h3>
                <p className="mt-1 max-w-prose text-xs text-muted-foreground">
                  Add FinLedger to your home screen and open it in its own window. The offline shell
                  is read-only; recording transactions still needs a connection.
                </p>
              </div>
              {installReady ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    const result = await promptInstall();
                    if (result === "accepted") toast.success("Installing FinLedger");
                  }}
                >
                  Install app
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Use your browser's Install or Add to Home Screen option.
                </p>
              )}
            </div>
          )}
        </section>

        <section className="rounded-lg border bg-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-medium">Categories</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Income and expense categories used when recording transactions.
              </p>
            </div>
            <Button variant="outline" asChild>
              <Link to="/categories">Manage</Link>
            </Button>
          </div>
        </section>

        <section className="rounded-lg border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-medium">Data import/export</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Export a copy of your records or import income and expenses from a spreadsheet.
                Exports are data copies, not database recovery backups.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" asChild>
                <Link to="/data" search={{ tab: "export" }}>
                  Export
                </Link>
              </Button>
              <Button variant="outline" asChild>
                <Link to="/data" search={{ tab: "import" }}>
                  Import CSV
                </Link>
              </Button>
            </div>
          </div>
        </section>

        <section className="rounded-lg border bg-card p-4">
          <h2 className="font-medium">Account management</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Only the owner email configured by the administrator in Supabase can use this app. Every
            other Google account is refused.
          </p>

          <div className="mt-4 rounded-lg border border-destructive/40 p-4">
            <h3 className="text-sm font-medium text-destructive">Delete account</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Permanently deletes your transactions, accounts, budgets, loans, investments and
              goals, revokes every signed-in session and removes your sign-in identity. This cannot
              be undone. Export your records first. Hosting-provider backups may keep encrypted
              copies for a limited period.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link to="/data" search={{ tab: "export" }}>
                  Export first
                </Link>
              </Button>
              <Dialog
                open={deleteOpen}
                onOpenChange={(open) => {
                  setDeleteOpen(open);
                  if (!open) {
                    setConfirmEmail("");
                    setConfirmPhrase("");
                  }
                }}
              >
                <DialogTrigger asChild>
                  <Button size="sm" variant="destructive">
                    Delete my account…
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Delete your account?</DialogTitle>
                    <DialogDescription>
                      This erases your financial records and signs you out everywhere. It cannot be
                      undone.
                    </DialogDescription>
                  </DialogHeader>
                  <form
                    className="grid gap-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (canDelete) deleteAccount.mutate();
                    }}
                  >
                    <div className="grid gap-1.5">
                      <Label htmlFor="delete-email">Type your email to confirm</Label>
                      <Input
                        id="delete-email"
                        value={confirmEmail}
                        autoComplete="off"
                        onChange={(e) => setConfirmEmail(e.target.value)}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="delete-phrase">Type DELETE in capitals</Label>
                      <Input
                        id="delete-phrase"
                        value={confirmPhrase}
                        autoComplete="off"
                        onChange={(e) => setConfirmPhrase(e.target.value)}
                      />
                    </div>
                    <DialogFooter>
                      <DialogClose asChild>
                        <Button type="button" variant="ghost">
                          Cancel
                        </Button>
                      </DialogClose>
                      <Button
                        type="submit"
                        variant="destructive"
                        disabled={!canDelete || deleteAccount.isPending}
                      >
                        {deleteAccount.isPending ? "Deleting…" : "Delete permanently"}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            </div>
          </div>

          <div className="mt-4 flex justify-end">
            <Button variant="outline" onClick={signOut} disabled={signingOut}>
              {signingOut ? "Signing out…" : "Sign out"}
            </Button>
          </div>
        </section>
      </div>
    </>
  );
}
