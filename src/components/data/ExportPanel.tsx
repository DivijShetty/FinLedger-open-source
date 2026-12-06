import { useState, type ReactNode } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Download, FileJson, FileSpreadsheet, FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";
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
import {
  EMPTY_EXPORT_FILTERS,
  buildJsonExport,
  buildTransactionsCsv,
  downloadBlob,
  downloadCsv,
  downloadJson,
  exportFilename,
  fetchExportAccounts,
  fetchExportTransactions,
  transactionCsvRows,
  TXN_CSV_HEADERS,
  type ExportFilters,
} from "@/lib/exports";
import { buildXlsxBlob, type XlsxCell, type XlsxSheetSpec } from "@/lib/xlsxReport";
import { balancesQuery, categoriesQuery, preferencesQuery, profileQuery } from "@/lib/queries";
import { errorMessage } from "@/lib/ledger";
import { todayISO } from "@/lib/dates";
import { DEFAULT_CURRENCY, isCurrency } from "@/lib/money";
import { sortAccountsWithDefault, sortWithOtherLast } from "@/lib/utils";

const ALL = "__all__";

const TYPE_OPTIONS = [
  { value: "", label: "All types" },
  { value: "income", label: "Income" },
  { value: "expense", label: "Expense" },
  { value: "refund", label: "Refund" },
  { value: "transfer", label: "Transfer" },
  { value: "adjustment", label: "Adjustment" },
  { value: "opening_balance", label: "Opening balance" },
  { value: "loan_repayment", label: "Loan repayment" },
  { value: "loan_payment_pending", label: "Loan payment pending" },
  { value: "investment_contribution", label: "Investment contribution" },
  { value: "investment_withdrawal", label: "Investment withdrawal" },
];

const SHEET_NAMES: Record<string, string> = {
  profiles: "Profile",
  user_preferences: "Preferences",
  transaction_entries: "Transaction entries",
  loan_repayments: "Loan repayments",
  investment_operations: "Investment operations",
  investment_valuations: "Valuations",
  savings_goals: "Savings goals",
  goal_allocations: "Goal allocations",
  recurrence_rules: "Recurrence rules",
  recurrence_occurrences: "Recurrence occurrences",
};

function sheetCell(value: unknown): XlsxCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return value.join("; ");
  return JSON.stringify(value);
}

function sheetFromRows(name: string, rows: Record<string, unknown>[]): XlsxSheetSpec {
  const keys: string[] = [];
  for (const row of rows)
    for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
  const headers = keys.length > 0 ? keys : ["(no rows)"];
  return {
    name,
    headers,
    rows: rows.map((row) => keys.map((key) => sheetCell(row[key]))),
  };
}

export function ExportPanel({ userId, tz }: { userId: string; tz: string }) {
  const { data: balances } = useSuspenseQuery(balancesQuery(userId));
  const { data: categories } = useSuspenseQuery(categoriesQuery(userId));
  const { data: prefs } = useSuspenseQuery(preferencesQuery(userId));
  const { data: profile } = useSuspenseQuery(profileQuery(userId));
  const currency = isCurrency(prefs?.currency) ? prefs.currency : DEFAULT_CURRENCY;

  const [filters, setFilters] = useState<ExportFilters>(EMPTY_EXPORT_FILTERS);
  const [busy, setBusy] = useState<"csv" | "xlsx" | "json" | null>(null);

  const set = <K extends keyof ExportFilters>(key: K, value: ExportFilters[K]) =>
    setFilters((f) => ({ ...f, [key]: value }));

  const suffix = `${filters.fromDate || "all"}-to-${filters.toDate || "all"}`;
  const rangeInvalid =
    filters.fromDate !== "" && filters.toDate !== "" && filters.fromDate > filters.toDate;

  async function gather(): Promise<{
    rows: Awaited<ReturnType<typeof fetchExportTransactions>>;
    accounts: Map<string, string>;
  }> {
    if (rangeInvalid) throw new Error("The start date is after the end date");
    const [rows, accounts] = await Promise.all([
      fetchExportTransactions(filters, tz),
      fetchExportAccounts(),
    ]);
    if (rows.length === 0) throw new Error("No transactions match these filters");
    return { rows, accounts };
  }

  async function exportCsv() {
    setBusy("csv");
    try {
      const { rows, accounts } = await gather();
      const csv = buildTransactionsCsv(rows, accounts, tz, currency);
      downloadCsv(csv, exportFilename("transactions", suffix, "csv"));
      toast.success(`Exported ${rows.length} transaction${rows.length === 1 ? "" : "s"} to CSV`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function exportXlsx() {
    setBusy("xlsx");
    try {
      const [{ rows, accounts }, envelope] = await Promise.all([
        gather(),
        buildJsonExport(userId, profile, prefs),
      ]);
      const tables = envelope["data"] as Record<string, Record<string, unknown>[]>;
      const now = new Date();
      const summary: XlsxSheetSpec = {
        name: "Summary",
        headers: ["Field", "Value"],
        rows: [
          [
            "Report generated",
            `${new Date(now).toLocaleString("en-IN", { timeZone: tz })} (${tz})`,
          ],
          ["Period", `${filters.fromDate || "beginning"} to ${filters.toDate || "today"}`],
          ["Account filter", filters.accountId ? "one account" : "all accounts"],
          ["Category filter", filters.categoryId ? "one category" : "all categories"],
          ["Type filter", filters.type || "all types"],
          ["Voided transactions", filters.includeVoided ? "included" : "excluded"],
          ["Transactions in this workbook", rows.length],
          ["Currency", `${currency}; exact amounts are integer paise (2 decimals)`],
          ["Timezone", tz],
          [
            "Note",
            "Your data export, not a database recovery backup. Sign-in sessions, credentials and other users' records are excluded.",
          ],
        ],
      };
      const sheets: XlsxSheetSpec[] = [
        summary,
        {
          name: "Transactions",
          headers: TXN_CSV_HEADERS,
          rows: transactionCsvRows(rows, accounts, tz, currency),
        },
      ];
      for (const [table, tableRows] of Object.entries(tables)) {
        if (table === "transactions") continue;
        sheets.push(sheetFromRows(SHEET_NAMES[table] ?? table, tableRows));
      }
      const blob = await buildXlsxBlob(sheets);
      downloadBlob(blob, exportFilename("report", suffix, "xlsx"));
      toast.success("Workbook exported");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function exportJson() {
    setBusy("json");
    try {
      const envelope = await buildJsonExport(userId, profile, prefs);
      downloadJson(envelope, `finledger-data-${todayISO(new Date(), tz)}.json`);
      toast.success("Full data export downloaded");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <section className="rounded-lg border bg-card p-4" aria-label="Transaction export filters">
        <h2 className="text-sm font-medium">Transaction filters</h2>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div>
            <Label htmlFor="export-from" className="text-xs">
              From
            </Label>
            <Input
              id="export-from"
              type="date"
              value={filters.fromDate}
              max={filters.toDate || undefined}
              onChange={(e) => set("fromDate", e.target.value)}
              className="mt-1 w-40"
            />
          </div>
          <div>
            <Label htmlFor="export-to" className="text-xs">
              To
            </Label>
            <Input
              id="export-to"
              type="date"
              value={filters.toDate}
              min={filters.fromDate || undefined}
              onChange={(e) => set("toDate", e.target.value)}
              className="mt-1 w-40"
            />
          </div>
          <div>
            <Label className="text-xs">Account</Label>
            <Select
              value={filters.accountId || ALL}
              onValueChange={(v) => set("accountId", v === ALL ? "" : v)}
            >
              <SelectTrigger className="mt-1 w-44" aria-label="Export account filter">
                <SelectValue placeholder="All accounts" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All accounts</SelectItem>
                {sortAccountsWithDefault(
                  balances,
                  prefs?.default_account_id,
                  (b) => b.account_id,
                ).map((b) => (
                  <SelectItem key={b.account_id} value={b.account_id}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Category</Label>
            <Select
              value={filters.categoryId || ALL}
              onValueChange={(v) => set("categoryId", v === ALL ? "" : v)}
            >
              <SelectTrigger className="mt-1 w-44" aria-label="Export category filter">
                <SelectValue placeholder="All categories" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All categories</SelectItem>
                {sortWithOtherLast(categories).map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">Type</Label>
            <Select
              value={filters.type || ALL}
              onValueChange={(v) => set("type", v === ALL ? "" : v)}
            >
              <SelectTrigger className="mt-1 w-44" aria-label="Export type filter">
                <SelectValue placeholder="All types" />
              </SelectTrigger>
              <SelectContent>
                {TYPE_OPTIONS.map((t) => (
                  <SelectItem key={t.value || ALL} value={t.value || ALL}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <Checkbox
              checked={filters.includeVoided}
              onCheckedChange={(v) => set("includeVoided", v === true)}
            />
            Include voided
          </label>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Dates are local calendar dates in {tz}. Leave empty to include everything.
        </p>
      </section>

      <section className="mt-4 grid gap-4 lg:grid-cols-3" aria-label="Export formats">
        <ExportCard
          icon={<FileText className="size-5" />}
          title="Transactions (CSV)"
          description="One row per transaction with the exact amount, its currency and paise value, accounts, category, narrations and refund links. Spreadsheet-safe."
          action={
            <Button onClick={exportCsv} disabled={busy !== null || rangeInvalid}>
              {busy === "csv" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              Download CSV
            </Button>
          }
        />
        <ExportCard
          icon={<FileSpreadsheet className="size-5" />}
          title="Report workbook (XLSX)"
          description="A multi-sheet workbook: filtered transactions plus accounts, categories, budgets, loans, investments, goals and recurring rules."
          action={
            <Button onClick={exportXlsx} disabled={busy !== null || rangeInvalid}>
              {busy === "xlsx" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              Download XLSX
            </Button>
          }
        />
        <ExportCard
          icon={<FileJson className="size-5" />}
          title="Everything (JSON)"
          description="Your complete structured data: accounts, ledger, budgets, loans, investments and goals, with ids and relationships intact."
          action={
            <Button onClick={exportJson} disabled={busy !== null}>
              {busy === "json" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              Download JSON
            </Button>
          }
        />
      </section>

      <p className="mt-4 text-xs text-muted-foreground">
        Files are generated in this browser and downloaded directly; nothing is uploaded to a
        server. These are data exports, not database recovery backups — recovery backups live with
        the service operator and are verified separately.
      </p>
    </div>
  );
}

function ExportCard({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action: ReactNode;
}) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex items-center gap-2 text-muted-foreground">
        {icon}
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{description}</p>
      <div className="mt-3">{action}</div>
    </div>
  );
}
