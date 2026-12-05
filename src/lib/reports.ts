// Pure report arithmetic. Recorded activity comes from posted ledger rows;
// expected (future-dated or scheduled) rows never enter these totals. All
// amounts are integer paise. Loan interest/fees are spending, principal is a
// transfer, and investment contributions/redemptions are capital movements.

import {
  APP_TIMEZONE,
  formatDate,
  formatMonth,
  periodRange,
  shiftMonth,
  zonedParts,
  zonedToISO,
  type ActivityPeriod,
} from "@/lib/dates";
import { budgetProgress, type BudgetProgress } from "@/lib/loans";

export type ReportPreset = ActivityPeriod | "custom";

export const REPORT_PRESETS: { value: ReportPreset; label: string }[] = [
  { value: "this-month", label: "This month" },
  { value: "last-month", label: "Last month" },
  { value: "last-3-months", label: "Last 3 months" },
  { value: "this-year", label: "This year" },
  { value: "custom", label: "Custom" },
];

export const UNCATEGORISED = "__none__";

const pad2 = (n: number) => String(n).padStart(2, "0");
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isISODate(value: string | undefined): value is string {
  if (!value || !ISO_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const at = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1));
  return at.getUTCFullYear() === y && at.getUTCMonth() === (m ?? 1) - 1 && at.getUTCDate() === d;
}

function addDaysISO(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}

export type ReportRange = {
  preset: ReportPreset;
  /** Inclusive first local date, YYYY-MM-DD. */
  fromDate: string;
  /** Inclusive last local date, YYYY-MM-DD. */
  toDate: string;
  /** Inclusive UTC instant. */
  start: string;
  /** Exclusive UTC instant. */
  end: string;
  label: string;
  /** Calendar months touched by the range in the user's timezone, oldest first. */
  months: string[];
};

function monthKeys(fromMonth: string, toMonth: string): string[] {
  const [fy, fm] = fromMonth.split("-").map(Number);
  const [ty, tm] = toMonth.split("-").map(Number);
  const count = Math.max(0, (ty! - fy!) * 12 + (tm! - fm!)) + 1;
  const keys: string[] = [];
  for (let i = 0; i < Math.min(count, 240); i++) {
    const { y, m } = shiftMonth(fy!, fm!, i);
    keys.push(`${y}-${pad2(m)}`);
  }
  return keys;
}

/**
 * Resolve a report range. Presets are calendar periods in the user's timezone.
 * A custom range uses inclusive local dates; a reversed range is swapped.
 */
export function reportRange(
  preset: ReportPreset,
  fromDate = "",
  toDate = "",
  now: Date = new Date(),
  timeZone: string = APP_TIMEZONE,
): ReportRange {
  if (preset !== "custom") {
    const p = periodRange(preset, now, timeZone);
    const from = zonedParts(p.start, timeZone).date;
    const to = zonedParts(new Date(new Date(p.end).getTime() - 1), timeZone).date;
    return {
      preset,
      fromDate: from,
      toDate: to,
      start: p.start,
      end: p.end,
      label: p.label,
      months: monthKeys(from.slice(0, 7), to.slice(0, 7)),
    };
  }

  let from = isISODate(fromDate) ? fromDate : "";
  let to = isISODate(toDate) ? toDate : "";
  if (!from && !to) {
    const p = periodRange("this-month", now, timeZone);
    from = zonedParts(p.start, timeZone).date;
    to = zonedParts(new Date(new Date(p.end).getTime() - 1), timeZone).date;
  } else if (!from) {
    from = to;
  } else if (!to) {
    to = from;
  }
  if (from > to) [from, to] = [to, from];
  return {
    preset,
    fromDate: from,
    toDate: to,
    start: zonedToISO(from, "00:00", timeZone),
    end: zonedToISO(addDaysISO(to, 1), "00:00", timeZone),
    label: `${formatDate(from, timeZone)} – ${formatDate(to, timeZone)}`,
    months: monthKeys(from.slice(0, 7), to.slice(0, 7)),
  };
}

export type ReportEntry = { account_id: string; amount_paise: number };

export type ReportTxn = {
  id: string;
  type: string;
  status: string;
  occurred_at: string;
  category_id: string | null;
  categories: { name: string } | null;
  merchant: string | null;
  description: string | null;
  transaction_entries: ReportEntry[];
};

export type ReportFilter = { accountId: string; categoryId: string };

export const EMPTY_FILTER: ReportFilter = { accountId: "", categoryId: "" };

export function matchesFilter(t: ReportTxn, filter: ReportFilter): boolean {
  if (filter.categoryId === UNCATEGORISED && t.category_id !== null) return false;
  if (
    filter.categoryId &&
    filter.categoryId !== UNCATEGORISED &&
    t.category_id !== filter.categoryId
  )
    return false;
  if (filter.accountId && !t.transaction_entries.some((e) => e.account_id === filter.accountId))
    return false;
  return true;
}

function scopedSum(entries: ReportEntry[], accountId: string): number {
  const list = accountId ? entries.filter((e) => e.account_id === accountId) : entries;
  return list.reduce((s, e) => s + Number(e.amount_paise), 0);
}

/** The signed contribution of one transaction to income, expense or refund totals. */
function activityAmount(t: ReportTxn, filter: ReportFilter): number {
  const sum = scopedSum(t.transaction_entries, filter.accountId);
  if (t.type === "income") return sum;
  if (t.type === "expense") return -sum;
  if (t.type === "refund") return sum;
  return 0;
}

export type ReportTotals = {
  income: number;
  expenses: number;
  refunds: number;
  spending: number;
  net: number;
  savingsRatePct: number | null;
  counts: { income: number; expense: number; refund: number };
};

/** Income, expenses net of refunds, cash flow and savings rate for recorded rows. */
export function reportTotals(rows: ReportTxn[], filter: ReportFilter = EMPTY_FILTER): ReportTotals {
  let income = 0;
  let expenses = 0;
  let refunds = 0;
  const counts = { income: 0, expense: 0, refund: 0 };
  for (const t of rows) {
    if (t.status !== "posted" || !matchesFilter(t, filter)) continue;
    const amount = activityAmount(t, filter);
    if (t.type === "income") {
      income += amount;
      counts.income += 1;
    } else if (t.type === "expense") {
      expenses += amount;
      counts.expense += 1;
    } else if (t.type === "refund") {
      refunds += amount;
      counts.refund += 1;
    }
  }
  const spending = expenses - refunds;
  const net = income - spending;
  return {
    income,
    expenses,
    refunds,
    spending,
    net,
    savingsRatePct: income > 0 ? (net * 100) / income : null,
    counts,
  };
}

export type CategoryReport = {
  categoryId: string | null;
  name: string;
  amount: number;
  sharePct: number;
};

/** Net recorded spending per category; refunds reduce their own category. */
export function categoryReport(
  rows: ReportTxn[],
  filter: ReportFilter = EMPTY_FILTER,
  names: Map<string, string> = new Map(),
): CategoryReport[] {
  const totals = new Map<string, number>();
  for (const t of rows) {
    if (t.status !== "posted" || !matchesFilter(t, filter)) continue;
    if (t.type !== "expense" && t.type !== "refund") continue;
    const key = t.category_id ?? "";
    // activityAmount is a positive magnitude for both, so a refund subtracts.
    const signed = t.type === "expense" ? activityAmount(t, filter) : -activityAmount(t, filter);
    totals.set(key, (totals.get(key) ?? 0) + signed);
  }
  const total = [...totals.values()].reduce((s, v) => s + v, 0);
  return [...totals.entries()]
    .filter(([, amount]) => amount !== 0)
    .map(([id, amount]) => ({
      categoryId: id || null,
      name: id ? (names.get(id) ?? categoryNameFromRows(rows, id) ?? "Category") : "Uncategorised",
      amount,
      sharePct: total !== 0 ? (amount * 100) / total : 0,
    }))
    .sort((a, b) => b.amount - a.amount);
}

function categoryNameFromRows(rows: ReportTxn[], id: string): string | null {
  return rows.find((t) => t.category_id === id && t.categories?.name)?.categories?.name ?? null;
}

export type CashFlowPoint = { key: string; label: string; income: number; spending: number };

/** Income and spending for each calendar month touched by the range. */
export function monthlyCashFlow(
  rows: ReportTxn[],
  months: string[],
  timeZone: string,
  filter: ReportFilter = EMPTY_FILTER,
): CashFlowPoint[] {
  const buckets = new Map<string, ReportTxn[]>();
  for (const key of months) buckets.set(key, []);
  for (const t of rows) {
    const key = zonedParts(t.occurred_at, timeZone).date.slice(0, 7);
    buckets.get(key)?.push(t);
  }
  return months.map((key) => {
    const totals = reportTotals(buckets.get(key) ?? [], filter);
    return {
      key,
      label: formatMonth(key, timeZone),
      income: totals.income,
      spending: totals.spending,
    };
  });
}

export type BudgetLike = {
  id: string;
  scope: "overall" | "category";
  category_id: string | null;
  period_month: string;
  amount_paise: number;
  name: string;
};

export type BudgetMonthReport = {
  monthISO: string;
  label: string;
  overall: { limit: number; spent: number; progress: BudgetProgress } | null;
  categories: {
    budget: BudgetLike;
    name: string;
    spent: number;
    progress: BudgetProgress;
  }[];
};

/**
 * Budget performance per month from the same recorded rows the report uses.
 * A category budget is compared with that category's net spending for the month.
 */
export function budgetReport(
  months: string[],
  budgets: BudgetLike[],
  rows: ReportTxn[],
  timeZone: string,
  filter: ReportFilter = EMPTY_FILTER,
  names: Map<string, string> = new Map(),
): BudgetMonthReport[] {
  return months.map((monthISO) => {
    const monthRows = rows.filter(
      (t) => zonedParts(t.occurred_at, timeZone).date.slice(0, 7) === monthISO,
    );
    const totals = reportTotals(monthRows, filter);
    const perCategory = new Map(
      categoryReport(monthRows, filter, names).map((c) => [c.categoryId ?? "", c.amount]),
    );
    const monthly = budgets.filter((b) => b.period_month.slice(0, 7) === monthISO);
    const overall = monthly.find((b) => b.scope === "overall");
    return {
      monthISO,
      label: formatMonth(monthISO, timeZone),
      overall: overall
        ? {
            limit: overall.amount_paise,
            spent: totals.spending,
            progress: budgetProgress(totals.spending, overall.amount_paise),
          }
        : null,
      categories: monthly
        .filter((b) => b.scope === "category")
        .map((b) => {
          const spent = perCategory.get(b.category_id ?? "") ?? 0;
          return {
            budget: b,
            name: b.category_id ? (names.get(b.category_id) ?? "Category") : b.name || "Category",
            spent,
            progress: budgetProgress(spent, b.amount_paise),
          };
        }),
    };
  });
}

export type RepaymentLike = {
  loan_id: string;
  amount_paise: number;
  principal_paise: number;
  interest_paise: number;
  fee_paise: number;
  unallocated_paise: number;
  status: "unallocated" | "allocated";
  paid_at: string;
};

export type RepaymentBreakdown = {
  count: number;
  amount: number;
  principal: number;
  interest: number;
  fee: number;
  pendingCount: number;
  pending: number;
};

/** Repayment classification for repayments paid inside the range. */
export function repaymentBreakdown(
  repayments: RepaymentLike[],
  start: string,
  end: string,
): RepaymentBreakdown {
  const out: RepaymentBreakdown = {
    count: 0,
    amount: 0,
    principal: 0,
    interest: 0,
    fee: 0,
    pendingCount: 0,
    pending: 0,
  };
  for (const r of repayments) {
    if (r.paid_at < start || r.paid_at >= end) continue;
    out.count += 1;
    out.amount += r.amount_paise;
    out.principal += r.principal_paise;
    out.interest += r.interest_paise;
    out.fee += r.fee_paise;
    if (r.status === "unallocated") {
      out.pendingCount += 1;
      out.pending += r.unallocated_paise;
    }
  }
  return out;
}

export type InvestmentFlowLike = {
  kind: "contribution" | "withdrawal";
  amount_paise: number;
  occurred_at: string;
  status: "posted" | "void";
};

export type InvestmentFlows = {
  contributions: number;
  redemptions: number;
  contributionCount: number;
  redemptionCount: number;
  voidCount: number;
};

/** Posted contribution and redemption capital moved inside the range. */
export function investmentFlows(
  operations: InvestmentFlowLike[],
  start: string,
  end: string,
): InvestmentFlows {
  const out: InvestmentFlows = {
    contributions: 0,
    redemptions: 0,
    contributionCount: 0,
    redemptionCount: 0,
    voidCount: 0,
  };
  for (const op of operations) {
    if (op.occurred_at < start || op.occurred_at >= end) continue;
    if (op.status !== "posted") {
      out.voidCount += 1;
      continue;
    }
    if (op.kind === "contribution") {
      out.contributions += op.amount_paise;
      out.contributionCount += 1;
    } else {
      out.redemptions += op.amount_paise;
      out.redemptionCount += 1;
    }
  }
  return out;
}

/** Short chart label, e.g. "Sep 26". */
export function shortMonthLabel(monthISO: string, timeZone = APP_TIMEZONE): string {
  const [y, m] = monthISO.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", year: "2-digit" }).format(
    new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 15, 12)),
  );
}
