import { useState } from "react";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Download, Loader2, Upload } from "lucide-react";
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { balancesQuery, categoriesQuery, LEDGER_KEYS, preferencesQuery } from "@/lib/queries";
import { IMPORT_TEMPLATE_CSV, downloadCsv, parseCsvText } from "@/lib/exports";
import {
  EMPTY_MAPPING,
  IMPORT_FIELDS,
  IMPORT_HEADERS,
  assignImportRequestIds,
  fetchExistingImportRows,
  guessMapping,
  importCounts,
  markImportDuplicates,
  parseImportRows,
  type ColumnMapping,
  type DateFormat,
  type ImportAccount,
  type ImportCategory,
  type ImportOptions,
  type ImportRow,
} from "@/lib/importCsv";
import { supabase } from "@/lib/supabase";
import { errorMessage } from "@/lib/ledger";
import { formatPaise } from "@/lib/money";
import { COMMON_TIMEZONES, formatDate } from "@/lib/dates";
import { cn, sortAccountsWithDefault, sortWithOtherLast } from "@/lib/utils";

const MAX_ROWS = 5000;

function addOneDay(iso: string): string {
  return new Date(new Date(iso).getTime() + 86_400_000).toISOString();
}

function statusLabel(row: ImportRow): { text: string; tone: string } {
  switch (row.status) {
    case "valid":
      return row.duplicateOf
        ? { text: "Duplicate (kept)", tone: "text-amber-600" }
        : { text: "Ready", tone: "text-positive" };
    case "invalid":
      return { text: "Error", tone: "text-destructive" };
    case "duplicate":
      return { text: "Duplicate (skipped)", tone: "text-muted-foreground" };
    case "posted":
      return { text: "Imported", tone: "text-positive" };
    case "failed":
      return { text: "Failed", tone: "text-destructive" };
    case "uncertain":
      return { text: "Not confirmed", tone: "text-amber-600" };
  }
  return { text: row.status, tone: "" };
}

export function ImportPanel({ userId, tz }: { userId: string; tz: string }) {
  const qc = useQueryClient();
  const { data: balances } = useSuspenseQuery(balancesQuery(userId));
  const { data: categoryRows } = useSuspenseQuery(categoriesQuery(userId));
  const { data: prefs } = useSuspenseQuery(preferencesQuery(userId));

  const accounts: ImportAccount[] = balances.map((b) => ({
    id: b.account_id,
    name: b.name,
    archived_at: b.archived_at,
  }));
  const importCategories: ImportCategory[] = categoryRows.map((c) => ({
    id: c.id,
    name: c.name,
    kind: c.kind,
    archived_at: c.archived_at,
  }));
  const activeAccounts = sortAccountsWithDefault(
    accounts.filter((a) => !a.archived_at),
    prefs?.default_account_id,
    (a) => a.id,
  );
  const expenseCategories = sortWithOtherLast(
    importCategories.filter((c) => !c.archived_at && c.kind === "expense"),
  );
  const incomeCategories = sortWithOtherLast(
    importCategories.filter((c) => !c.archived_at && c.kind === "income"),
  );
  const zones = COMMON_TIMEZONES.includes(tz) ? COMMON_TIMEZONES : [tz, ...COMMON_TIMEZONES];

  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [dataRows, setDataRows] = useState<string[][]>([]);
  const [parseErrors, setParseErrors] = useState<string[]>([]);
  const [mapping, setMapping] = useState<ColumnMapping>(EMPTY_MAPPING);
  const [dateFormat, setDateFormat] = useState<DateFormat>("yyyy-mm-dd");
  const [timeZone, setTimeZone] = useState(tz);
  const [defaultType, setDefaultType] = useState<"income" | "expense">("expense");
  const [defaultAccountId, setDefaultAccountId] = useState("");
  const [defaultExpenseCategoryId, setDefaultExpenseCategoryId] = useState("");
  const [defaultIncomeCategoryId, setDefaultIncomeCategoryId] = useState("");
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [plan, setPlan] = useState<ImportRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [posting, setPosting] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [confirmOpen, setConfirmOpen] = useState(false);

  const effectiveAccount = defaultAccountId || activeAccounts[0]?.id || "";
  const effectiveExpense = defaultExpenseCategoryId || expenseCategories[0]?.id || "";
  const effectiveIncome = defaultIncomeCategoryId || incomeCategories[0]?.id || "";
  const counts = plan ? importCounts(plan) : null;
  const postedCount = plan?.filter((r) => r.status === "posted").length ?? 0;
  const failedCount = plan?.filter((r) => r.status === "failed").length ?? 0;
  const canValidate = headers.length > 0 && mapping.date >= 0 && mapping.amount >= 0;

  const validRows = plan?.filter((r) => r.status === "valid") ?? [];
  const validExpenses = validRows
    .filter((r) => r.type === "expense")
    .reduce((s, r) => s + (r.amountPaise ?? 0), 0);
  const validIncome = validRows
    .filter((r) => r.type === "income")
    .reduce((s, r) => s + (r.amountPaise ?? 0), 0);

  function touch() {
    setPlan(null);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast.error("Choose a CSV file smaller than 5 MB");
      return;
    }
    const text = await file.text();
    const parsed = parseCsvText(text);
    if (parsed.errors.length > 0) setParseErrors(parsed.errors);
    else setParseErrors([]);
    const [headerRow, ...body] = parsed.rows;
    if (!headerRow || headerRow.every((h) => !h.trim())) {
      toast.error("The file needs a header row naming its columns");
      return;
    }
    if (body.length > MAX_ROWS) {
      toast.error(`This file has ${body.length} rows; the limit is ${MAX_ROWS} per import`);
      return;
    }
    setFileName(file.name);
    setHeaders(headerRow.map((h) => h.trim()));
    setDataRows(body);
    setMapping(guessMapping(headerRow));
    setPlan(null);
  }

  function currentOptions(): ImportOptions {
    return {
      dateFormat,
      defaultType,
      defaultAccountId: effectiveAccount,
      defaultExpenseCategoryId: effectiveExpense,
      defaultIncomeCategoryId: effectiveIncome,
      timeZone,
    };
  }

  async function validate() {
    setBusy(true);
    try {
      const parsed = parseImportRows({
        rows: dataRows,
        mapping,
        options: currentOptions(),
        accounts,
        categories: importCategories,
      });
      if (parsed.length === 0) {
        toast.error("No non-empty rows found with the current column mapping");
        setPlan([]);
        return;
      }
      let existing = [] as Awaited<ReturnType<typeof fetchExistingImportRows>>;
      const times = parsed.map((r) => r.occurredAt).filter((t): t is string => t !== null);
      if (times.length > 0) {
        const min = times.reduce((a, b) => (a < b ? a : b));
        const max = times.reduce((a, b) => (a > b ? a : b));
        existing = await fetchExistingImportRows(min, addOneDay(max));
      }
      const marked = markImportDuplicates(parsed, existing, skipDuplicates);
      const withIds = await assignImportRequestIds(userId, marked);
      setPlan(withIds);
      const c = importCounts(withIds);
      const kept = withIds.filter((r) => r.status === "valid" && r.duplicateOf).length;
      toast.success(
        `${c.valid} ready${kept > 0 ? ` (${kept} repeat existing)` : ""} · ${c.invalid} with errors · ${
          c.duplicate
        } duplicate${c.duplicate === 1 ? "" : "s"}`,
      );
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function postRow(row: ImportRow) {
    const amount = row.amountPaise ?? 0;
    const { error } = await supabase.rpc("post_transaction", {
      p_request_id: row.requestId ?? "",
      p_type: row.type ?? "expense",
      p_occurred_at: row.occurredAt ?? "",
      p_entries: [
        {
          account_id: row.accountId ?? "",
          amount_paise: row.type === "expense" ? -amount : amount,
        },
      ],
      p_time_precision: row.precision,
      p_category_id: row.categoryId ?? "",
      ...(row.merchant ? { p_merchant: row.merchant } : {}),
      ...(row.description ? { p_description: row.description } : {}),
      ...(row.paymentMethod ? { p_payment_method: row.paymentMethod } : {}),
    });
    if (error) throw error;
  }

  async function run(rows: ImportRow[]) {
    const targets = rows.filter(
      (r) =>
        r.status === "valid" &&
        r.requestId &&
        r.occurredAt &&
        r.type &&
        r.amountPaise &&
        r.accountId &&
        r.categoryId,
    );
    if (targets.length === 0) return;
    setPosting(true);
    setProgress({ done: 0, total: targets.length });
    const next = new Map((plan ?? []).map((r) => [r.rowNumber, r]));
    let imported = 0;
    let failed = 0;
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]!;
      try {
        await postRow(row);
        next.set(row.rowNumber, { ...row, status: "posted", error: null });
        imported += 1;
      } catch (e) {
        next.set(row.rowNumber, { ...row, status: "failed", error: errorMessage(e) });
        failed += 1;
      }
      setPlan([...next.values()].sort((a, b) => a.rowNumber - b.rowNumber));
      setProgress({ done: i + 1, total: targets.length });
    }
    LEDGER_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    setPosting(false);
    if (failed === 0) toast.success(`Imported ${imported} transaction${imported === 1 ? "" : "s"}`);
    else
      toast.error(
        `${imported} imported, ${failed} failed. Failed rows keep their safe request id, so you can retry them.`,
      );
  }

  return (
    <div>
      <section className="rounded-xl border bg-card p-4" aria-label="Install the import template">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-medium">Start from the template</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Columns: {IMPORT_HEADERS.join(", ")}. Only income and expenses can be imported.
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => downloadCsv(IMPORT_TEMPLATE_CSV, "finledger-import-template.csv")}
          >
            <Download className="size-4" /> Template CSV
          </Button>
        </div>
        <div className="mt-3">
          <Label htmlFor="import-file" className="text-xs">
            CSV file
          </Label>
          <Input
            id="import-file"
            type="file"
            accept=".csv,text/csv"
            className="mt-1 max-w-md cursor-pointer"
            disabled={posting}
            onChange={(e) => onFile(e.target.files?.[0])}
          />
          {fileName && (
            <p className="mt-1 text-xs text-muted-foreground">
              {fileName} · {dataRows.length} data row{dataRows.length === 1 ? "" : "s"}
            </p>
          )}
          {parseErrors.length > 0 && (
            <p className="mt-1 text-xs text-destructive">CSV warning: {parseErrors[0]}</p>
          )}
        </div>
      </section>

      {headers.length > 0 && (
        <>
          <section className="mt-4 rounded-xl border bg-card p-4" aria-label="Column mapping">
            <h2 className="text-sm font-medium">Column mapping</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Match your file's columns to FinLedger fields. Unmapped optional fields fall back to
              the defaults below.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {IMPORT_FIELDS.map((field) => (
                <div key={field.key}>
                  <Label className="text-xs">
                    {field.label}
                    {field.required ? " *" : ""}
                  </Label>
                  <Select
                    value={String(mapping[field.key])}
                    onValueChange={(v) => {
                      setMapping((m) => ({ ...m, [field.key]: Number(v) }));
                      touch();
                    }}
                  >
                    <SelectTrigger className="mt-1 w-full" aria-label={`Map ${field.label}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="-1">Not mapped</SelectItem>
                      {headers.map((h, i) => (
                        <SelectItem key={`${field.key}-${i}`} value={String(i)}>
                          {h || `Column ${i + 1}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <Label className="text-xs">Date format</Label>
                <Select
                  value={dateFormat}
                  onValueChange={(v) => {
                    setDateFormat(v as DateFormat);
                    touch();
                  }}
                >
                  <SelectTrigger className="mt-1 w-full" aria-label="Date format">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="yyyy-mm-dd">YYYY-MM-DD</SelectItem>
                    <SelectItem value="dd/mm/yyyy">DD/MM/YYYY</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Timezone for dates and times</Label>
                <Select
                  value={timeZone}
                  onValueChange={(v) => {
                    setTimeZone(v);
                    touch();
                  }}
                >
                  <SelectTrigger className="mt-1 w-full" aria-label="Import timezone">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {zones.map((z) => (
                      <SelectItem key={z} value={z}>
                        {z}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Default type when unmapped</Label>
                <Select
                  value={defaultType}
                  onValueChange={(v) => {
                    setDefaultType(v as "income" | "expense");
                    touch();
                  }}
                >
                  <SelectTrigger className="mt-1 w-full" aria-label="Default transaction type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="expense">Expense</SelectItem>
                    <SelectItem value="income">Income</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Default account</Label>
                <Select
                  value={effectiveAccount}
                  onValueChange={(v) => {
                    setDefaultAccountId(v);
                    touch();
                  }}
                >
                  <SelectTrigger className="mt-1 w-full" aria-label="Default import account">
                    <SelectValue placeholder="Choose an account" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeAccounts.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Default expense category</Label>
                <Select
                  value={effectiveExpense}
                  onValueChange={(v) => {
                    setDefaultExpenseCategoryId(v);
                    touch();
                  }}
                >
                  <SelectTrigger className="mt-1 w-full" aria-label="Default expense category">
                    <SelectValue placeholder="Choose a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {expenseCategories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Default income category</Label>
                <Select
                  value={effectiveIncome}
                  onValueChange={(v) => {
                    setDefaultIncomeCategoryId(v);
                    touch();
                  }}
                >
                  <SelectTrigger className="mt-1 w-full" aria-label="Default income category">
                    <SelectValue placeholder="Choose a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {incomeCategories.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <label className="mt-4 flex items-center gap-2 text-sm">
              <Checkbox
                checked={skipDuplicates}
                onCheckedChange={(v) => {
                  setSkipDuplicates(v === true);
                  touch();
                }}
              />
              Skip rows that repeat a row in this file or an existing posted transaction
            </label>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button onClick={validate} disabled={!canValidate || busy || posting}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                Validate rows
              </Button>
              {!canValidate && (
                <span className="text-xs text-muted-foreground">
                  Map both Date and Amount to validate.
                </span>
              )}
            </div>
          </section>

          {plan && (
            <section className="mt-4" aria-label="Import preview">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-medium">
                  Preview
                  {counts && (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {counts.valid} ready · {counts.invalid} errors · {counts.duplicate} duplicates
                      · {counts.total} rows
                    </span>
                  )}
                </h2>
                <div className="flex flex-wrap gap-2">
                  {failedCount > 0 && (
                    <Button
                      variant="outline"
                      disabled={posting}
                      onClick={() => run(plan.filter((r) => r.status === "failed"))}
                    >
                      Retry {failedCount} failed
                    </Button>
                  )}
                  <Button
                    disabled={posting || validRows.length === 0}
                    onClick={() => setConfirmOpen(true)}
                  >
                    {posting ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Upload className="size-4" />
                    )}
                    {posting
                      ? `Importing ${progress.done} of ${progress.total}`
                      : `Import ${validRows.length} row${validRows.length === 1 ? "" : "s"}`}
                  </Button>
                </div>
              </div>

              <p className="mt-2 text-xs text-muted-foreground">
                {validIncome > 0 && <>Income {formatPaise(validIncome)}. </>}
                {validExpenses > 0 && <>Expenses {formatPaise(validExpenses)}. </>}
                Imported rows go through the normal ledger, so balances, budgets and reports update.
                {postedCount > 0 && ` ${postedCount} already imported.`}
              </p>

              <div className="mt-3 overflow-x-auto rounded-xl border bg-card">
                <table className="w-full min-w-[720px] text-sm">
                  <thead>
                    <tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
                      <th className="px-3 py-2 font-medium">Row</th>
                      <th className="px-3 py-2 font-medium">Date</th>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 text-right font-medium">Amount</th>
                      <th className="px-3 py-2 font-medium">Account</th>
                      <th className="px-3 py-2 font-medium">Category</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.slice(0, 100).map((row) => {
                      const status = statusLabel(row);
                      return (
                        <tr key={row.rowNumber} className="border-b last:border-0 align-top">
                          <td className="px-3 py-2 tabular-nums text-muted-foreground">
                            {row.rowNumber}
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {row.date ? formatDate(row.date, timeZone) : "—"}
                            {row.time ? ` ${row.time}` : ""}
                          </td>
                          <td className="px-3 py-2 capitalize">{row.type ?? "—"}</td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {row.amountPaise !== null ? formatPaise(row.amountPaise) : "—"}
                          </td>
                          <td className="max-w-[10rem] truncate px-3 py-2">
                            {row.accountName ?? "—"}
                          </td>
                          <td className="max-w-[10rem] truncate px-3 py-2">
                            {row.categoryName ?? "—"}
                          </td>
                          <td className="px-3 py-2">
                            <span className={cn("text-xs font-medium", status.tone)}>
                              {status.text}
                            </span>
                            {row.error && (
                              <p className="mt-0.5 max-w-xs whitespace-normal text-xs text-destructive">
                                {row.error}
                              </p>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {plan.length > 100 && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Showing the first 100 of {plan.length} rows. Validation and import cover every
                  row.
                </p>
              )}
            </section>
          )}
        </>
      )}

      <AlertDialog open={confirmOpen} onOpenChange={(o) => !o && !posting && setConfirmOpen(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Import {validRows.length} transaction{validRows.length === 1 ? "" : "s"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              They are posted through the normal ledger with duplicate protection. You can retry
              failed rows safely; already imported rows are never posted twice. Rows with errors or
              skipped duplicates are not imported.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={posting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={posting}
              onClick={(e) => {
                e.preventDefault();
                setConfirmOpen(false);
                if (plan) run(plan.filter((r) => r.status === "valid"));
              }}
            >
              Import
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
