import { describe, expect, it } from "vitest";
import { daysBetween } from "@/lib/dates";
import {
  accrueInterestPaise,
  allocationParts,
  budgetProgress,
  estimateRangeInterestPaise,
  owedFromBalance,
  periodInterestPaise,
  projectRepayments,
  rateBps,
  suggestEmiPaise,
  verifiedDifferencePaise,
} from "@/lib/loans";

describe("loan rates and interest", () => {
  it("parses stored rates as basis points and rejects invalid ones", () => {
    expect(rateBps(8.5)).toBe(850);
    expect(rateBps("8.85")).toBe(885);
    expect(rateBps(0)).toBe(0);
    expect(rateBps(null)).toBeNull();
    expect(rateBps("")).toBeNull();
    expect(rateBps(101)).toBeNull();
    expect(rateBps("abc")).toBeNull();
  });

  it("charges one period of interest with half-up rounding", () => {
    // ₹1,00,000 at 12%: ₹1,000 a month, ₹12,000 a year.
    expect(periodInterestPaise(10_000_000, 12, "monthly")).toBe(100_000);
    expect(periodInterestPaise(10_000_000, 12, "yearly")).toBe(1_200_000);
    expect(periodInterestPaise(10_000_000, 12, "quarterly")).toBe(300_000);
    expect(periodInterestPaise(10_000_000, 12, "weekly")).toBe(23_077);
    expect(periodInterestPaise(10_000_000, null, "monthly")).toBe(0);
    expect(periodInterestPaise(0, 12, "monthly")).toBe(0);
  });

  it("rounds exact halves up, never down", () => {
    // 50 paise at 12% for a month is 0.5 paise → 1; 49 paise → 0.
    expect(periodInterestPaise(50, 12, "monthly")).toBe(1);
    expect(periodInterestPaise(49, 12, "monthly")).toBe(0);
  });

  it("accrues simple daily interest across a date range", () => {
    expect(daysBetween("2026-01-01", "2026-01-31")).toBe(30);
    expect(accrueInterestPaise(10_000_000, 12, 365)).toBe(1_200_000);
    expect(estimateRangeInterestPaise(10_000_000, 12, "2026-01-01", "2026-01-31")).toBe(98_630);
    expect(estimateRangeInterestPaise(10_000_000, 12, "2026-01-31", "2026-01-01")).toBe(0);
  });
});

describe("EMI projection", () => {
  it("computes the standard reducing-balance EMI", () => {
    // ₹1,00,000 at 12% over 12 months ≈ ₹8,884.88.
    expect(suggestEmiPaise(10_000_000, 12, 12)).toBe(888_488);
    // Zero-rate loans divide evenly.
    expect(suggestEmiPaise(1_200_000, 0, 12)).toBe(100_000);
    expect(suggestEmiPaise(1_200_000, null, 12)).toBe(100_000);
  });

  it("projects a zero-rate repayment to a clean close", () => {
    const p = projectRepayments(1_200_000, 0, 100_000, "monthly");
    expect(p.rows).toHaveLength(12);
    expect(p.finalBalancePaise).toBe(0);
    expect(p.totalInterestPaise).toBe(0);
    expect(p.totalPrincipalPaise).toBe(1_200_000);
    expect(p.closesInPeriods).toBe(12);
    expect(p.stalled).toBe(false);
  });

  it("charges interest before principal and closes the balance", () => {
    const p = projectRepayments(1_000_000, 12, 100_000, "monthly");
    expect(p.stalled).toBe(false);
    expect(p.finalBalancePaise).toBe(0);
    expect(p.closesInPeriods).not.toBeNull();
    // The first period is pure interest (₹10,000) before any principal.
    expect(p.rows[0]).toEqual({
      period: 1,
      interestPaise: 10_000,
      principalPaise: 90_000,
      balancePaise: 910_000,
    });
    // Every full row reconciles: payment = interest + principal. The last row
    // pays only what is left, so it may be smaller.
    for (const r of p.rows.slice(0, -1)) expect(r.interestPaise + r.principalPaise).toBe(100_000);
    const last = p.rows[p.rows.length - 1]!;
    expect(last.interestPaise + last.principalPaise).toBeLessThanOrEqual(100_000);
    expect(p.totalInterestPaise).toBeGreaterThan(0);
  });

  it("never grants principal when the payment does not cover interest", () => {
    const p = projectRepayments(1_000_000, 12, 5_000, "monthly");
    expect(p.stalled).toBe(true);
    expect(p.rows).toHaveLength(0);
    expect(p.finalBalancePaise).toBe(1_000_000);
  });

  it("stops at maxPeriods without pretending the loan closes", () => {
    const p = projectRepayments(1_000_000, 12, 10_001, "monthly", 5);
    expect(p.rows).toHaveLength(5);
    expect(p.closesInPeriods).toBeNull();
    expect(p.finalBalancePaise).toBeGreaterThan(0);
  });
});

describe("allocation and reconciliation", () => {
  it("splits a repayment into principal, interest and fee", () => {
    expect(allocationParts(500_000, 120_000, 5_000)).toEqual({
      principalPaise: 375_000,
      interestPaise: 120_000,
      feePaise: 5_000,
      error: null,
    });
    expect(allocationParts(500_000, 0, 0).principalPaise).toBe(500_000);
  });

  it("rejects impossible splits", () => {
    expect(allocationParts(500_000, 400_000, 100_001).error).not.toBeNull();
    expect(allocationParts(0, 0, 0).error).not.toBeNull();
    expect(allocationParts(500_000, -1, 0).error).not.toBeNull();
    expect(allocationParts(500_000, 1.5, 0).error).not.toBeNull();
  });

  it("compares the ledger with the lender's verified figure", () => {
    expect(owedFromBalance(-5_000_000)).toBe(5_000_000);
    expect(owedFromBalance(0)).toBe(0);
    expect(owedFromBalance(2_000)).toBe(0);
    expect(verifiedDifferencePaise(5_000_000, 4_990_000)).toBe(10_000);
    expect(verifiedDifferencePaise(5_000_000, null)).toBeNull();
  });
});

describe("budget utilisation", () => {
  it("classifies progress against a monthly limit", () => {
    expect(budgetProgress(0, 1_000_000)).toEqual({
      pct: 0,
      state: "under",
      remainingPaise: 1_000_000,
    });
    expect(budgetProgress(799_999, 1_000_000).state).toBe("under");
    expect(budgetProgress(800_000, 1_000_000).state).toBe("near");
    expect(budgetProgress(1_000_000, 1_000_000).state).toBe("near");
    const over = budgetProgress(1_200_000, 1_000_000);
    expect(over.state).toBe("over");
    expect(over.remainingPaise).toBe(-200_000);
  });

  it("has no percentage without a limit", () => {
    expect(budgetProgress(500_000, 0)).toEqual({
      pct: null,
      state: "none",
      remainingPaise: null,
    });
  });
});
