// Pure loan and budget arithmetic. All amounts are integer paise.
// Rates are annual percentages as stored in loans.annual_interest_rate
// (numeric(5,2)). Every division rounds half up, the convention used by the
// local SQL helpers, so estimates are deterministic and reproducible.

export type EmiFrequency = "weekly" | "monthly" | "quarterly" | "yearly";

export const EMI_FREQUENCIES: { value: EmiFrequency; label: string; periodsPerYear: number }[] = [
  { value: "weekly", label: "Weekly", periodsPerYear: 52 },
  { value: "monthly", label: "Monthly", periodsPerYear: 12 },
  { value: "quarterly", label: "Quarterly", periodsPerYear: 4 },
  { value: "yearly", label: "Yearly", periodsPerYear: 1 },
];

export function periodsPerYear(frequency: EmiFrequency): number {
  return EMI_FREQUENCIES.find((f) => f.value === frequency)?.periodsPerYear ?? 12;
}

export const LOAN_KINDS = [
  { value: "education", label: "Education" },
  { value: "personal", label: "Personal" },
  { value: "vehicle", label: "Vehicle" },
  { value: "other", label: "Other" },
] as const;

export type LoanKind = (typeof LOAN_KINDS)[number]["value"];

export const LOAN_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  moratorium: "Moratorium",
  repayment: "In repayment",
  closed: "Closed",
};

export const RATE_TYPE_LABELS: Record<string, string> = {
  fixed: "Fixed",
  floating: "Floating",
};

export function loanKindLabel(kind: string): string {
  return LOAN_KINDS.find((k) => k.value === kind)?.label ?? "Other";
}

/** Annual rate as basis points (8.5% → 850), or null when absent/invalid. */
export function rateBps(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const rate = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) return null;
  return Math.round(rate * 100);
}

/** Exact half-up integer division for non-negative values. */
function divHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("Denominator must be positive");
  if (numerator < 0n) throw new Error("Numerator must be non-negative");
  return (2n * numerator + denominator) / (2n * denominator);
}

function toPaise(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Amount must be integer paise");
  return BigInt(value);
}

/**
 * Interest charged for one repayment period on an outstanding balance.
 * Periods per year: 52 weekly, 12 monthly, 4 quarterly, 1 yearly.
 */
export function periodInterestPaise(
  outstandingPaise: number,
  annualRatePct: number | string | null | undefined,
  frequency: EmiFrequency = "monthly",
): number {
  const bps = rateBps(annualRatePct) ?? 0;
  if (bps === 0 || outstandingPaise <= 0) return 0;
  const periods = BigInt(periodsPerYear(frequency));
  const interest = divHalfUp(toPaise(outstandingPaise) * BigInt(bps), 10_000n * periods);
  return Number(interest);
}

/** Simple interest for a number of calendar days at the annual rate. */
export function accrueInterestPaise(
  principalPaise: number,
  annualRatePct: number | string | null | undefined,
  days: number,
): number {
  const bps = rateBps(annualRatePct) ?? 0;
  if (bps === 0 || principalPaise <= 0 || days <= 0) return 0;
  const interest = divHalfUp(
    toPaise(principalPaise) * BigInt(bps) * BigInt(Math.round(days)),
    10_000n * 365n,
  );
  return Number(interest);
}

/** Calendar days between two YYYY-MM-DD dates (may be negative). */
export function daysBetween(fromISO: string, toISO: string): number {
  const from = Date.parse(`${fromISO}T00:00:00Z`);
  const to = Date.parse(`${toISO}T00:00:00Z`);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.round((to - from) / 86_400_000);
}

/**
 * Estimated interest during a moratorium or any date range. This is a simple
 * daily accrual estimate, not an amortisation schedule: moratorium rules vary
 * by lender and are never assumed.
 */
export function estimateRangeInterestPaise(
  principalPaise: number,
  annualRatePct: number | string | null | undefined,
  fromISO: string,
  toISO: string,
): number {
  return accrueInterestPaise(principalPaise, annualRatePct, daysBetween(fromISO, toISO));
}

/**
 * Standard reducing-balance EMI: P · r · (1+r)^n / ((1+r)^n − 1), with r the
 * monthly-equivalent rate for the chosen frequency. Integer ratios only; the
 * result is rounded half up.
 */
export function suggestEmiPaise(
  principalPaise: number,
  annualRatePct: number | string | null | undefined,
  periods: number,
  frequency: EmiFrequency = "monthly",
): number {
  if (!Number.isSafeInteger(periods) || periods <= 0) throw new Error("Periods must be positive");
  const p = toPaise(principalPaise);
  const bps = BigInt(rateBps(annualRatePct) ?? 0);
  if (bps === 0n) return Number(divHalfUp(p, BigInt(periods)));
  const base = 10_000n * BigInt(periodsPerYear(frequency)); // r = bps / base
  const growth = (base + bps) ** BigInt(periods);
  const numerator = p * bps * growth;
  const denominator = base * (growth - base ** BigInt(periods));
  return Number(divHalfUp(numerator, denominator));
}

export type ProjectionRow = {
  period: number;
  interestPaise: number;
  principalPaise: number;
  balancePaise: number;
};

export type RepaymentProjection = {
  rows: ProjectionRow[];
  totalInterestPaise: number;
  totalPrincipalPaise: number;
  finalBalancePaise: number;
  closesInPeriods: number | null;
  /** True when the payment never covers the period interest. */
  stalled: boolean;
};

/**
 * Estimate how a fixed payment amortises an outstanding balance. Each period's
 * interest is rounded half up before it is subtracted. The lender's own
 * schedule remains the authority; this is a projection only.
 */
export function projectRepayments(
  outstandingPaise: number,
  annualRatePct: number | string | null | undefined,
  paymentPaise: number,
  frequency: EmiFrequency = "monthly",
  maxPeriods = 600,
): RepaymentProjection {
  if (!Number.isSafeInteger(paymentPaise) || paymentPaise <= 0)
    throw new Error("Payment must be positive");
  if (!Number.isSafeInteger(outstandingPaise) || outstandingPaise < 0)
    throw new Error("Outstanding must be non-negative paise");

  const rows: ProjectionRow[] = [];
  let balance = outstandingPaise;
  let totalInterest = 0;
  let totalPrincipal = 0;
  let stalled = false;
  let closesInPeriods: number | null = outstandingPaise === 0 ? 0 : null;

  for (let period = 1; balance > 0 && period <= maxPeriods; period++) {
    const interest = periodInterestPaise(balance, annualRatePct, frequency);
    if (paymentPaise <= interest) {
      stalled = true;
      break;
    }
    const principal = Math.min(paymentPaise - interest, balance);
    balance -= principal;
    totalInterest += interest;
    totalPrincipal += principal;
    rows.push({
      period,
      interestPaise: interest,
      principalPaise: principal,
      balancePaise: balance,
    });
    if (balance === 0) closesInPeriods = period;
  }

  return {
    rows,
    totalInterestPaise: totalInterest,
    totalPrincipalPaise: totalPrincipal,
    finalBalancePaise: balance,
    closesInPeriods,
    stalled,
  };
}

/** Amount owed on a loan account: its derived balance is negative (or zero). */
export function owedFromBalance(balancePaise: number): number {
  return Math.max(-balancePaise, 0);
}

/** Derived owed minus the lender's verified figure; null when unverified. */
export function verifiedDifferencePaise(
  derivedOwedPaise: number,
  lenderOutstandingPaise: number | null,
): number | null {
  return lenderOutstandingPaise === null ? null : derivedOwedPaise - lenderOutstandingPaise;
}

export type AllocationParts = {
  principalPaise: number;
  interestPaise: number;
  feePaise: number;
  error: string | null;
};

/**
 * Split a repayment into principal, interest and fee. The three parts must add
 * up to the paid amount; principal is whatever is left after interest and fees.
 */
export function allocationParts(
  amountPaise: number,
  interestPaise: number,
  feePaise: number,
): AllocationParts {
  const fail = (error: string): AllocationParts => ({
    principalPaise: 0,
    interestPaise,
    feePaise,
    error,
  });
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) return fail("Enter a paid amount");
  if (!Number.isSafeInteger(interestPaise) || interestPaise < 0)
    return fail("Enter the interest portion");
  if (!Number.isSafeInteger(feePaise) || feePaise < 0) return fail("Enter the fee portion");
  if (interestPaise + feePaise > amountPaise)
    return fail("Interest and fees cannot exceed the amount paid");
  return {
    principalPaise: amountPaise - interestPaise - feePaise,
    interestPaise,
    feePaise,
    error: null,
  };
}

export type BudgetState = "none" | "under" | "near" | "over";

export type BudgetProgress = {
  pct: number | null;
  state: BudgetState;
  remainingPaise: number | null;
};

/**
 * Utilisation of a monthly limit. At or above 80% is "near"; spending above
 * the limit is "over" and remaining becomes negative.
 */
export function budgetProgress(spentPaise: number, limitPaise: number): BudgetProgress {
  if (!Number.isSafeInteger(limitPaise) || limitPaise <= 0)
    return { pct: null, state: "none", remainingPaise: null };
  const spent = Math.max(spentPaise, 0);
  const pct = (spent * 100) / limitPaise;
  const state: BudgetState = spent > limitPaise ? "over" : pct >= 80 ? "near" : "under";
  return { pct, state, remainingPaise: limitPaise - spent };
}
