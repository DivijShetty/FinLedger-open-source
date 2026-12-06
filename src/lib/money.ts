// All money is integer paise (2 decimal places). Never use floats for stored amounts.

import { EntryValidationError } from "@/lib/ledger";

export const DEFAULT_CURRENCY = "INR";

/**
 * ISO 4217 currencies with two decimal minor units — the only ones every amount
 * can display exactly on the integer-paise model. Currencies with 0 or 3
 * decimals are intentionally excluded.
 */
export const CURRENCIES = [
  "AED",
  "ARS",
  "AUD",
  "BDT",
  "BGN",
  "BRL",
  "CAD",
  "CHF",
  "CNY",
  "COP",
  "CZK",
  "DKK",
  "EGP",
  "EUR",
  "GBP",
  "GHS",
  "HKD",
  "HUF",
  "IDR",
  "ILS",
  "INR",
  "KES",
  "KZT",
  "LKR",
  "MAD",
  "MXN",
  "MYR",
  "NGN",
  "NOK",
  "NPR",
  "NZD",
  "PEN",
  "PHP",
  "PKR",
  "PLN",
  "QAR",
  "RON",
  "RUB",
  "SAR",
  "SEK",
  "SGD",
  "THB",
  "TRY",
  "TWD",
  "TZS",
  "UAH",
  "USD",
  "ZAR",
] as const;

const currencySet = new Set<string>(CURRENCIES);

/** Whether `value` is a supported ISO 4217 currency code. */
export function isCurrency(value: unknown): value is string {
  return typeof value === "string" && currencySet.has(value);
}

let currentCurrency: string = DEFAULT_CURRENCY;

/** Apply the user's saved currency preference to every subsequent format call. */
export function setDisplayCurrency(currency: string): void {
  if (isCurrency(currency)) currentCurrency = currency;
}

/** The currency currently used for formatting. */
export function activeCurrency(): string {
  return currentCurrency;
}

/** English display name for a currency code, e.g. "USD" → "US Dollar". */
export function currencyName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "currency" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const formatters = new Map<string, Intl.NumberFormat>();

function currencyFormatter(currency: string): Intl.NumberFormat {
  const code = isCurrency(currency) ? currency : DEFAULT_CURRENCY;
  let formatter = formatters.get(code);
  if (!formatter) {
    formatter = new Intl.NumberFormat(code === "INR" ? "en-IN" : "en-US", {
      style: "currency",
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    formatters.set(code, formatter);
  }
  return formatter;
}

/**
 * Format integer paise in the active (or given) currency, e.g.
 * 1950050 → "₹19,500.50" for INR or "$19,500.50" for USD. Only the label
 * changes; the stored amount is untouched.
 */
export function formatPaise(paise: number | bigint, currency: string = currentCurrency): string {
  const p = typeof paise === "bigint" ? paise : BigInt(Math.trunc(paise));
  const neg = p < 0n;
  const abs = neg ? -p : p;
  // Display conversion only. Input is at most 13 whole units, so paise / 100
  // stays far inside the range where Intl rounds to the exact two decimals.
  const text = currencyFormatter(currency).format(Number(abs) / 100);
  return neg ? "−" + text : text;
}

/**
 * Parse a user-typed amount ("19,500.5", "₹ 20000") into integer paise.
 * Returns null for anything that is not a valid amount with at most 2 decimals.
 */
export function parseRupeesToPaise(input: string): number | null {
  const cleaned = input.replace(/[₹,\s]/g, "");
  const m = /^(\d{1,13})(?:\.(\d{0,2}))?$/.exec(cleaned);
  if (!m) return null;
  const whole = m[1] ?? "0";
  const frac = (m[2] ?? "").padEnd(2, "0");
  return Number(whole) * 100 + Number(frac);
}

/** Optional amount field: blank means "no amount", anything else must parse. */
export function optionalPaise(input: string, label: string): number | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const paise = parseRupeesToPaise(trimmed);
  if (paise === null || paise < 0) {
    throw new EntryValidationError(`Enter ${label} as a number with up to 2 decimals`);
  }
  return paise;
}

/** Integer paise as an editable rupee string ("150050" → "1500.50", whole rupees stay bare); "" for null. */
export function paiseToInput(paise: number | null): string {
  if (paise === null) return "";
  const abs = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(abs / 100);
  const fraction = abs % 100;
  const text = fraction === 0 ? String(rupees) : `${rupees}.${String(fraction).padStart(2, "0")}`;
  return paise < 0 ? `-${text}` : text;
}

export type BalanceRow = {
  balance_paise: number;
  is_liquid: boolean;
  is_liability: boolean;
  archived_at: string | null;
};

/** Available balance = sum of liquid asset accounts (bank, cash, wallet). Credit limits never count. */
export function availableBalance(rows: BalanceRow[]): number {
  return rows.filter((r) => r.is_liquid).reduce((s, r) => s + r.balance_paise, 0);
}

/** Net worth from the ledger = all account balances; liabilities are stored negative. */
export function ledgerNetWorth(rows: BalanceRow[]): number {
  return rows.reduce((s, r) => s + r.balance_paise, 0);
}

/** Total owed on liability accounts, as a positive number. */
export function totalLiabilities(rows: BalanceRow[]): number {
  return -rows.filter((r) => r.is_liability).reduce((s, r) => s + Math.min(r.balance_paise, 0), 0);
}

/** Savings rate as a fraction, or null when income is not positive. */
export function savingsRate(incomePaise: number, expensePaise: number): number | null {
  if (incomePaise <= 0) return null;
  return (incomePaise - expensePaise) / incomePaise;
}
