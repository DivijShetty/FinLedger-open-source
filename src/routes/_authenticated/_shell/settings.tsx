import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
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
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { supabase } from "@/lib/supabase";
import { APP_TIMEZONE, COMMON_TIMEZONES, isValidTimeZone } from "@/lib/dates";
import { balancesQuery, preferencesQuery, profileQuery } from "@/lib/queries";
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
      { name: "description", content: "Profile, appearance and data preferences." },
      { property: "og:title", content: "Settings · FinLedger" },
      { property: "og:description", content: "Profile, appearance and data preferences." },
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

function SettingsPage() {
  const { user } = Route.useRouteContext();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: profile } = useSuspenseQuery(profileQuery(user.id));
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const { data: accounts } = useSuspenseQuery(balancesQuery(user.id));
  const [name, setName] = useState(profile?.display_name ?? "");
  const [timezone, setTimezone] = useState(prefs?.timezone ?? APP_TIMEZONE);
  const [installReady, setInstallReady] = useState(() => installAvailable());
  const [standalone] = useState(() => isStandalone());

  useEffect(() => {
    initInstallPrompt();
    setInstallReady(installAvailable());
    return subscribeInstall(() => setInstallReady(installAvailable()));
  }, []);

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
    mutationFn: async (patch: {
      theme?: string;
      default_account_id?: string | null;
      timezone?: string;
    }) => {
      const { error } = await supabase
        .from("user_preferences")
        .update(patch)
        .eq("user_id", user.id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["preferences", user.id] }),
    onError: () => toast.error("Couldn't save the preference"),
  });

  function saveTimezone() {
    const value = timezone.trim();
    if (!isValidTimeZone(value)) {
      toast.error("Unknown time zone. Use an IANA name, for example Asia/Kolkata.");
      return;
    }
    savePref.mutate({ timezone: value });
  }

  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/login", replace: true });
  }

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
        <section className="rounded-xl border bg-card p-5">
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

        <section className="rounded-xl border bg-card p-5">
          <h2 className="font-medium">Preferences</h2>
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
                  {accounts
                    .filter((a) => !a.archived_at)
                    .map((a) => (
                      <SelectItem key={a.account_id} value={a.account_id}>
                        {a.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="timezone">Time zone</Label>
              <div className="flex gap-2">
                <Input
                  id="timezone"
                  list="timezone-options"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={saveTimezone}
                  disabled={savePref.isPending || timezone.trim() === prefs?.timezone}
                >
                  Save time zone
                </Button>
                <datalist id="timezone-options">
                  {COMMON_TIMEZONES.map((z) => (
                    <option key={z} value={z} />
                  ))}
                </datalist>
              </div>
              <p className="text-xs text-muted-foreground">
                Used for dates, monthly totals and reminders. Default Asia/Kolkata.
              </p>
            </div>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-sm">
            <div>
              <dt className="text-muted-foreground">Currency</dt>
              <dd>INR (₹)</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Date format</dt>
              <dd>DD/MM/YYYY</dd>
            </div>
          </dl>
        </section>

        {!standalone && (
          <section className="rounded-xl border bg-card p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-medium">Install on this device</h2>
                <p className="mt-1 max-w-prose text-sm text-muted-foreground">
                  Add FinLedger to your home screen and open it in its own window. The offline shell
                  is read-only; recording transactions still needs a connection.
                </p>
              </div>
              {installReady && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={async () => {
                    const result = await promptInstall();
                    if (result === "accepted") toast.success("Installing FinLedger");
                  }}
                >
                  Install app
                </Button>
              )}
            </div>
            {!installReady && (
              <p className="mt-3 text-xs text-muted-foreground">
                Use your browser's Install or Add to Home Screen option to install FinLedger.
              </p>
            )}
          </section>
        )}

        <section className="rounded-xl border bg-card p-5">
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

        <section className="rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-medium">Your data</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Export your records or import income and expenses from a spreadsheet. Exports are
                data copies, not database recovery backups.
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
              <Button variant="outline" asChild>
                <Link to="/reports">Reports</Link>
              </Button>
            </div>
          </div>
        </section>

        <section className="rounded-xl border bg-card p-5">
          <h2 className="font-medium">Access</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Only the owner email configured by the administrator in Supabase can use this app. Every
            other Google account is refused.
          </p>
        </section>

        <section className="rounded-xl border border-destructive/40 bg-card p-5">
          <h2 className="font-medium text-destructive">Delete account</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Permanently deletes your transactions, accounts, budgets, loans, investments and goals,
            revokes every signed-in session and removes your sign-in identity. This cannot be
            undone. Export your records first. Hosting-provider backups may keep encrypted copies
            for a limited period, so deletion is not instant erasure everywhere.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="outline" asChild>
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
                <Button variant="destructive">Delete my account…</Button>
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
                      <Button type="button" variant="outline">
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
        </section>

        <Button variant="outline" onClick={signOut}>
          Sign out
        </Button>
      </div>
    </>
  );
}
