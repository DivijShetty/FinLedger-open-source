import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Landmark, LogOut, MoreHorizontal, Plus, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useSignOut } from "@/hooks/use-sign-out";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { TransactionSheet } from "@/components/ledger/TransactionSheet";
import { LedgerSheetContext, type QuickAddPreset } from "@/components/ledger/LedgerSheetContext";
import { supabase } from "@/lib/supabase";
import { errorMessage } from "@/lib/ledger";
import { isMissingRecurrenceBackend } from "@/lib/recurrence";
import { invalidateLedger, type TxnRow } from "@/lib/queries";
import { preferencesQuery, profileQuery } from "@/lib/queries";
import {
  DEFAULT_DATE_FORMAT,
  DEFAULT_TIME_FORMAT,
  isDateFormat,
  isTimeFormat,
  setDisplayPreferences,
} from "@/lib/dates";
import { DEFAULT_CURRENCY, isCurrency, setDisplayCurrency } from "@/lib/money";
import { MOBILE_PRIMARY, NAV_ITEMS } from "./nav";
import { cn } from "@/lib/utils";

function useDisplayFormatSync(userId: string) {
  const { data } = useQuery(preferencesQuery(userId));
  const dateFormat = isDateFormat(data?.date_format) ? data.date_format : DEFAULT_DATE_FORMAT;
  const timeFormat = isTimeFormat(data?.time_format) ? data.time_format : DEFAULT_TIME_FORMAT;
  const currency = isCurrency(data?.currency) ? data.currency : DEFAULT_CURRENCY;
  const [, bump] = useState(0);
  useEffect(() => {
    setDisplayPreferences({ dateFormat, timeFormat });
    setDisplayCurrency(currency);
    bump((n) => n + 1);
  }, [dateFormat, timeFormat, currency]);
}

function useThemeSync(userId: string) {
  const { data } = useQuery(preferencesQuery(userId));
  const theme = data?.theme ?? "system";
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      document.documentElement.classList.toggle(
        "dark",
        theme === "dark" || (theme === "system" && mq.matches),
      );
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
}

function QuickAdd({ className, onClick }: { className?: string; onClick: () => void }) {
  return (
    <Button
      size="icon"
      className={cn("size-12 rounded-full shadow-sm", className)}
      onClick={onClick}
      aria-label="Add transaction"
    >
      <Plus className="size-6" />
    </Button>
  );
}

function useRecurrenceCatchUp() {
  const qc = useQueryClient();
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const sync = () =>
      supabase.rpc("recurrence_sync").then(({ error }) => {
        if (!error) {
          invalidateLedger(qc);
          return;
        }
        // A database without the recurrence migration simply has no recurring data yet.
        if (isMissingRecurrenceBackend(error)) return;
        toast.error("Couldn't update recurring transactions", {
          description: errorMessage(error),
          action: { label: "Retry", onClick: () => void sync() },
        });
      });
    void sync();
  }, [qc]);
}

export function AppShell({ userId }: { userId: string }) {
  const { data: profile } = useQuery(profileQuery(userId));
  const { signOut, signingOut } = useSignOut();
  const profileName = profile?.display_name || "Your profile";
  useThemeSync(userId);
  useDisplayFormatSync(userId);
  useRecurrenceCatchUp();
  const [moreOpen, setMoreOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [preset, setPreset] = useState<QuickAddPreset | null>(null);
  const [editing, setEditing] = useState<TxnRow | null>(null);
  const [refunding, setRefunding] = useState<TxnRow | null>(null);
  const api = useMemo(
    () => ({
      openQuickAdd: (next?: QuickAddPreset) => {
        setPreset(next ?? null);
        setEditing(null);
        setRefunding(null);
        setSheetOpen(true);
      },
      openEdit: (t: TxnRow) => {
        setPreset(null);
        setEditing(t);
        setRefunding(null);
        setSheetOpen(true);
      },
      openRefund: (t: TxnRow) => {
        setPreset(null);
        setEditing(null);
        setRefunding(t);
        setSheetOpen(true);
      },
    }),
    [],
  );
  const primary = NAV_ITEMS.filter((i) => MOBILE_PRIMARY.includes(i.to));
  const rest = NAV_ITEMS.filter((i) => !MOBILE_PRIMARY.includes(i.to));
  const { pathname } = useRouterState({ select: (s) => s.location });
  const showFab = !pathname.startsWith("/settings") && !pathname.startsWith("/transactions");

  return (
    <LedgerSheetContext.Provider value={api}>
      <div className="min-h-screen bg-background">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-md focus:outline-2 focus:outline-ring"
        >
          Skip to content
        </a>
        <aside
          className="fixed inset-y-0 left-0 hidden w-56 flex-col border-r border-sidebar-border bg-sidebar md:flex"
          aria-label="Main navigation"
        >
          <div className="flex h-14 items-center gap-2 border-b border-sidebar-border px-4">
            <div className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <Landmark className="size-4" />
            </div>
            <span className="font-semibold tracking-tight">FinLedger</span>
          </div>
          <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-sidebar-foreground/80 transition-colors duration-150 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                activeProps={{
                  className: "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
                }}
              >
                <item.icon className="size-4 shrink-0" />
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="space-y-1 border-t border-sidebar-border p-3">
            <Link
              to="/settings"
              className="flex min-h-11 items-center gap-2.5 rounded-md px-2 hover:bg-sidebar-accent"
            >
              <UserRound className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate text-sm font-medium">{profileName}</span>
            </Link>
            <Button
              variant="ghost"
              className="w-full justify-start px-2 text-muted-foreground"
              onClick={signOut}
              disabled={signingOut}
            >
              <LogOut /> {signingOut ? "Signing out…" : "Sign out"}
            </Button>
          </div>
        </aside>

        <div className="md:pl-56">
          <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur md:hidden">
            <div className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <Landmark className="size-4" />
            </div>
            <span className="font-semibold tracking-tight">FinLedger</span>
            <Button
              variant="ghost"
              size="icon"
              className="ml-auto"
              onClick={signOut}
              disabled={signingOut}
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setMoreOpen(true)}
              aria-label="Open profile and More menu"
              title="Profile and More"
            >
              <UserRound />
            </Button>
          </header>
          <main
            id="main-content"
            tabIndex={-1}
            className="finledger-content mx-auto w-full max-w-6xl px-4 pb-24 pt-5 md:px-8 md:pb-20 md:pt-6"
          >
            <Outlet />
          </main>
        </div>

        {showFab && (
          <QuickAdd
            className="fixed bottom-8 right-8 z-30 hidden md:inline-flex"
            onClick={() => api.openQuickAdd()}
          />
        )}
        <TransactionSheet
          userId={userId}
          open={sheetOpen}
          onOpenChange={(o) => {
            setSheetOpen(o);
            if (!o) {
              setEditing(null);
              setRefunding(null);
              setPreset(null);
            }
          }}
          preset={preset}
          edit={editing}
          refundSource={refunding}
        />

        <nav
          className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden"
          aria-label="Mobile navigation"
        >
          {primary.slice(0, 2).map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs text-muted-foreground"
              activeProps={{ className: "text-primary font-medium" }}
            >
              <item.icon className="size-5" />
              {item.label}
            </Link>
          ))}
          <Button
            type="button"
            variant="ghost"
            onClick={() => api.openQuickAdd()}
            className="h-auto min-h-14 flex-col gap-0.5 rounded-none px-1 text-xs text-muted-foreground"
            aria-label="Add transaction"
          >
            <Plus className="size-5" />
            Add
          </Button>
          {primary.slice(2).map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs text-muted-foreground"
              activeProps={{ className: "text-primary font-medium" }}
            >
              <item.icon className="size-5" />
              {item.label}
            </Link>
          ))}
          <Button
            type="button"
            variant="ghost"
            onClick={() => setMoreOpen(true)}
            className="h-auto min-h-14 flex-col gap-0.5 rounded-none px-1 text-xs text-muted-foreground"
            aria-expanded={moreOpen}
          >
            <MoreHorizontal className="size-5" />
            More
          </Button>
        </nav>

        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetContent
            side="bottom"
            className="max-h-[85dvh] overflow-y-auto rounded-t-lg pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <SheetHeader>
              <SheetTitle>Profile &amp; More</SheetTitle>
            </SheetHeader>
            <div className="space-y-1 p-2">
              <Link
                to="/settings"
                onClick={() => setMoreOpen(false)}
                className="mb-2 flex min-h-12 items-center gap-3 border-b px-3 pb-3 text-sm"
              >
                <UserRound className="size-5 text-muted-foreground" />
                <span className="min-w-0 truncate font-medium">{profileName}</span>
              </Link>
              {rest.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMoreOpen(false)}
                  className="flex min-h-12 items-center gap-3 rounded-md px-3 text-sm hover:bg-muted"
                  activeProps={{ className: "text-primary font-medium" }}
                >
                  <item.icon className="size-5" />
                  {item.label}
                  <ChevronRight className="ml-auto size-4 text-muted-foreground" />
                </Link>
              ))}
              <div className="mt-2 border-t pt-2">
                <Button
                  variant="ghost"
                  className="min-h-12 w-full justify-start px-3"
                  onClick={signOut}
                  disabled={signingOut}
                >
                  <LogOut /> {signingOut ? "Signing out…" : "Sign out"}
                </Button>
              </div>
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </LedgerSheetContext.Provider>
  );
}
