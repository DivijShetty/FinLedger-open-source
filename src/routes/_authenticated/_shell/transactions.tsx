import { createFileRoute, Link, stripSearchParams } from "@tanstack/react-router";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";

import { z } from "zod";
import { useEffect, useState } from "react";
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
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
import { useLedgerSheet } from "@/components/ledger/LedgerSheetContext";
import { RulesList, UpcomingList } from "@/components/ledger/RecurrenceViews";
import { supabase } from "@/lib/supabase";
import { useRequestId } from "@/hooks/use-request-id";
import { APP_TIMEZONE, addDaysISO, formatDate, formatTime, pad2, todayISO } from "@/lib/dates";
import { displayAmount, errorMessage, isDefinitiveError, refundRemaining } from "@/lib/ledger";
import { formatPaise } from "@/lib/money";
import {
  invalidateLedger,
  PAGE_SIZE,
  auditQuery,
  balancesQuery,
  categoriesQuery,
  preferencesQuery,
  recurrenceRulesQuery,
  refundsOfQuery,
  transactionQuery,
  transactionsQuery,
  upcomingQuery,
  type TxnRow,
  type TxnSort,
} from "@/lib/queries";
import { cn, sortAccountsWithDefault, sortWithOtherLast } from "@/lib/utils";

const SORT_OPTIONS: { value: TxnSort; label: string }[] = [
  { value: "recent", label: "Recently added" },
  { value: "oldest", label: "Oldest added" },
  { value: "date_desc", label: "Date: newest" },
  { value: "date_asc", label: "Date: oldest" },
  { value: "amount_desc", label: "Amount: highest" },
  { value: "amount_asc", label: "Amount: lowest" },
];

const isTxnSort = (value: unknown): value is TxnSort => SORT_OPTIONS.some((o) => o.value === value);

const searchSchema = z.object({
  page: z.number().default(1),
  sort: z
    .enum(["recent", "oldest", "date_desc", "date_asc", "amount_desc", "amount_asc"])
    .default("recent"),
  tab: z.enum(["all", "upcoming", "rules"]).default("all"),
  q: z.string().default(""),
  from: z.string().default(""),
  to: z.string().default(""),
  account: z.string().default(""),
  category: z.string().default(""),
  type: z.string().default(""),
  txn: z.string().default(""),
});

type TransactionSearch = z.infer<typeof searchSchema>;

export const Route = createFileRoute("/_authenticated/_shell/transactions")({
  validateSearch: (search: Record<string, unknown>): TransactionSearch =>
    searchSchema.parse({
      page:
        typeof search["page"] === "number" && Number.isFinite(search["page"]) ? search["page"] : 1,
      sort: isTxnSort(search["sort"]) ? search["sort"] : "recent",
      tab: search["tab"] === "upcoming" || search["tab"] === "rules" ? search["tab"] : "all",
      ...Object.fromEntries(
        ["q", "from", "to", "account", "category", "type", "txn"].map((k) => [
          k,
          typeof search[k] === "string" ? search[k] : "",
        ]),
      ),
    }),
  search: {
    middlewares: [
      stripSearchParams<TransactionSearch>({
        page: 1,
        sort: "recent",
        tab: "all",
        q: "",
        from: "",
        to: "",
        account: "",
        category: "",
        type: "",
        txn: "",
      }),
    ],
  },
  head: () => ({
    meta: [
      { title: "Transactions · FinLedger" },
      { name: "description", content: "Ledger entries, filterable by account, category and date." },
      { property: "og:title", content: "Transactions · FinLedger" },
      {
        property: "og:description",
        content: "Ledger entries, filterable by account, category and date.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(balancesQuery(context.user.id)),
      context.queryClient.ensureQueryData(categoriesQuery(context.user.id)),
      context.queryClient.ensureQueryData(preferencesQuery(context.user.id)),
      context.queryClient.ensureQueryData(upcomingQuery(context.user.id)),
      context.queryClient.ensureQueryData(recurrenceRulesQuery(context.user.id)),
    ]);
  },
  component: TransactionsPage,
});

const TYPE_LABEL: Record<string, string> = {
  expense: "Expense",
  income: "Income",
  transfer: "Transfer",
  refund: "Refund",
  adjustment: "Adjustment",
  opening_balance: "Opening balance",
  loan_repayment: "Loan repayment",
  loan_payment_pending: "Loan payment (split pending)",
  investment_contribution: "Investment",
  investment_withdrawal: "Withdrawal",
};

const ALL = "all";
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const TABS: { value: "all" | "upcoming" | "rules"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "upcoming", label: "Scheduled" },
  { value: "rules", label: "Repeating" },
];

type Period = "all" | "this-month" | "last-month" | "30d" | "this-year";
const PERIODS: { value: Period; label: string }[] = [
  { value: "all", label: "All time" },
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "30d", label: "Last 30 days" },
  { value: "this-year", label: "This year" },
];

function periodRange(p: Exclude<Period, "all">, today: string): { from: string; to: string } {
  const [y, m] = today.split("-").map(Number) as [number, number];
  switch (p) {
    case "this-month":
      return { from: `${y}-${pad2(m)}-01`, to: today };
    case "last-month": {
      const ly = m === 1 ? y - 1 : y;
      const lm = m === 1 ? 12 : m - 1;
      const lastDay = new Date(Date.UTC(ly, lm, 0)).getUTCDate();
      return { from: `${ly}-${pad2(lm)}-01`, to: `${ly}-${pad2(lm)}-${pad2(lastDay)}` };
    }
    case "30d":
      return { from: addDaysISO(today, -29), to: today };
    case "this-year":
      return { from: `${y}-01-01`, to: today };
  }
}

function TransactionsPage() {
  const { user } = Route.useRouteContext();
  const search = Route.useSearch();
  const tab = search.tab;
  const navigate = Route.useNavigate();
  const { openQuickAdd } = useLedgerSheet();
  const { data: accounts } = useSuspenseQuery(balancesQuery(user.id));
  const { data: categories } = useSuspenseQuery(categoriesQuery(user.id));
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;
  const filters = {
    page: Math.max(1, Math.floor(search.page)),
    sort: search.sort,
    q: search.q || undefined,
    from: ISO.test(search.from) ? search.from : undefined,
    to: ISO.test(search.to) ? search.to : undefined,
    account: search.account || undefined,
    category: search.category || undefined,
    type: search.type || undefined,
  };
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    ...transactionsQuery(user.id, filters, tz),
    placeholderData: keepPreviousData,
    enabled: tab === "all",
  });
  const accName = new Map(accounts.map((a) => [a.account_id, a.name]));
  const [q, setQ] = useState(search.q);
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => setQ(search.q), [search.q]);
  useEffect(() => {
    const t = setTimeout(() => {
      if (q !== search.q)
        navigate({ to: ".", search: (p) => ({ ...p, q, page: 1 }), replace: true });
    }, 300);
    return () => clearTimeout(t);
  }, [q, search.q, navigate]);

  const set = (patch: Partial<typeof search>) =>
    navigate({ to: ".", search: (p) => ({ ...p, ...patch, page: patch.page ?? 1 }) });
  const clearFilters = () => {
    setQ("");
    navigate({
      to: ".",
      search: {
        page: 1,
        sort: "recent",
        tab: search.tab,
        q: "",
        from: "",
        to: "",
        account: "",
        category: "",
        type: "",
        txn: "",
      },
    });
  };
  const filterCount = [search.from, search.to, search.account, search.category, search.type].filter(
    Boolean,
  ).length;
  const hasFilters = Boolean(search.q) || filterCount > 0;
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const today = todayISO(new Date(), tz);
  const activePeriod: Period | "custom" = (() => {
    if (!search.from && !search.to) return "all";
    for (const p of PERIODS) {
      if (p.value === "all") continue;
      const r = periodRange(p.value, today);
      if (r.from === search.from && r.to === search.to) return p.value;
    }
    return "custom";
  })();

  return (
    <>
      <PageHeader
        title="Transactions"
        actions={
          <Button onClick={() => openQuickAdd()}>
            <Plus className="size-4" /> Add
          </Button>
        }
      />

      <div
        className="mb-4 flex gap-1 rounded-lg bg-muted p-1"
        role="group"
        aria-label="Transactions view"
      >
        {TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            aria-pressed={tab === t.value}
            onClick={() => {
              if (tab !== t.value)
                navigate({ to: ".", search: (p) => ({ ...p, tab: t.value, page: 1 }) });
            }}
            className={cn(
              "flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              tab === t.value
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "upcoming" ? (
        <UpcomingList userId={user.id} tz={tz} />
      ) : tab === "rules" ? (
        <RulesList userId={user.id} tz={tz} />
      ) : (
        <>
          <div className="mb-4 space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Search merchant or description"
                placeholder="Search merchant or description"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                className="pl-9"
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Date period">
                {PERIODS.map((p) => (
                  <Button
                    key={p.value}
                    type="button"
                    size="sm"
                    variant={activePeriod === p.value ? "secondary" : "outline"}
                    aria-pressed={activePeriod === p.value}
                    onClick={() =>
                      p.value === "all"
                        ? set({ from: "", to: "" })
                        : set(periodRange(p.value, today))
                    }
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
              <Select value={search.sort} onValueChange={(v) => set({ sort: v as TxnSort })}>
                <SelectTrigger aria-label="Sort transactions" className="h-9 w-[10.5rem]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORT_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen((v) => !v)}
              >
                <SlidersHorizontal className="size-4" />
                Filters{filterCount > 0 ? ` (${filterCount})` : ""}
              </Button>
              {hasFilters && (
                <Button variant="ghost" size="sm" onClick={clearFilters}>
                  <X className="size-4" /> Clear
                </Button>
              )}
            </div>
            {filtersOpen && (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label htmlFor="f-from" className="text-xs">
                      From
                    </Label>
                    <Input
                      id="f-from"
                      type="date"
                      value={search.from}
                      onChange={(e) => set({ from: e.target.value })}
                    />
                  </div>
                  <div>
                    <Label htmlFor="f-to" className="text-xs">
                      To
                    </Label>
                    <Input
                      id="f-to"
                      type="date"
                      value={search.to}
                      onChange={(e) => set({ to: e.target.value })}
                    />
                  </div>
                </div>
                <FilterSelect
                  label="Account"
                  value={search.account}
                  onChange={(v) => set({ account: v })}
                  options={sortAccountsWithDefault(
                    accounts,
                    prefs?.default_account_id,
                    (a) => a.account_id,
                  ).map((a) => ({
                    value: a.account_id,
                    label: a.name + (a.archived_at ? " (archived)" : ""),
                  }))}
                />
                <div className="grid grid-cols-2 gap-2">
                  <FilterSelect
                    label="Category"
                    value={search.category}
                    onChange={(v) => set({ category: v })}
                    options={sortWithOtherLast(categories).map((c) => ({
                      value: c.id,
                      label: c.name + (c.kind === "income" ? " (income)" : ""),
                    }))}
                  />
                  <FilterSelect
                    label="Type"
                    value={search.type}
                    onChange={(v) => set({ type: v })}
                    options={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))}
                  />
                </div>
              </div>
            )}
          </div>

          {isLoading ? (
            <div className="flex justify-center p-10">
              <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
            </div>
          ) : isError ? (
            <div className="rounded-lg border p-6 text-sm">
              <p>Unable to load transactions. Check your connection and try again.</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={() => refetch()}>
                Try again
              </Button>
            </div>
          ) : !data || data.rows.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
              {hasFilters ? (
                <>
                  <p>No transactions match these filters.</p>
                  <Button variant="outline" size="sm" className="mt-3" onClick={clearFilters}>
                    Clear filters
                  </Button>
                </>
              ) : (
                <>
                  <p>No transactions yet. Recorded expenses and income appear here.</p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => openQuickAdd()}
                  >
                    <Plus className="size-4" /> Add transaction
                  </Button>
                </>
              )}
            </div>
          ) : (
            <ul className={cn("divide-y rounded-lg border bg-card", isFetching && "opacity-70")}>
              {data.rows.map((t) => (
                <TxnListItem
                  key={t.id}
                  t={t}
                  accName={accName}
                  tz={tz}
                  onOpen={() => set({ txn: t.id, page: search.page })}
                />
              ))}
            </ul>
          )}

          {data && data.total > PAGE_SIZE && (
            <nav className="mt-4 flex items-center justify-between text-sm" aria-label="Pagination">
              <Button
                variant="outline"
                size="sm"
                disabled={filters.page <= 1}
                onClick={() => set({ page: filters.page - 1 })}
              >
                <ChevronLeft className="size-4" /> Previous
              </Button>
              <span className="text-muted-foreground">
                Page {filters.page} of {pages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={filters.page >= pages}
                onClick={() => set({ page: filters.page + 1 })}
              >
                Next <ChevronRight className="size-4" />
              </Button>
            </nav>
          )}

          <TxnDetailSheet
            userId={user.id}
            id={search.txn}
            accName={accName}
            tz={tz}
            onClose={() => navigate({ to: ".", search: (p) => ({ ...p, txn: "" }) })}
          />
        </>
      )}
    </>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div>
      <Label className="text-xs">{label}</Label>
      <Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
        <SelectTrigger aria-label={label} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All</SelectItem>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function entriesOf(t: TxnRow) {
  return t.transaction_entries.map((e) => ({ ...e, amount_paise: Number(e.amount_paise) }));
}

function TxnListItem({
  t,
  accName,
  tz,
  onOpen,
}: {
  t: TxnRow;
  accName: Map<string, string>;
  tz: string;
  onOpen: () => void;
}) {
  const entries = entriesOf(t);
  const amount = displayAmount(t.type, entries);
  const isTransfer = entries.length === 2;
  const sign = isTransfer ? 0 : Math.sign(entries[0]?.amount_paise ?? 0);
  const voided = t.status === "void";
  const future = new Date(t.occurred_at).getTime() > Date.now();
  const title = t.merchant || t.description || t.categories?.name || TYPE_LABEL[t.type] || t.type;
  const sub = isTransfer
    ? `${accName.get(entries.find((e) => e.amount_paise < 0)?.account_id ?? "")} → ${accName.get(entries.find((e) => e.amount_paise > 0)?.account_id ?? "")}`
    : `${TYPE_LABEL[t.type] ?? t.type}${t.categories?.name && title !== t.categories.name ? ` · ${t.categories.name}` : ""} · ${accName.get(entries[0]?.account_id ?? "") ?? ""}`;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <div className="min-w-0">
          <p className={cn("truncate font-medium", voided && "text-muted-foreground line-through")}>
            {isTransfer && <ArrowLeftRight className="mr-1 inline size-3.5" />}
            {title}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {formatDate(t.occurred_at, tz)}
            {t.time_precision === "exact" ? `, ${formatTime(t.occurred_at, tz)}` : ""} · {sub}
          </p>
        </div>
        <div className="text-right">
          <p
            className={cn(
              "tabular-nums font-medium",
              voided ? "text-muted-foreground line-through" : sign > 0 ? "text-positive" : "",
            )}
          >
            {sign > 0 ? "+" : sign < 0 ? "−" : ""}
            {formatPaise(amount)}
          </p>
          {voided && (
            <span className="text-xs font-medium uppercase text-muted-foreground">Voided</span>
          )}
          {future && !voided && (
            <span className="text-xs font-medium uppercase text-muted-foreground">Future</span>
          )}
        </div>
      </button>
    </li>
  );
}

function TxnDetailSheet({
  userId,
  id,
  accName,
  tz,
  onClose,
}: {
  userId: string;
  id: string;
  accName: Map<string, string>;
  tz: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { openEdit, openRefund } = useLedgerSheet();
  const open = Boolean(id);
  const { data: t, isLoading } = useQuery({ ...transactionQuery(userId, id), enabled: open });
  const { data: refunds = [] } = useQuery({
    ...refundsOfQuery(userId, id),
    enabled: open && t?.type === "expense",
  });
  const { data: audit = [] } = useQuery({ ...auditQuery(userId, id), enabled: open });
  const [confirm, setConfirm] = useState(false);
  const [requestId, renew] = useRequestId();
  const activeRefunds = refunds.filter((r) => r.status === "posted");

  const voidTxn = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("void_transaction", {
        p_request_id: requestId,
        p_id: id,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      renew();
      setConfirm(false);
      invalidateLedger(qc);
      toast.success("Transaction voided");
    },
    onError: (e) => {
      if (isDefinitiveError(e)) renew();
      setConfirm(false);
      toast.error(errorMessage(e));
    },
  });

  const entries = t ? entriesOf(t) : [];
  const refundedPaise = activeRefunds.reduce((s, r) => s + displayAmount(r.type, entriesOf(r)), 0);
  const refundable = t ? refundRemaining(displayAmount(t.type, entries), refundedPaise) : 0;
  const editable =
    t && t.status === "posted" && ["expense", "income", "transfer", "refund"].includes(t.type);
  const voidable = t && t.status === "posted" && t.type !== "opening_balance";

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Transaction</SheetTitle>
          <SheetDescription className="sr-only">Details, edit, void and history</SheetDescription>
        </SheetHeader>
        {isLoading ? (
          <Loader2 className="m-4 size-5 animate-spin" />
        ) : !t ? (
          <p className="p-4 text-sm text-muted-foreground">Not found.</p>
        ) : (
          <div className="space-y-5 p-4 pt-0">
            <div>
              <p
                className={cn(
                  "text-3xl font-semibold tracking-tight tabular-nums",
                  t.status === "void" && "text-muted-foreground line-through",
                )}
              >
                {formatPaise(displayAmount(t.type, entries))}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {TYPE_LABEL[t.type]} · {formatDate(t.occurred_at, tz)}
                {t.time_precision === "exact" ? (
                  `, ${formatTime(t.occurred_at, tz)}`
                ) : (
                  <span className="ml-1 text-xs">(date only)</span>
                )}
                {t.source === "recurring" && (
                  <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs font-medium">
                    Recurring
                  </span>
                )}
                {t.status === "void" && (
                  <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs font-medium uppercase">
                    Voided
                  </span>
                )}
              </p>
            </div>
            <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-y-2 text-sm">
              {t.categories?.name && (
                <>
                  <dt className="text-muted-foreground">Category</dt>
                  <dd>{t.categories.name}</dd>
                </>
              )}
              {entries.map((e) => (
                <div key={e.id} className="contents">
                  <dt className="text-muted-foreground">{e.amount_paise < 0 ? "From" : "Into"}</dt>
                  <dd className="truncate">
                    {accName.get(e.account_id) ?? "Account"}{" "}
                    <span className="tabular-nums text-muted-foreground">
                      ({e.amount_paise < 0 ? "−" : "+"}
                      {formatPaise(Math.abs(e.amount_paise))})
                    </span>
                  </dd>
                </div>
              ))}
              {t.merchant && (
                <>
                  <dt className="text-muted-foreground">Merchant</dt>
                  <dd className="break-words">{t.merchant}</dd>
                </>
              )}
              {t.description && (
                <>
                  <dt className="text-muted-foreground">Description</dt>
                  <dd className="break-words">{t.description}</dd>
                </>
              )}
              {t.payment_method && (
                <>
                  <dt className="text-muted-foreground">Payment</dt>
                  <dd>{t.payment_method}</dd>
                </>
              )}
              {t.refund_of_id && (
                <>
                  <dt className="text-muted-foreground">Refund of</dt>
                  <dd>
                    <Link
                      to="."
                      search={(p) => ({ ...p, txn: t.refund_of_id ?? "" })}
                      className="text-primary underline"
                    >
                      Original expense
                    </Link>
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">Added</dt>
              <dd className="tabular-nums text-muted-foreground">
                {formatDate(t.created_at, tz)}, {formatTime(t.created_at, tz)}
              </dd>
            </dl>
            {activeRefunds.length > 0 && (
              <div className="rounded-lg bg-muted p-3 text-sm">
                Refunded {formatPaise(refundedPaise)} in {activeRefunds.length} refund
                {activeRefunds.length > 1 ? "s" : ""}. To void this expense, void its refunds first.
              </div>
            )}
            <div className="flex gap-2">
              {editable && (
                <Button
                  variant="outline"
                  onClick={() => {
                    onClose();
                    openEdit(t);
                  }}
                >
                  Edit
                </Button>
              )}
              {t && t.status === "posted" && t.type === "expense" && refundable > 0 && (
                <Button
                  variant="outline"
                  onClick={() => {
                    onClose();
                    openRefund(t);
                  }}
                >
                  Refund
                </Button>
              )}
              {voidable && (
                <Button
                  variant="destructive"
                  disabled={voidTxn.isPending || activeRefunds.length > 0}
                  onClick={() => setConfirm(true)}
                >
                  Void
                </Button>
              )}
            </div>
            <section>
              <h3 className="mb-2 text-sm font-medium">History</h3>
              <ol className="space-y-2 text-xs">
                {audit
                  .filter((a) => a.table_name === "transactions")
                  .map((a) => (
                    <li key={a.id} className="rounded-md border p-2">
                      <p className="font-medium">
                        {auditLabel(
                          a.action,
                          a.before as Record<string, unknown> | null,
                          a.after as Record<string, unknown> | null,
                        )}
                      </p>
                      <p className="text-muted-foreground">
                        {formatDate(a.created_at, tz)} · {formatTime(a.created_at, tz)}
                      </p>
                    </li>
                  ))}
                {audit.some(
                  (a) => a.table_name === "transaction_entries" && a.action === "DELETE",
                ) && (
                  <li className="text-muted-foreground">
                    Amounts or accounts were changed by an edit.
                  </li>
                )}
              </ol>
            </section>
          </div>
        )}
        <AlertDialog open={confirm} onOpenChange={setConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Void this transaction?</AlertDialogTitle>
              <AlertDialogDescription>
                It stays in history marked as voided and stops counting in balances and totals. This
                can't be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={(e) => {
                  e.preventDefault();
                  if (!voidTxn.isPending) voidTxn.mutate();
                }}
              >
                Void
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}

function auditLabel(
  action: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): string {
  if (action === "INSERT") return "Created";
  if (action === "UPDATE" && before?.["status"] === "posted" && after?.["status"] === "void")
    return "Voided";
  if (action === "UPDATE" && before && after) {
    const fields = [
      "occurred_at",
      "category_id",
      "merchant",
      "description",
      "payment_method",
      "tags",
    ].filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]));
    const names: Record<string, string> = {
      occurred_at: "date",
      category_id: "category",
      merchant: "merchant",
      description: "description",
      payment_method: "payment method",
      tags: "tags",
    };
    return fields.length ? `Edited: ${fields.map((f) => names[f]).join(", ")}` : "Edited";
  }
  return action;
}
