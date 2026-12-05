// CSV import planning: mapping, validation, duplicate detection and stable
// idempotency keys. Imported rows still go through the normal post_transaction
// RPC, so every ledger invariant applies exactly as in the composer.

import { supabase } from "@/lib/supabase";
import { zonedToISO } from "@/lib/dates";
import { parseRupeesToPaise } from "@/lib/money";

export type DateFormat = "yyyy-mm-dd" | "dd/mm/yyyy";

export const IMPORT_HEADERS = [
  "Date",
  "Time",
  "Type",
  "Amount",
  "Account",
  "Category",
  "Merchant / payee",
  "Description",
  "Payment method",
] as const;

export type ImportFieldKey =
  | "date"
  | "time"
  | "type"
  | "amount"
  | "account"
  | "category"
  | "merchant"
  | "description"
  | "payment_method";

export const IMPORT_FIELDS: { key: ImportFieldKey; label: string; required: boolean }[] = [
  { key: "date", label: "Date", required: true },
  { key: "time", label: "Time", required: false },
  { key: "type", label: "Type", required: false },
  { key: "amount", label: "Amount", required: true },
  { key: "account", label: "Account", required: false },
  { key: "category", label: "Category", required: false },
  { key: "merchant", label: "Merchant / payee", required: false },
  { key: "description", label: "Description", required: false },
  { key: "payment_method", label: "Payment method", required: false },
];

export type ColumnMapping = Record<ImportFieldKey, number>;

export const EMPTY_MAPPING: ColumnMapping = {
  date: -1,
  time: -1,
  type: -1,
  amount: -1,
  account: -1,
  category: -1,
  merchant: -1,
  description: -1,
  payment_method: -1,
};

const ALIASES: Record<ImportFieldKey, string[]> = {
  date: ["date", "transactiondate", "txndate", "valuedate", "postingdate"],
  time: ["time", "transactiontime", "txntime"],
  type: ["type", "transactiontype", "kind", "direction"],
  amount: ["amount", "amountinr", "amountrupees", "value", "transactionamount"],
  account: ["account", "accountname", "wallet", "bankaccount"],
  category: ["category", "categoryname", "label"],
  merchant: ["merchant", "merchantpayee", "payee", "merchantname", "payeename"],
  description: ["description", "notes", "note", "details", "narrative"],
  payment_method: ["paymentmethod", "method", "paymentmode", "mode"],
};

const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Best-effort header match; the user can correct every column afterwards. */
export function guessMapping(headers: string[]): ColumnMapping {
  const mapping = { ...EMPTY_MAPPING };
  const normalized = headers.map(norm);
  for (const field of IMPORT_FIELDS) {
    const aliases = ALIASES[field.key];
    const index = normalized.findIndex((h) => h && aliases.includes(h));
    mapping[field.key] = index;
  }
  return mapping;
}

export function parseImportDate(value: string, format: DateFormat): string | null {
  const text = value.trim();
  let y: number;
  let m: number;
  let d: number;
  if (format === "yyyy-mm-dd") {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
    if (!match) return null;
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  } else {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (!match) return null;
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const at = new Date(Date.UTC(y, m - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function parseImportTime(value: string): string | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(value.trim());
  return match ? `${match[1]}:${match[2]}` : null;
}

export type ImportAccount = { id: string; name: string; archived_at: string | null };
export type ImportCategory = {
  id: string;
  name: string;
  kind: string;
  archived_at: string | null;
};

export type ImportOptions = {
  dateFormat: DateFormat;
  defaultType: "income" | "expense";
  defaultAccountId: string;
  defaultExpenseCategoryId: string;
  defaultIncomeCategoryId: string;
  timeZone: string;
};

export type ImportRowStatus = "valid" | "invalid" | "duplicate" | "posted" | "failed" | "uncertain";

export type ImportRow = {
  rowNumber: number;
  raw: string[];
  date: string | null;
  time: string | null;
  precision: "exact" | "date";
  type: "income" | "expense" | null;
  amountPaise: number | null;
  accountId: string | null;
  accountName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  merchant: string | null;
  description: string | null;
  paymentMethod: string | null;
  occurredAt: string | null;
  status: ImportRowStatus;
  error: string | null;
  duplicateOf: "file" | "existing" | null;
  requestId: string | null;
};

function cell(row: string[], mapping: ColumnMapping, key: ImportFieldKey): string {
  const index = mapping[key];
  return index >= 0 ? (row[index] ?? "").trim() : "";
}

function limit(value: string, max: number): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function findAccount(accounts: ImportAccount[], value: string): ImportAccount | undefined {
  const key = norm(value);
  return accounts.find((a) => !a.archived_at && norm(a.name) === key);
}

function findCategory(
  categories: ImportCategory[],
  value: string,
  kind: "income" | "expense",
): ImportCategory | undefined {
  const key = norm(value);
  return categories.find((c) => !c.archived_at && c.kind === kind && norm(c.name) === key);
}

/**
 * Turn raw CSV data rows into typed rows with per-row errors. Rows where every
 * mapped cell is empty are ignored. Dates are interpreted in the given timezone;
 * a missing time is stored as a date-only entry at noon, like the composer.
 */
export function parseImportRows(args: {
  rows: string[][];
  mapping: ColumnMapping;
  options: ImportOptions;
  accounts: ImportAccount[];
  categories: ImportCategory[];
}): ImportRow[] {
  const { rows, mapping, options, accounts, categories } = args;
  const defaultAccount = accounts.find((a) => a.id === options.defaultAccountId);
  const output: ImportRow[] = [];

  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i] ?? [];
    const hasContent = Object.values(mapping).some(
      (index) => index >= 0 && (raw[index] ?? "").trim() !== "",
    );
    if (!hasContent) continue;

    const errors: string[] = [];
    const date = parseImportDate(cell(raw, mapping, "date"), options.dateFormat);
    if (!date)
      errors.push(
        options.dateFormat === "yyyy-mm-dd" ? "Date must be YYYY-MM-DD" : "Date must be DD/MM/YYYY",
      );

    const rawTime = cell(raw, mapping, "time");
    let time: string | null = null;
    if (rawTime) {
      time = parseImportTime(rawTime);
      if (!time) errors.push("Time must be HH:mm");
    }

    const rawType = cell(raw, mapping, "type").toLowerCase();
    let type: "income" | "expense" | null = null;
    if (!rawType) type = options.defaultType;
    else if (rawType === "income" || rawType === "expense") type = rawType;
    else errors.push('Type must be "income" or "expense"');

    const rawAmount = cell(raw, mapping, "amount");
    const amountPaise = parseRupeesToPaise(rawAmount);
    if (amountPaise === null || amountPaise <= 0)
      errors.push("Amount must be a positive rupee value with up to 2 decimals");

    const rawAccount = cell(raw, mapping, "account");
    let account: ImportAccount | undefined;
    if (rawAccount) {
      account = findAccount(accounts, rawAccount);
      if (!account) errors.push(`Account "${rawAccount}" was not found or is archived`);
    } else if (defaultAccount) {
      account = defaultAccount;
    } else {
      errors.push("Choose a default account or map an Account column");
    }

    const rawCategory = cell(raw, mapping, "category");
    let category: ImportCategory | undefined;
    if (type) {
      if (rawCategory) {
        category = findCategory(categories, rawCategory, type);
        if (!category) errors.push(`Category "${rawCategory}" was not found for ${type} entries`);
      } else {
        const fallback =
          type === "income" ? options.defaultIncomeCategoryId : options.defaultExpenseCategoryId;
        category = categories.find((c) => c.id === fallback && c.kind === type);
        if (!category)
          errors.push(
            type === "income"
              ? "Choose a default income category or map a Category column"
              : "Choose a default expense category or map a Category column",
          );
      }
    }

    const precision = time ? "exact" : "date";
    const occurredAt =
      date && (!rawTime || time) ? zonedToISO(date, time ?? "12:00", options.timeZone) : null;

    output.push({
      rowNumber: i + 2,
      raw,
      date,
      time,
      precision,
      type,
      amountPaise,
      accountId: account?.id ?? null,
      accountName: account?.name ?? (rawAccount || null),
      categoryId: category?.id ?? null,
      categoryName: category?.name ?? (rawCategory || null),
      merchant: limit(cell(raw, mapping, "merchant"), 120),
      description: limit(cell(raw, mapping, "description"), 500),
      paymentMethod: limit(cell(raw, mapping, "payment_method"), 40),
      occurredAt,
      status: errors.length > 0 ? "invalid" : "valid",
      error: errors.length > 0 ? errors.join("; ") : null,
      duplicateOf: null,
      requestId: null,
    });
  }
  return output;
}

export type ExistingImportTxn = {
  id: string;
  occurred_at: string;
  type: string;
  amount_paise: number;
  account_id: string;
  merchant: string | null;
  description: string | null;
};

/** Posted income and expense rows in a UTC window, shaped for duplicate checks. */
export async function fetchExistingImportRows(
  startISO: string,
  endISO: string,
): Promise<ExistingImportTxn[]> {
  const out: ExistingImportTxn[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("transactions")
      .select(
        "id, type, status, occurred_at, merchant, description, transaction_entries!transaction_entries_transaction_id_user_id_fkey(account_id, amount_paise)",
      )
      .eq("status", "posted")
      .in("type", ["income", "expense"])
      .gte("occurred_at", startISO)
      .lt("occurred_at", endISO)
      .order("occurred_at")
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    type R = {
      id: string;
      type: string;
      occurred_at: string;
      merchant: string | null;
      description: string | null;
      transaction_entries: { account_id: string; amount_paise: number }[];
    };
    for (const row of (data ?? []) as unknown as R[]) {
      const entry = row.transaction_entries[0];
      if (!entry) continue;
      out.push({
        id: row.id,
        occurred_at: row.occurred_at,
        type: row.type,
        amount_paise: Math.abs(Number(entry.amount_paise)),
        account_id: entry.account_id,
        merchant: row.merchant,
        description: row.description,
      });
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** Canonical instant so "+00:00" from PostgREST and "Z" from the client compare equal. */
function instantKey(value: string | null): string {
  if (!value) return "";
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? value : at.toISOString();
}

function duplicateKey(parts: {
  occurredAt: string | null;
  type: string | null;
  amountPaise: number | null;
  accountId: string | null;
  merchant: string | null;
  description: string | null;
}): string {
  return [
    instantKey(parts.occurredAt),
    parts.type ?? "",
    parts.amountPaise ?? "",
    parts.accountId ?? "",
    norm(parts.merchant ?? ""),
    norm(parts.description ?? ""),
  ].join("|");
}

/**
 * Flag rows that repeat earlier rows in the same file or already-posted
 * transactions. With skip enabled, duplicates become non-importable; with skip
 * disabled they stay valid but remain visibly flagged.
 */
export function markImportDuplicates(
  rows: ImportRow[],
  existing: ExistingImportTxn[],
  skip: boolean,
): ImportRow[] {
  const seen = new Set<string>();
  const existingKeys = new Set(
    existing.map((t) =>
      duplicateKey({
        occurredAt: t.occurred_at,
        type: t.type,
        amountPaise: t.amount_paise,
        accountId: t.account_id,
        merchant: t.merchant,
        description: t.description,
      }),
    ),
  );
  return rows.map((row) => {
    if (row.status !== "valid") return row;
    const key = duplicateKey(row);
    const inFile = seen.has(key);
    if (!inFile) seen.add(key);
    const inExisting = existingKeys.has(key);
    const duplicateOf = inFile ? "file" : inExisting ? "existing" : null;
    if (!duplicateOf) return row;
    return {
      ...row,
      duplicateOf,
      status: skip ? "duplicate" : row.status,
    };
  });
}

export type ImportCounts = {
  valid: number;
  invalid: number;
  duplicate: number;
  total: number;
};

export function importCounts(rows: ImportRow[]): ImportCounts {
  return {
    valid: rows.filter((r) => r.status === "valid").length,
    invalid: rows.filter((r) => r.status === "invalid").length,
    duplicate: rows.filter((r) => r.status === "duplicate").length,
    total: rows.length,
  };
}

/**
 * A stable UUID derived from the user and the row's meaningful fields. Retrying
 * a partially committed import with the same file can never post a row twice.
 */
export async function assignImportRequestIds(
  userId: string,
  rows: ImportRow[],
): Promise<ImportRow[]> {
  if (!globalThis.crypto?.subtle)
    throw new Error("Safe import keys need a secure browser context (HTTPS or localhost).");
  const encoder = new TextEncoder();
  const out: ImportRow[] = [];
  for (const row of rows) {
    if (!row.occurredAt || !row.type || !row.amountPaise || !row.accountId || !row.categoryId) {
      out.push(row);
      continue;
    }
    const key = [
      "finledger-import-v1",
      userId,
      row.occurredAt,
      row.precision,
      row.type,
      row.amountPaise,
      row.accountId,
      row.categoryId,
      norm(row.merchant ?? ""),
      norm(row.description ?? ""),
      norm(row.paymentMethod ?? ""),
    ].join("|");
    const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(key));
    const bytes = new Uint8Array(digest).slice(0, 16);
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    out.push({ ...row, requestId: uuid });
  }
  return out;
}
