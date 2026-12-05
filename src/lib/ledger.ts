// Pure ledger helpers shared by forms, queries and tests. Amounts are integer paise.

export type EntryType = "expense" | "income" | "transfer" | "refund";
export type Entry = { account_id: string; amount_paise: number };

/** Build signed ledger entries for a user-entered positive amount. */
export function buildEntries(
  type: EntryType,
  amountPaise: number,
  accountId: string,
  toAccountId?: string,
): Entry[] {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0)
    throw new EntryValidationError("Enter an amount greater than zero");
  if (!accountId) throw new EntryValidationError("Choose an account");
  switch (type) {
    case "expense":
      return [{ account_id: accountId, amount_paise: -amountPaise }];
    case "income":
    case "refund":
      return [{ account_id: accountId, amount_paise: amountPaise }];
    case "transfer":
      if (!toAccountId) throw new EntryValidationError("Choose the account receiving the money");
      if (toAccountId === accountId)
        throw new EntryValidationError("Choose two different accounts");
      return [
        { account_id: accountId, amount_paise: -amountPaise },
        { account_id: toAccountId, amount_paise: amountPaise },
      ];
  }
}

/** The user-facing positive amount of a transaction from its entries. */
export function displayAmount(type: string, entries: { amount_paise: number }[]): number {
  if (entries.length === 0) return 0;
  if (entries.length === 1) return Math.abs(entries[0]?.amount_paise ?? 0);
  return entries.filter((e) => e.amount_paise > 0).reduce((s, e) => s + e.amount_paise, 0);
}

export type SummaryTxn = { type: string; status: string; entries: { amount_paise: number }[] };

/**
 * Monthly totals. Income = posted income. Spending = posted expenses − posted refunds.
 * Opening balances, transfers, adjustments and voided transactions are excluded.
 */
export function monthlySummary(txns: SummaryTxn[]) {
  let income = 0;
  let expenses = 0;
  let refunds = 0;
  for (const t of txns) {
    if (t.status !== "posted") continue;
    const sum = t.entries.reduce((s, e) => s + e.amount_paise, 0);
    if (t.type === "income") income += sum;
    else if (t.type === "expense") expenses += -sum;
    else if (t.type === "refund") refunds += sum;
  }
  const spending = expenses - refunds;
  const savings = income - spending;
  return {
    income,
    spending,
    savings,
    savingsRatePct: income > 0 ? (savings * 100) / income : null,
  };
}

/** Remaining refundable amount for an expense. */
export function refundRemaining(expensePaise: number, refundedPaise: number): number {
  return Math.max(expensePaise - refundedPaise, 0);
}

export type CategoryTxn = {
  type: string;
  status: string;
  category_id: string | null;
  entries: { amount_paise: number }[];
};

/**
 * Net spending per category for posted expenses and refunds. Refunds reduce the
 * spending of the category they were recorded against.
 */
export function spendingByCategory(txns: CategoryTxn[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const t of txns) {
    if (t.status !== "posted") continue;
    if (t.type !== "expense" && t.type !== "refund") continue;
    const sum = t.entries.reduce((s, e) => s + e.amount_paise, 0);
    const key = t.category_id ?? "";
    totals.set(key, (totals.get(key) ?? 0) - sum);
  }
  return totals;
}

/** A server-side rejection means the request was processed; a network failure might not have been. */
export function isDefinitiveError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return typeof code === "string" && code.length > 0;
}

export function errorMessage(err: unknown): string {
  const msg = (err as { message?: string } | null)?.message ?? "";
  if (!isDefinitiveError(err))
    return "Couldn't reach the server. Your entry is kept; try again — it won't be saved twice.";
  if (/violates foreign key constraint/.test(msg))
    return "This is still used by transactions, so it can't be deleted. Archive it instead.";
  return msg || "Something went wrong";
}

/** A rejected client-side entry, before any request is sent. */
export class EntryValidationError extends Error {}
