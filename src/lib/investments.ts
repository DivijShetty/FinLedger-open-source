// Pure investment, valuation and savings-goal arithmetic. All amounts are integer paise.
//
// Cost basis follows one documented method everywhere: weighted average cost per
// unit, released in proportion to the units sold. A partial redemption therefore
// needs units; a full redemption releases the whole remaining cost. Deposits and
// other unit-less holdings keep cost equal to the capital still recorded, and a
// partial redemption is never offered for them.

export type InvestmentKind = "mutual_fund" | "stock_etf" | "fd_rd" | "other";
export type InvestmentStatus = "active" | "closed" | "archived";
export type GoalCategory =
  "emergency_fund" | "education" | "loan_repayment" | "purchase" | "long_term" | "other";
export type GoalStatus = "active" | "paused" | "completed" | "archived";

export const INVESTMENT_KIND_OPTIONS: { value: InvestmentKind; label: string }[] = [
  { value: "mutual_fund", label: "Mutual fund" },
  { value: "stock_etf", label: "Stock or ETF" },
  { value: "fd_rd", label: "FD / RD" },
  { value: "other", label: "Other asset" },
];

export function investmentKindLabel(kind: string): string {
  return INVESTMENT_KIND_OPTIONS.find((k) => k.value === kind)?.label ?? "Other asset";
}

export const GOAL_CATEGORY_OPTIONS: { value: GoalCategory; label: string }[] = [
  { value: "emergency_fund", label: "Emergency fund" },
  { value: "education", label: "Education" },
  { value: "loan_repayment", label: "Loan repayment" },
  { value: "purchase", label: "Purchase" },
  { value: "long_term", label: "Long-term savings" },
  { value: "other", label: "Other" },
];

export function goalCategoryLabel(category: string): string {
  return GOAL_CATEGORY_OPTIONS.find((c) => c.value === category)?.label ?? "Other";
}

export const GOAL_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  paused: "Paused",
  completed: "Completed",
  archived: "Archived",
};

export type Holding = {
  id: string;
  name: string;
  kind: string;
  account_id: string;
  opened_on: string;
  status: string;
  closed_on: string | null;
  institution: string | null;
  identifier: string | null;
  note: string | null;
  created_at?: string;
};

export type Operation = {
  id: string;
  investment_id: string;
  kind: "contribution" | "withdrawal";
  amount_paise: number;
  units: number | null;
  is_full_redemption: boolean;
  occurred_at: string;
  note: string | null;
  status: "posted" | "void";
  transaction_id?: string;
  source?: string;
  created_at?: string;
};

export type Valuation = {
  id: string;
  investment_id: string;
  value_paise: number;
  as_of: string;
  note: string | null;
  created_at?: string;
};

export type BalanceLike = { account_id: string; balance_paise: number };

/** Valuations older than this are shown as stale, never silently treated as fresh. */
export const STALE_VALUATION_DAYS = 45;

export type HoldingDerived = {
  holding: Holding;
  investedPaise: number;
  redeemedPaise: number;
  ledgerPaise: number;
  unitsHeld: number | null;
  unitsComplete: boolean;
  costRemainingPaise: number;
  realizedPaise: number;
  currentValuePaise: number | null;
  valueSource: "valuation" | "redeemed" | "none";
  valuationAsOf: string | null;
  stale: boolean;
  unrealizedPaise: number | null;
  /** What the dashboard counts: the valuation, zero after a full redemption, or recorded capital. */
  trackedPaise: number;
};

export type Portfolio = {
  holdings: HoldingDerived[];
  totals: {
    investedPaise: number;
    redeemedPaise: number;
    costRemainingPaise: number;
    currentValuePaise: number;
    trackedPaise: number;
    realizedPaise: number;
    unrealizedPaise: number;
    valuedCount: number;
    missingCount: number;
    staleCount: number;
    /** Holdings with a value but no recorded cost, so no return is claimed. */
    unrecordedCostCount: number;
  };
  byKind: { kind: string; label: string; valuePaise: number; pct: number }[];
};

const DAY_MS = 86_400_000;

function daysBetween(fromISO: string, toISO: string): number {
  const from = Date.parse(`${fromISO}T00:00:00Z`);
  const to = Date.parse(`${toISO}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.floor((to - from) / DAY_MS);
}

function opOrder(a: Operation, b: Operation): number {
  if (a.occurred_at !== b.occurred_at) return a.occurred_at < b.occurred_at ? -1 : 1;
  const ac = a.created_at ?? "";
  const bc = b.created_at ?? "";
  if (ac !== bc) return ac < bc ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function deriveHolding(
  holding: Holding,
  operations: Operation[],
  valuations: Valuation[],
  ledgerPaise: number,
  todayISO: string,
): HoldingDerived {
  const ops = operations.filter((o) => o.status === "posted").sort(opOrder);
  let invested = 0;
  let redeemed = 0;
  let units = 0;
  let complete = true;
  let cost = 0;
  let realized = 0;
  let basisKnown = true;
  let lastFull = false;

  for (const op of ops) {
    if (op.kind === "contribution") {
      invested += op.amount_paise;
      cost += op.amount_paise;
      if (op.units != null && Number.isFinite(op.units) && op.units > 0) units += op.units;
      else complete = false;
      lastFull = false;
      continue;
    }
    redeemed += op.amount_paise;
    if (op.is_full_redemption) {
      realized += op.amount_paise - cost;
      cost = 0;
      units = 0;
      lastFull = true;
      continue;
    }
    if (op.units == null || !complete || units <= 0) {
      // The server refuses this combination; keep the basis unknown rather than guessing.
      basisKnown = false;
      lastFull = false;
      continue;
    }
    const released = Math.min(cost, Math.round((cost * op.units) / units));
    realized += op.amount_paise - released;
    cost -= released;
    units -= op.units;
    lastFull = false;
  }

  const latest = valuations
    .filter((v) => v.investment_id === holding.id)
    .sort((a, b) =>
      a.as_of === b.as_of
        ? (a.created_at ?? "") < (b.created_at ?? "")
          ? 1
          : -1
        : a.as_of < b.as_of
          ? 1
          : -1,
    )[0];

  let currentValue: number | null = null;
  let valueSource: HoldingDerived["valueSource"] = "none";
  if (lastFull) {
    currentValue = 0;
    valueSource = "redeemed";
  } else if (latest) {
    currentValue = latest.value_paise;
    valueSource = "valuation";
  }

  const stale =
    valueSource === "valuation" && latest
      ? daysBetween(latest.as_of, todayISO) > STALE_VALUATION_DAYS
      : false;

  return {
    holding,
    investedPaise: invested,
    redeemedPaise: redeemed,
    ledgerPaise,
    unitsHeld: complete ? units : null,
    unitsComplete: complete,
    costRemainingPaise: cost,
    realizedPaise: realized,
    currentValuePaise: currentValue,
    valueSource,
    valuationAsOf: latest?.as_of ?? null,
    stale,
    unrealizedPaise:
      currentValue != null && basisKnown && invested > 0 ? currentValue - cost : null,
    trackedPaise: currentValue ?? Math.max(ledgerPaise, 0),
  };
}

export function derivePortfolio(
  holdings: Holding[],
  operations: Operation[],
  valuations: Valuation[],
  balances: BalanceLike[],
  todayISO: string,
): Portfolio {
  const balanceByAccount = new Map(balances.map((b) => [b.account_id, b.balance_paise]));
  const derived = holdings.map((h) =>
    deriveHolding(h, operations, valuations, balanceByAccount.get(h.account_id) ?? 0, todayISO),
  );
  const sum = (pick: (d: HoldingDerived) => number) => derived.reduce((s, d) => s + pick(d), 0);

  const totals = {
    investedPaise: sum((d) => d.investedPaise),
    redeemedPaise: sum((d) => d.redeemedPaise),
    costRemainingPaise: sum((d) => d.costRemainingPaise),
    currentValuePaise: sum((d) => d.currentValuePaise ?? 0),
    trackedPaise: sum((d) => d.trackedPaise),
    realizedPaise: sum((d) => d.realizedPaise),
    unrealizedPaise: sum((d) => d.unrealizedPaise ?? 0),
    valuedCount: derived.filter((d) => d.valueSource === "valuation").length,
    missingCount: derived.filter((d) => d.valueSource === "none").length,
    staleCount: derived.filter((d) => d.stale).length,
    unrecordedCostCount: derived.filter(
      (d) => d.currentValuePaise != null && d.unrealizedPaise == null,
    ).length,
  };

  const kindTotals = new Map<string, number>();
  for (const d of derived) {
    const value = d.valueSource === "none" ? d.trackedPaise : (d.currentValuePaise ?? 0);
    kindTotals.set(d.holding.kind, (kindTotals.get(d.holding.kind) ?? 0) + value);
  }
  const totalForPct = [...kindTotals.values()].reduce((s, v) => s + Math.max(v, 0), 0);
  const byKind = [...kindTotals.entries()]
    .map(([kind, valuePaise]) => ({
      kind,
      label: investmentKindLabel(kind),
      valuePaise,
      pct: totalForPct > 0 ? (Math.max(valuePaise, 0) / totalForPct) * 100 : 0,
    }))
    .sort((a, b) => b.valuePaise - a.valuePaise);

  return { holdings: derived, totals, byKind };
}

/**
 * Ledger net worth where each holding's internal account balance is replaced by
 * its tracked value. Fully redeemed holdings add nothing.
 */
export function trackedNetWorth(
  balances: BalanceLike[],
  holdings: Holding[],
  portfolio: Portfolio,
): number {
  const ledger = balances.reduce((s, b) => s + b.balance_paise, 0);
  const heldAccounts = new Set(holdings.map((h) => h.account_id));
  const internal = balances
    .filter((b) => heldAccounts.has(b.account_id))
    .reduce((s, b) => s + b.balance_paise, 0);
  const values = portfolio.holdings.reduce((s, d) => s + d.trackedPaise, 0);
  return ledger - internal + values;
}

/** Dated cash flows for one holding or a whole portfolio, with the current value as the final flow. */
export function cashFlows(
  operations: Operation[],
  holdingsInScope: Set<string>,
  terminalValuePaise: number,
  terminalAtISO: string,
): { at: string; paise: number }[] {
  const flows: { at: string; paise: number }[] = [];
  for (const op of operations) {
    if (op.status !== "posted" || !holdingsInScope.has(op.investment_id)) continue;
    flows.push({
      at: op.occurred_at,
      paise: op.kind === "contribution" ? -op.amount_paise : op.amount_paise,
    });
  }
  if (terminalValuePaise > 0)
    flows.push({ at: `${terminalAtISO}T23:59:59Z`, paise: terminalValuePaise });
  return flows;
}

const MS_PER_YEAR = 365.25 * DAY_MS;

/**
 * Money-weighted annual return as a percentage, or null when the dated flows
 * cannot support it (fewer than two flows, no sign change, or no solution).
 * This is an estimate for information, not a tax statement.
 */
export function xirrPct(flows: { at: string; paise: number }[]): number | null {
  const valid = flows
    .filter((f) => Number.isFinite(f.paise) && f.paise !== 0)
    .map((f) => ({ t: Date.parse(f.at), paise: f.paise }))
    .filter((f) => Number.isFinite(f.t))
    .sort((a, b) => a.t - b.t);
  if (valid.length < 2) return null;
  if (!valid.some((f) => f.paise < 0) || !valid.some((f) => f.paise > 0)) return null;
  const t0 = valid[0]!.t;
  if (valid[valid.length - 1]!.t === t0) return null;
  const times = valid.map((f) => (f.t - t0) / MS_PER_YEAR);
  const npv = (rate: number) =>
    valid.reduce((s, f, i) => s + f.paise / Math.pow(1 + rate, times[i]!), 0);

  let lo = -0.9999;
  let hi = 10;
  let flo = npv(lo);
  let fhi = npv(hi);
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) return null;
  for (let i = 0; i < 200 && hi - lo > 1e-10; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (fm === 0) {
      lo = hi = mid;
      break;
    }
    if (flo * fm < 0) {
      hi = mid;
      fhi = fm;
    } else {
      lo = mid;
      flo = fm;
    }
  }
  const rate = (lo + hi) / 2;
  return Number.isFinite(rate) ? rate * 100 : null;
}

export type GoalLike = {
  id: string;
  target_paise: number;
  planned_monthly_paise: number | null;
  target_date: string | null;
  status: string;
  linked_account_id: string | null;
  linked_investment_id: string | null;
};

export type GoalAllocationLike = { goal_id: string; amount_paise: number };

export type GoalDerived = {
  goal: GoalLike;
  fundedPaise: number;
  progressPct: number;
  remainingPaise: number;
  overTarget: boolean;
  monthsToTarget: number | null;
  /** Monthly amount still needed to reach the target by the target date. */
  requiredMonthlyPaise: number | null;
};

export function deriveGoal(
  goal: GoalLike,
  allocations: GoalAllocationLike[],
  todayISO: string,
): GoalDerived {
  const funded = allocations
    .filter((a) => a.goal_id === goal.id)
    .reduce((s, a) => s + a.amount_paise, 0);
  const target = Math.max(goal.target_paise, 1);
  const remaining = Math.max(goal.target_paise - funded, 0);
  let monthsToTarget: number | null = null;
  if (goal.target_date) {
    const days = daysBetween(todayISO, goal.target_date);
    if (days <= 0) {
      monthsToTarget = 0;
    } else {
      const [ty, tm, td] = goal.target_date.split("-").map(Number);
      const [cy, cm, cd] = todayISO.split("-").map(Number);
      const calendarMonths = (ty! - cy!) * 12 + (tm! - cm!) + (td! > cd! ? 1 : 0);
      monthsToTarget = Number.isFinite(calendarMonths) ? Math.max(1, calendarMonths) : null;
    }
  }
  const requiredMonthly =
    monthsToTarget && monthsToTarget > 0 ? Math.ceil(remaining / monthsToTarget) : null;
  return {
    goal,
    fundedPaise: funded,
    progressPct: Math.min(100, (funded / target) * 100),
    remainingPaise: remaining,
    overTarget: funded > goal.target_paise,
    monthsToTarget,
    requiredMonthlyPaise: requiredMonthly,
  };
}
