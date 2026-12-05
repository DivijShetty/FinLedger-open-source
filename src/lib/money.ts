// All money is integer paise (1 rupee = 100 paise). Never use floats for stored amounts.

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Format integer paise as INR with Indian digit grouping, e.g. 1950050 → "₹19,500.50". */
export function formatPaise(paise: number | bigint): string {
  const p = typeof paise === "bigint" ? paise : BigInt(Math.trunc(paise));
  const neg = p < 0n;
  const abs = neg ? -p : p;
  const rupees = abs / 100n;
  const rem = abs % 100n;
  // Format the rupee part as an integer string to stay exact beyond 2^53.
  const grouped = inr
    .format(0)
    .replace(/[\d.,]+/, groupIndian(rupees.toString()) + "." + rem.toString().padStart(2, "0"));
  return neg ? "−" + grouped : grouped;
}

function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3;
}

/**
 * Parse a user-typed rupee amount ("19,500.5", "₹ 20000") into integer paise.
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
