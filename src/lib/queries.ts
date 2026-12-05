import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import {
  APP_TIMEZONE,
  formatMonth,
  monthRange,
  periodRange,
  shiftMonth,
  shiftMonthISO,
  zonedParts,
  zonedToISO,
  type ActivityPeriod,
} from "@/lib/dates";
import { monthlySummary, spendingByCategory } from "@/lib/ledger";
import type { ReportTxn } from "@/lib/reports";
import type { Database } from "@/integrations/supabase/types";

export type RecurrenceRule = Database["public"]["Tables"]["recurrence_rules"]["Row"];
export type RecurringUpcoming = Database["public"]["Views"]["recurring_upcoming"]["Row"];

export type BudgetRow = {
  id: string;
  user_id: string;
  name: string;
  scope: "overall" | "category";
  category_id: string | null;
  period_month: string;
  amount_paise: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

export type LoanKind = "education" | "personal" | "vehicle" | "other";
export type LoanStatus = "active" | "moratorium" | "repayment" | "closed";
export type LoanFrequency = "weekly" | "monthly" | "quarterly" | "yearly";

export type LoanRow = {
  id: string;
  user_id: string;
  account_id: string;
  name: string;
  lender: string | null;
  kind: LoanKind;
  scheme: string | null;
  sanctioned_paise: number | null;
  disbursed_paise: number | null;
  annual_interest_rate: number | null;
  rate_type: "fixed" | "floating" | null;
  opening_date: string;
  repayment_start_date: string | null;
  emi_paise: number | null;
  emi_frequency: LoanFrequency | null;
  next_installment_date: string | null;
  maturity_date: string | null;
  prepayment_charges: string | null;
  lender_outstanding_paise: number | null;
  lender_verified_on: string | null;
  status: LoanStatus;
  closed_on: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export type LoanRepaymentRow = {
  id: string;
  user_id: string;
  loan_id: string;
  account_id: string;
  transaction_id: string | null;
  interest_txn_id: string | null;
  fee_txn_id: string | null;
  amount_paise: number;
  principal_paise: number;
  interest_paise: number;
  fee_paise: number;
  unallocated_paise: number;
  status: "unallocated" | "allocated";
  note: string | null;
  paid_at: string;
  source: string;
  time_precision: string;
  created_at: string;
  updated_at: string;
};

const numOrNull = (v: unknown): number | null =>
  v === null || v === undefined || v === "" ? null : Number(v);

/** Live monthly budgets for one "YYYY-MM" month. */
export const budgetsQuery = (userId: string, monthISO: string) =>
  queryOptions({
    queryKey: ["budgets", userId, monthISO],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("budgets")
        .select("*")
        .eq("period_month", `${monthISO}-01`)
        .is("archived_at", null)
        .order("created_at");
      if (error) throw error;
      return (data ?? []).map((r): BudgetRow => ({
        ...r,
        scope: r.scope as BudgetRow["scope"],
        amount_paise: Number(r.amount_paise),
      }));
    },
  });

/** Live budgets for every month from `firstMonthISO` to `lastMonthISO` inclusive. */
export const budgetsRangeQuery = (userId: string, firstMonthISO: string, lastMonthISO: string) =>
  queryOptions({
    queryKey: ["budgets-range", userId, firstMonthISO, lastMonthISO],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("budgets")
        .select("*")
        .gte("period_month", `${firstMonthISO}-01`)
        .lte("period_month", `${lastMonthISO}-01`)
        .is("archived_at", null)
        .order("period_month");
      if (error) throw error;
      return (data ?? []).map((r): BudgetRow => ({
        ...r,
        scope: r.scope as BudgetRow["scope"],
        amount_paise: Number(r.amount_paise),
      }));
    },
  });

export type BudgetSpending = {
  totalPaise: number;
  byCategoryPaise: Record<string, number>;
  label: string;
  range: { start: string; end: string };
};

/**
 * Recorded spending for one calendar month in the user's timezone. Transfers,
 * repayments, opening balances and expected items never count; refunds reduce
 * spending in their category.
 */
export const budgetSpendingQuery = (userId: string, monthISO: string, timeZone: string) =>
  queryOptions({
    queryKey: ["budget-spending", userId, monthISO, timeZone],
    queryFn: async (): Promise<BudgetSpending> => {
      const start = zonedToISO(`${monthISO}-01`, "00:00", timeZone);
      const end = zonedToISO(`${shiftMonthISO(monthISO, 1)}-01`, "00:00", timeZone);
      const rows = await fetchPostedActivity(start, end);
      const summary = monthlySummary(toSummaryRows(rows));
      const totals = spendingByCategory(
        rows.map((r) => ({
          type: r.type,
          status: r.status,
          category_id: r.category_id,
          entries: r.transaction_entries.map((e) => ({ amount_paise: Number(e.amount_paise) })),
        })),
      );
      const byCategoryPaise: Record<string, number> = {};
      for (const [id, amount] of totals) if (id) byCategoryPaise[id] = amount;
      return {
        totalPaise: summary.spending,
        byCategoryPaise,
        label: formatMonth(monthISO, timeZone),
        range: { start, end },
      };
    },
  });

/** Loans with terms; their liability is the linked account's derived balance. */
export const loansQuery = (userId: string) =>
  queryOptions({
    queryKey: ["loans", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("loans")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []).map((r): LoanRow => ({
        ...r,
        emi_frequency: r.emi_frequency as LoanFrequency | null,
        sanctioned_paise: numOrNull(r.sanctioned_paise),
        disbursed_paise: numOrNull(r.disbursed_paise),
        emi_paise: numOrNull(r.emi_paise),
        lender_outstanding_paise: numOrNull(r.lender_outstanding_paise),
        annual_interest_rate: numOrNull(r.annual_interest_rate),
      }));
    },
  });

/** Repayment metadata, newest paid first. Allocations live in the ledger. */
export const loanRepaymentsQuery = (userId: string) =>
  queryOptions({
    queryKey: ["loan-repayments", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("loan_repayments")
        .select("*")
        .order("paid_at", { ascending: false })
        .limit(500);
      if (error) throw error;
      return (data ?? []).map((r): LoanRepaymentRow => ({
        ...r,
        amount_paise: Number(r.amount_paise),
        principal_paise: Number(r.principal_paise),
        interest_paise: Number(r.interest_paise),
        fee_paise: Number(r.fee_paise),
        unallocated_paise: Number(r.unallocated_paise),
      }));
    },
  });

export const profileQuery = (userId: string) =>
  queryOptions({
    queryKey: ["profile", userId],
    queryFn: async () => {
      // Returns null when RLS hides the row (e.g. the email is not on the allowlist).
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", userId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

export const preferencesQuery = (userId: string) =>
  queryOptions({
    queryKey: ["preferences", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_preferences")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

/** All accounts (archived included: they still count in totals) with derived balances. */
export const balancesQuery = (userId: string) =>
  queryOptions({
    queryKey: ["balances", userId],
    queryFn: async () => {
      const [{ data, error }, { data: meta, error: e2 }] = await Promise.all([
        supabase.from("account_balances").select("*").eq("user_id", userId).order("name"),
        supabase.from("accounts").select("id, institution, last4, color, icon, opening_date"),
      ]);
      if (error) throw error;
      if (e2) throw e2;
      const byId = new Map((meta ?? []).map((m) => [m.id, m]));
      return (data ?? []).map((r) => {
        const m = byId.get(r.account_id ?? "");
        return {
          account_id: r.account_id ?? "",
          name: r.name ?? "",
          type: r.type ?? "other",
          is_liquid: r.is_liquid ?? false,
          is_liability: r.is_liability ?? false,
          archived_at: r.archived_at,
          balance_paise: Number(r.balance_paise ?? 0),
          institution: m?.institution ?? null,
          last4: m?.last4 ?? null,
          color: m?.color ?? null,
          icon: m?.icon ?? null,
          opening_date: m?.opening_date ?? null,
        };
      });
    },
  });

export const categoriesQuery = (userId: string) =>
  queryOptions({
    queryKey: ["categories", userId],
    queryFn: async () => {
      const { data, error } = await supabase.from("categories").select("*").order("name");
      if (error) throw error;
      return data ?? [];
    },
  });

/** Category ids most recently used, newest first. */
export const recentCategoriesQuery = (userId: string) =>
  queryOptions({
    queryKey: ["recent-categories", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transactions")
        .select("category_id")
        .eq("status", "posted")
        .not("category_id", "is", null)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return [...new Set((data ?? []).map((r) => r.category_id as string))];
    },
  });

export const TXN_SELECT =
  "id, type, status, occurred_at, time_precision, merchant, description, payment_method, tags, refund_of_id, source, created_at, category_id, categories!transactions_category_id_user_id_fkey(name), transaction_entries!transaction_entries_transaction_id_user_id_fkey(id, account_id, amount_paise)";

export type TxnFilters = {
  page: number;
  q?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  account?: string | undefined;
  category?: string | undefined;
  type?: string | undefined;
};

export const PAGE_SIZE = 25;

export const transactionsQuery = (userId: string, f: TxnFilters, timeZone = APP_TIMEZONE) =>
  queryOptions({
    queryKey: ["transactions", userId, f, timeZone],
    queryFn: async () => {
      const select = f.account
        ? `${TXN_SELECT}, acct:transaction_entries!transaction_entries_transaction_id_user_id_fkey!inner(account_id)`
        : TXN_SELECT;
      let q = supabase.from("transactions").select(select, { count: "exact" });
      if (f.account) q = q.eq("acct.account_id", f.account);
      if (f.category) q = q.eq("category_id", f.category);
      if (f.type) q = q.eq("type", f.type as Database["public"]["Enums"]["txn_type"]);
      if (f.from) q = q.gte("occurred_at", zonedToISO(f.from, "00:00", timeZone));
      if (f.to) q = q.lt("occurred_at", zonedToISO(nextDay(f.to), "00:00", timeZone));
      const term = f.q?.replace(/[,()*%\\]/g, " ").trim();
      if (term) q = q.or(`merchant.ilike.*${term}*,description.ilike.*${term}*`);
      const page = Math.max(1, f.page);
      const { data, error, count } = await q
        .order("occurred_at", { ascending: false })
        .order("id", { ascending: false })
        .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
      if (error) throw error;
      return { rows: (data ?? []) as unknown as TxnRow[], total: count ?? 0 };
    },
  });

export type TxnRow = {
  id: string;
  type: string;
  status: string;
  occurred_at: string;
  time_precision: string;
  merchant: string | null;
  description: string | null;
  payment_method: string | null;
  tags: string[];
  refund_of_id: string | null;
  source: string;
  created_at: string;
  category_id: string | null;
  categories: { name: string } | null;
  transaction_entries: { id: string; account_id: string; amount_paise: number }[];
};

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export const transactionQuery = (userId: string, id: string) =>
  queryOptions({
    queryKey: ["transaction", userId, id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transactions")
        .select(TXN_SELECT)
        .eq("id", id)
        .maybeSingle();
      if (error) throw error;
      return data as unknown as TxnRow | null;
    },
  });

/** Posted refunds linked to an expense. */
export const refundsOfQuery = (userId: string, expenseId: string) =>
  queryOptions({
    queryKey: ["refunds-of", userId, expenseId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transactions")
        .select(TXN_SELECT)
        .eq("refund_of_id", expenseId)
        .order("occurred_at");
      if (error) throw error;
      return (data ?? []) as unknown as TxnRow[];
    },
  });

/** Recent posted expenses with how much is still refundable. */
export const refundableExpensesQuery = (userId: string) =>
  queryOptions({
    queryKey: ["refundable", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transactions")
        .select(
          `${TXN_SELECT}, refunds:transactions!transactions_refund_of_id_user_id_fkey(status, transaction_entries!transaction_entries_transaction_id_user_id_fkey(amount_paise))`,
        )
        .eq("type", "expense")
        .eq("status", "posted")
        .order("occurred_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      type R = TxnRow & {
        refunds: { status: string; transaction_entries: { amount_paise: number }[] }[];
      };
      return ((data ?? []) as unknown as R[]).map((r) => {
        const amount = -r.transaction_entries.reduce((s, e) => s + Number(e.amount_paise), 0);
        const refunded = r.refunds
          .filter((x) => x.status === "posted")
          .reduce(
            (s, x) => s + x.transaction_entries.reduce((a, e) => a + Number(e.amount_paise), 0),
            0,
          );
        return { ...r, amount, refunded, remaining: Math.max(amount - refunded, 0) };
      });
    },
  });

export const auditQuery = (userId: string, txnId: string) =>
  queryOptions({
    queryKey: ["audit", userId, txnId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("audit_logs")
        .select("id, table_name, action, before, after, created_at")
        .or(
          `row_id.eq.${txnId},after->>transaction_id.eq.${txnId},before->>transaction_id.eq.${txnId}`,
        )
        .order("id");
      if (error) throw error;
      return data ?? [];
    },
  });

const ACTIVITY_SELECT =
  "type, status, occurred_at, category_id, categories!transactions_category_id_user_id_fkey(name), transaction_entries!transaction_entries_transaction_id_user_id_fkey(amount_paise)";

type ActivityRow = {
  type: string;
  status: string;
  occurred_at: string;
  category_id: string | null;
  categories: { name: string } | null;
  transaction_entries: { amount_paise: number }[];
};

const toSummaryRows = (rows: ActivityRow[]) =>
  rows.map((r) => ({
    type: r.type,
    status: r.status,
    entries: r.transaction_entries.map((e) => ({ amount_paise: Number(e.amount_paise) })),
  }));

/** Posted income, expense and refund rows in a UTC window, in pages of 1000. */
async function fetchPostedActivity(start: string, end: string): Promise<ActivityRow[]> {
  // Expected (future-dated) rows must never leak into recorded activity totals.
  const until = new Date(end).getTime() > Date.now() ? new Date().toISOString() : end;
  const rows: ActivityRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("transactions")
      .select(ACTIVITY_SELECT)
      .eq("status", "posted")
      .in("type", ["income", "expense", "refund"])
      .gte("occurred_at", start)
      .lt("occurred_at", until)
      .order("id")
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...((data ?? []) as unknown as ActivityRow[]));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

export type CategorySpend = { category_id: string | null; name: string; amount: number };

/** Recorded income, spending and category breakdown for one dashboard period. */
export const activityQuery = (
  userId: string,
  period: ActivityPeriod = "this-month",
  timeZone = APP_TIMEZONE,
) =>
  queryOptions({
    queryKey: ["activity", userId, period, timeZone],
    queryFn: async () => {
      const range = periodRange(period, new Date(), timeZone);
      const rows = await fetchPostedActivity(range.start, range.end);
      const s = monthlySummary(toSummaryRows(rows));
      const names = new Map<string, string>();
      for (const r of rows) {
        if (r.category_id && r.categories?.name) names.set(r.category_id, r.categories.name);
      }
      const totals = spendingByCategory(
        rows.map((r) => ({
          type: r.type,
          status: r.status,
          category_id: r.category_id,
          entries: r.transaction_entries.map((e) => ({ amount_paise: Number(e.amount_paise) })),
        })),
      );
      const byCategory: CategorySpend[] = [...totals.entries()]
        .map(([id, amount]) => ({
          category_id: id || null,
          name: id ? (names.get(id) ?? "Category") : "Uncategorised",
          amount,
        }))
        .filter((c) => c.amount > 0)
        .sort((a, b) => b.amount - a.amount);
      return { ...s, net: s.income - s.spending, byCategory, label: range.label, range };
    },
  });

const REPORT_SELECT =
  "id, type, status, occurred_at, category_id, merchant, description, categories!transactions_category_id_user_id_fkey(name), transaction_entries!transaction_entries_transaction_id_user_id_fkey(account_id, amount_paise)";

/**
 * Recorded income, expense and refund rows for a report range, in pages.
 * Expected rows dated after now never count, even when the range includes the future.
 */
export const reportTransactionsQuery = (
  userId: string,
  range: { start: string; end: string },
  timeZone = APP_TIMEZONE,
) =>
  queryOptions({
    queryKey: ["report-transactions", userId, range.start, range.end, timeZone],
    queryFn: async () => {
      const until =
        new Date(range.end).getTime() > Date.now() ? new Date().toISOString() : range.end;
      const rows: ReportTxn[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from("transactions")
          .select(REPORT_SELECT)
          .eq("status", "posted")
          .in("type", ["income", "expense", "refund"])
          .gte("occurred_at", range.start)
          .lt("occurred_at", until)
          .order("occurred_at")
          .order("id")
          .range(from, from + 999);
        if (error) throw error;
        rows.push(...((data ?? []) as unknown as ReportTxn[]));
        if (!data || data.length < 1000) break;
      }
      return rows;
    },
  });

export type TrendPoint = { key: string; label: string; income: number; spending: number };

/** Income versus spending for the trailing calendar months, in the user's timezone. */
export const trendQuery = (userId: string, timeZone = APP_TIMEZONE, months = 6) =>
  queryOptions({
    queryKey: ["trend", userId, timeZone, months],
    queryFn: async () => {
      const now = new Date();
      const today = zonedParts(now, timeZone).date;
      const [ys, ms] = today.split("-");
      const first = shiftMonth(Number(ys ?? 0), Number(ms ?? 1), -(months - 1));
      const start = zonedToISO(
        `${first.y}-${String(first.m).padStart(2, "0")}-01`,
        "00:00",
        timeZone,
      );
      const end = monthRange(now, timeZone).end;
      const rows = await fetchPostedActivity(start, end);
      const buckets = new Map<string, ActivityRow[]>();
      for (let i = 0; i < months; i++) {
        const { y, m } = shiftMonth(first.y, first.m, i);
        buckets.set(`${y}-${String(m).padStart(2, "0")}`, []);
      }
      for (const row of rows) {
        const key = zonedParts(row.occurred_at, timeZone).date.slice(0, 7);
        buckets.get(key)?.push(row);
      }
      const points: TrendPoint[] = [...buckets.entries()].map(([key, list]) => {
        const s = monthlySummary(toSummaryRows(list));
        const [y, m] = key.split("-").map(Number);
        return {
          key,
          label: new Intl.DateTimeFormat("en-IN", { timeZone, month: "short" }).format(
            new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, 15, 12)),
          ),
          income: s.income,
          spending: s.spending,
        };
      });
      return points;
    },
  });

/** The latest ledger entries, any status, newest first. */
export const recentTransactionsQuery = (userId: string) =>
  queryOptions({
    queryKey: ["recent-transactions", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("transactions")
        .select(TXN_SELECT)
        .lte("occurred_at", new Date().toISOString())
        .order("occurred_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(6);
      if (error) throw error;
      return (data ?? []) as unknown as TxnRow[];
    },
  });

/** Upcoming, unposted scheduled income and expenses. */
export const upcomingQuery = (userId: string) =>
  queryOptions({
    queryKey: ["upcoming", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("recurring_upcoming")
        .select("*")
        .eq("status", "upcoming")
        .order("due_at")
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
  });

export const recurrenceRulesQuery = (userId: string) =>
  queryOptions({
    queryKey: ["recurrence-rules", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("recurrence_rules")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as RecurrenceRule[];
    },
  });

export type InvestmentRow = {
  id: string;
  user_id: string;
  account_id: string;
  name: string;
  kind: string;
  institution: string | null;
  identifier: string | null;
  opened_on: string;
  status: string;
  closed_on: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export type InvestmentOperationRow = {
  id: string;
  user_id: string;
  investment_id: string;
  kind: "contribution" | "withdrawal";
  transaction_id: string;
  amount_paise: number;
  units: number | null;
  is_full_redemption: boolean;
  occurred_at: string;
  note: string | null;
  source: string;
  status: "posted" | "void";
  created_at: string;
};

export type InvestmentValuationRow = {
  id: string;
  user_id: string;
  investment_id: string;
  value_paise: number;
  as_of: string;
  note: string | null;
  created_at: string;
};

export type SavingsGoalRow = {
  id: string;
  user_id: string;
  name: string;
  category: string;
  target_paise: number;
  target_date: string | null;
  planned_monthly_paise: number | null;
  status: string;
  linked_account_id: string | null;
  linked_investment_id: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export type GoalAllocationRow = {
  id: string;
  user_id: string;
  goal_id: string;
  amount_paise: number;
  allocated_on: string;
  note: string | null;
  created_at: string;
};

/** Holdings; each owns one internal investment account whose balance is the recorded capital. */
export const investmentsQuery = (userId: string) =>
  queryOptions({
    queryKey: ["investments", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("investments")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as InvestmentRow[];
    },
  });

/** Every posted and voided investment movement, newest first. */
export const investmentOperationsQuery = (userId: string) =>
  queryOptions({
    queryKey: ["investment-operations", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("investment_operations")
        .select("*")
        .order("occurred_at", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return (data ?? []).map((r): InvestmentOperationRow => ({
        ...r,
        amount_paise: Number(r.amount_paise),
        units: numOrNull(r.units),
        status: r.status as InvestmentOperationRow["status"],
      }));
    },
  });

export const investmentValuationsQuery = (userId: string) =>
  queryOptions({
    queryKey: ["investment-valuations", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("investment_valuations")
        .select("*")
        .order("as_of", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return (data ?? []).map((r): InvestmentValuationRow => ({
        ...r,
        value_paise: Number(r.value_paise),
      }));
    },
  });

export const savingsGoalsQuery = (userId: string) =>
  queryOptions({
    queryKey: ["savings-goals", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("savings_goals")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []).map((r): SavingsGoalRow => ({
        ...r,
        target_paise: Number(r.target_paise),
        planned_monthly_paise: numOrNull(r.planned_monthly_paise),
      }));
    },
  });

export const goalAllocationsQuery = (userId: string) =>
  queryOptions({
    queryKey: ["goal-allocations", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("goal_allocations")
        .select("*")
        .order("allocated_on", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return (data ?? []).map((r): GoalAllocationRow => ({
        ...r,
        amount_paise: Number(r.amount_paise),
      }));
    },
  });

/** Money across positive asset balances that is not limited to one account. */
export const earmarkableQuery = (userId: string) =>
  queryOptions({
    queryKey: ["earmarkable", userId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("earmarkable_paise");
      if (error) throw error;
      return Number(data ?? 0);
    },
  });

/** Every query key a ledger mutation can change. */
export const LEDGER_KEYS = [
  "balances",
  "transactions",
  "transaction",
  "activity",
  "trend",
  "report-transactions",
  "recent-transactions",
  "refundable",
  "refunds-of",
  "audit",
  "recent-categories",
  "upcoming",
  "recurrence-rules",
  "budgets",
  "budgets-range",
  "budget-spending",
  "loans",
  "loan-repayments",
  "investments",
  "investment-operations",
  "investment-valuations",
  "savings-goals",
  "goal-allocations",
  "earmarkable",
];
