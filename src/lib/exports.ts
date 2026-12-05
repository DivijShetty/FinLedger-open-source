// Client-side exports. Files are built in the browser and downloaded directly;
// nothing is uploaded to or stored on a server. Amounts are exported as exact
// integer paise alongside a display rupee value.

import Papa from "papaparse";
import { supabase } from "@/lib/supabase";
import { displayAmount } from "@/lib/ledger";
import { zonedParts, zonedToISO } from "@/lib/dates";
import { DEFAULT_CURRENCY, isCurrency } from "@/lib/money";
import type { Database } from "@/integrations/supabase/types";

export const EXPORT_VERSION = 1;

/** Prefix a spreadsheet text cell that would otherwise be read as a formula. */
export function sanitizeSpreadsheetCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** Exact fixed-point rupee string from integer paise, without floating point. */
export function paiseToDecimal(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(paise));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function csvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "number" ? String(value) : sanitizeSpreadsheetCell(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 CSV with CRLF line endings. Numbers are written unquoted. */
export function toCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  return [headers, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n");
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function downloadText(text: string, mime: string, filename: string): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}

export function downloadCsv(csv: string, filename: string): void {
  // The BOM keeps Indian rupee text and non-ASCII names intact in Excel.
  downloadText(`\uFEFF${csv}`, "text/csv;charset=utf-8", filename);
}

export function downloadJson(value: unknown, filename: string): void {
  downloadText(JSON.stringify(value, null, 2), "application/json;charset=utf-8", filename);
}

export function exportFilename(prefix: string, suffix: string, extension: string): string {
  return `finledger-${prefix}-${suffix}.${extension}`;
}

export type ExportAccount = { id: string; name: string; type?: string };

export type ExportTxn = {
  id: string;
  type: string;
  status: string;
  occurred_at: string;
  time_precision: string;
  merchant: string | null;
  description: string | null;
  payment_method: string | null;
  tags: string[] | null;
  refund_of_id: string | null;
  source: string;
  created_at: string;
  category_id: string | null;
  categories: { name: string } | null;
  transaction_entries: { account_id: string; amount_paise: number }[];
};

const EXPORT_SELECT =
  "id, type, status, occurred_at, time_precision, merchant, description, payment_method, tags, refund_of_id, source, created_at, category_id, categories!transactions_category_id_user_id_fkey(name), transaction_entries!transaction_entries_transaction_id_user_id_fkey(account_id, amount_paise)";

export type ExportFilters = {
  fromDate: string;
  toDate: string;
  accountId: string;
  categoryId: string;
  type: string;
  includeVoided: boolean;
};

export const EMPTY_EXPORT_FILTERS: ExportFilters = {
  fromDate: "",
  toDate: "",
  accountId: "",
  categoryId: "",
  type: "",
  includeVoided: false,
};

function addDaysISO(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + 1)).toISOString().slice(0, 10);
}

/** Every transaction matching the filters, in chronological order, in pages of 1000. */
export async function fetchExportTransactions(
  filters: ExportFilters,
  timeZone: string,
): Promise<ExportTxn[]> {
  const startISO = filters.fromDate ? zonedToISO(filters.fromDate, "00:00", timeZone) : null;
  const endISO = filters.toDate ? zonedToISO(addDaysISO(filters.toDate), "00:00", timeZone) : null;

  const rows: ExportTxn[] = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from("transactions").select(EXPORT_SELECT);
    if (!filters.includeVoided) q = q.eq("status", "posted");
    if (filters.categoryId) q = q.eq("category_id", filters.categoryId);
    if (filters.type) q = q.eq("type", filters.type as Database["public"]["Enums"]["txn_type"]);
    if (startISO) q = q.gte("occurred_at", startISO);
    if (endISO) q = q.lt("occurred_at", endISO);
    const { data, error } = await q
      .order("occurred_at")
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...((data ?? []) as unknown as ExportTxn[]));
    if (!data || data.length < 1000) break;
  }
  if (!filters.accountId) return rows;
  return rows.filter((t) => t.transaction_entries.some((e) => e.account_id === filters.accountId));
}

export async function fetchExportAccounts(): Promise<Map<string, string>> {
  const { data, error } = await supabase.from("accounts").select("id, name");
  if (error) throw error;
  return new Map((data ?? []).map((a) => [a.id, a.name]));
}

export const TXN_CSV_HEADERS = [
  "Transaction ID",
  "Date",
  "Time",
  "Occurred at (UTC)",
  "Type",
  "Status",
  "Amount",
  "Currency",
  "Amount (paise)",
  "Account",
  "To account",
  "Category",
  "Merchant / payee",
  "Description",
  "Payment method",
  "Tags",
  "Refund of",
  "Source",
  "Time precision",
];

/** One CSV row per transaction; two-entry transactions name both accounts. */
export function transactionCsvRows(
  rows: ExportTxn[],
  accountNames: Map<string, string>,
  timeZone: string,
  currency: string = DEFAULT_CURRENCY,
): (string | number)[][] {
  const code = isCurrency(currency) ? currency : DEFAULT_CURRENCY;
  return rows.map((t) => {
    const entries = t.transaction_entries.map((e) => ({
      ...e,
      amount_paise: Number(e.amount_paise),
    }));
    const local = zonedParts(t.occurred_at, timeZone);
    const name = (id: string) => accountNames.get(id) ?? id;
    const from = entries
      .filter((e) => e.amount_paise < 0)
      .map((e) => name(e.account_id))
      .join("; ");
    const to = entries
      .filter((e) => e.amount_paise > 0)
      .map((e) => name(e.account_id))
      .join("; ");
    const single = entries.length === 1 ? entries[0] : undefined;
    const amount = displayAmount(t.type, entries);
    return [
      t.id,
      local.date,
      local.time,
      t.occurred_at,
      t.type,
      t.status,
      paiseToDecimal(amount),
      code,
      amount,
      single ? name(single.account_id) : from,
      single ? "" : to,
      t.categories?.name ?? "",
      t.merchant ?? "",
      t.description ?? "",
      t.payment_method ?? "",
      (t.tags ?? []).join("; "),
      t.refund_of_id ?? "",
      t.source,
      t.time_precision,
    ];
  });
}

export function buildTransactionsCsv(
  rows: ExportTxn[],
  accountNames: Map<string, string>,
  timeZone: string,
  currency: string = DEFAULT_CURRENCY,
): string {
  return toCsv(TXN_CSV_HEADERS, transactionCsvRows(rows, accountNames, timeZone, currency));
}

export const IMPORT_TEMPLATE_HEADERS = [
  "Date",
  "Time",
  "Type",
  "Amount",
  "Account",
  "Category",
  "Merchant / payee",
  "Description",
  "Payment method",
];

export const IMPORT_TEMPLATE_CSV = toCsv(IMPORT_TEMPLATE_HEADERS, [
  [
    "2026-01-15",
    "09:30",
    "expense",
    "450.00",
    "Everyday account",
    "Groceries",
    "Corner shop",
    "",
    "UPI",
  ],
  [
    "2026-01-01",
    "",
    "income",
    "50000.00",
    "Everyday account",
    "Salary",
    "Employer",
    "January salary",
    "Bank transfer",
  ],
]);

type ProfileLike = { id: string; display_name: string | null; email: string | null } | null;
type PrefsLike = { currency: string; timezone: string; date_format: string } | null;

/** The export envelope, separated from fetching so its contents can be tested. */
export function composeJsonExport(args: {
  userId: string;
  profile: ProfileLike;
  prefs: PrefsLike;
  tables: Record<string, unknown[]>;
  now?: Date;
}): Record<string, unknown> {
  const { userId, profile, prefs, tables, now = new Date() } = args;
  return {
    format: "finledger-json-export",
    version: EXPORT_VERSION,
    application: "FinLedger",
    generated_at: now.toISOString(),
    note:
      "This file is your data export, not a database recovery backup. " +
      "Sign-in sessions, credentials, server backups and other users' records are not included.",
    user: {
      id: userId,
      display_name: profile?.display_name ?? null,
      email: profile?.email ?? null,
    },
    preferences: {
      currency: prefs?.currency ?? "INR",
      timezone: prefs?.timezone ?? "Asia/Kolkata",
      date_format: prefs?.date_format ?? "DD/MM/YYYY",
    },
    counts: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])),
    data: tables,
  };
}

async function fetchAllRows<T>(
  make: (
    from: number,
    size: number,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make(from, 1000);
    if (error) throw error;
    const page = (data ?? []) as T[];
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

const TRANSACTION_COLUMNS =
  "id, type, status, occurred_at, time_precision, merchant, description, payment_method, tags, refund_of_id, source, created_at, updated_at, category_id, user_id";

/** Fetch one user-scoped table in pages. The unexported request key never leaves transactions. */
async function fetchUserTable(
  userId: string,
  table:
    | "accounts"
    | "categories"
    | "transaction_entries"
    | "budgets"
    | "loans"
    | "loan_repayments"
    | "recurrence_rules"
    | "recurrence_occurrences"
    | "investments"
    | "investment_operations"
    | "investment_valuations"
    | "savings_goals"
    | "goal_allocations",
): Promise<Record<string, unknown>[]> {
  return fetchAllRows((from, size) =>
    supabase
      .from(table)
      .select("*")
      .eq("user_id", userId)
      .order("created_at")
      .range(from, from + size - 1),
  );
}

/**
 * A complete JSON snapshot of the signed-in user's own data. RLS remains the
 * authority; the explicit user_id filter makes the intent auditable. Auth
 * sessions, credentials, internal request keys and other users' rows are never
 * included, and this is not a database recovery backup.
 */
export async function buildJsonExport(
  userId: string,
  profile: ProfileLike,
  prefs: PrefsLike,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const [
    accounts,
    categories,
    transactions,
    transactionEntries,
    budgets,
    loans,
    loanRepayments,
    recurrenceRules,
    recurrenceOccurrences,
    investments,
    investmentOperations,
    investmentValuations,
    savingsGoals,
    goalAllocations,
  ] = await Promise.all([
    fetchUserTable(userId, "accounts"),
    fetchUserTable(userId, "categories"),
    fetchAllRows<Record<string, unknown>>((from, size) =>
      supabase
        .from("transactions")
        .select(TRANSACTION_COLUMNS)
        .eq("user_id", userId)
        .order("created_at")
        .range(from, from + size - 1),
    ),
    fetchUserTable(userId, "transaction_entries"),
    fetchUserTable(userId, "budgets"),
    fetchUserTable(userId, "loans"),
    fetchUserTable(userId, "loan_repayments"),
    fetchUserTable(userId, "recurrence_rules"),
    fetchUserTable(userId, "recurrence_occurrences"),
    fetchUserTable(userId, "investments"),
    fetchUserTable(userId, "investment_operations"),
    fetchUserTable(userId, "investment_valuations"),
    fetchUserTable(userId, "savings_goals"),
    fetchUserTable(userId, "goal_allocations"),
  ]);
  const profileRows = await fetchAllRows<Record<string, unknown>>((from, size) =>
    supabase
      .from("profiles")
      .select(
        "id, display_name, email, avatar_url, onboarding_completed_at, created_at, updated_at",
      )
      .eq("id", userId)
      .range(from, from + size - 1),
  );
  const preferenceRows = await fetchAllRows<Record<string, unknown>>((from, size) =>
    supabase
      .from("user_preferences")
      .select(
        "user_id, currency, timezone, date_format, theme, default_account_id, created_at, updated_at",
      )
      .eq("user_id", userId)
      .range(from, from + size - 1),
  );
  const tables: Record<string, Record<string, unknown>[]> = {
    profiles: profileRows,
    user_preferences: preferenceRows,
    accounts,
    categories,
    transactions,
    transaction_entries: transactionEntries,
    budgets,
    loans,
    loan_repayments: loanRepayments,
    recurrence_rules: recurrenceRules,
    recurrence_occurrences: recurrenceOccurrences,
    investments,
    investment_operations: investmentOperations,
    investment_valuations: investmentValuations,
    savings_goals: savingsGoals,
    goal_allocations: goalAllocations,
  };
  return composeJsonExport({ userId, profile, prefs, tables, now });
}

/** Reusable CSV parse for the import workflow (header rows preserved as arrays). */
export function parseCsvText(text: string): {
  rows: string[][];
  errors: string[];
} {
  const result = Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), {
    skipEmptyLines: true,
  });
  return {
    rows: (result.data ?? []).map((r) => (Array.isArray(r) ? r : [])),
    errors: (result.errors ?? []).map((e) => e.message),
  };
}
