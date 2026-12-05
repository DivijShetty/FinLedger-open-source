import { describe, expect, it } from "vitest";
import {
  cashFlows,
  deriveGoal,
  deriveHolding,
  derivePortfolio,
  trackedNetWorth,
  xirrPct,
  type Holding,
  type Operation,
  type Valuation,
} from "@/lib/investments";

const holding: Holding = {
  id: "h1",
  name: "Index fund",
  kind: "mutual_fund",
  account_id: "inv-acc",
  opened_on: "2025-01-01",
  status: "active",
  closed_on: null,
  institution: null,
  identifier: null,
  note: null,
};

function op(over: Partial<Operation>): Operation {
  return {
    id: "op",
    investment_id: "h1",
    kind: "contribution",
    amount_paise: 0,
    units: null,
    is_full_redemption: false,
    occurred_at: "2025-01-01T00:00:00Z",
    note: null,
    status: "posted",
    ...over,
  };
}

function valuation(over: Partial<Valuation>): Valuation {
  return {
    id: "v",
    investment_id: "h1",
    value_paise: 0,
    as_of: "2025-06-01",
    note: null,
    ...over,
  };
}

describe("investment cost basis", () => {
  it("releases weighted-average cost in proportion to units sold", () => {
    const d = deriveHolding(
      holding,
      [
        op({ id: "a", amount_paise: 100_000, units: 100 }),
        op({ id: "b", amount_paise: 50_000, units: 50, occurred_at: "2025-02-01T00:00:00Z" }),
        op({
          id: "c",
          kind: "withdrawal",
          amount_paise: 40_000,
          units: 30,
          occurred_at: "2025-03-01T00:00:00Z",
        }),
      ],
      [],
      30_000,
      "2025-07-01",
    );
    expect(d.investedPaise).toBe(150_000);
    expect(d.redeemedPaise).toBe(40_000);
    expect(d.unitsHeld).toBe(120);
    expect(d.costRemainingPaise).toBe(120_000);
    // 30 of 150 units release 20% of ₹1,500 cost = ₹300; proceeds ₹400.
    expect(d.realizedPaise).toBe(10_000);
    expect(d.valueSource).toBe("none");
    expect(d.trackedPaise).toBe(30_000);
  });

  it("releases all remaining cost and zeroes the value on a full redemption", () => {
    const d = deriveHolding(
      holding,
      [
        op({ id: "a", amount_paise: 100_000, units: 100 }),
        op({ id: "b", amount_paise: 50_000, units: 50, occurred_at: "2025-02-01T00:00:00Z" }),
        op({
          id: "c",
          kind: "withdrawal",
          amount_paise: 20_000,
          units: 50,
          occurred_at: "2025-03-01T00:00:00Z",
        }),
        op({
          id: "d",
          kind: "withdrawal",
          amount_paise: 180_000,
          is_full_redemption: true,
          occurred_at: "2025-04-01T00:00:00Z",
        }),
      ],
      [valuation({ value_paise: 900_000 })],
      10_000,
      "2025-07-01",
    );
    // Partial: released 50/150 of ₹1,500 = ₹500, realized ₹200 − ₹500 = −₹300.
    // Full: remaining cost ₹1,000, proceeds ₹1,800 → +₹800.
    expect(d.realizedPaise).toBe(50_000);
    expect(d.costRemainingPaise).toBe(0);
    expect(d.unitsHeld).toBe(0);
    expect(d.valueSource).toBe("redeemed");
    expect(d.currentValuePaise).toBe(0);
    expect(d.trackedPaise).toBe(0);
    expect(d.unrealizedPaise).toBe(0);
  });

  it("keeps cost equal to recorded capital when units are not tracked", () => {
    const d = deriveHolding(
      holding,
      [
        op({ id: "a", amount_paise: 100_000 }),
        op({ id: "b", amount_paise: 50_000, occurred_at: "2025-02-01T00:00:00Z" }),
      ],
      [valuation({ value_paise: 180_000 })],
      150_000,
      "2025-07-01",
    );
    expect(d.unitsHeld).toBeNull();
    expect(d.unitsComplete).toBe(false);
    expect(d.costRemainingPaise).toBe(150_000);
    expect(d.unrealizedPaise).toBe(30_000);
  });

  it("never guesses a basis when a partial redemption lacks units", () => {
    const d = deriveHolding(
      holding,
      [
        op({ id: "a", amount_paise: 100_000 }),
        op({
          id: "b",
          kind: "withdrawal",
          amount_paise: 20_000,
          units: 10,
          occurred_at: "2025-02-01T00:00:00Z",
        }),
      ],
      [valuation({ value_paise: 90_000 })],
      80_000,
      "2025-07-01",
    );
    expect(d.realizedPaise).toBe(0);
    expect(d.unrealizedPaise).toBeNull();
  });

  it("does not claim a return when a value exists but no cost is recorded", () => {
    const d = deriveHolding(holding, [], [valuation({ value_paise: 120_000 })], 0, "2025-07-01");
    expect(d.currentValuePaise).toBe(120_000);
    expect(d.investedPaise).toBe(0);
    expect(d.unrealizedPaise).toBeNull();
    expect(d.trackedPaise).toBe(120_000);

    const p = derivePortfolio(
      [holding],
      [],
      [valuation({ value_paise: 120_000 })],
      [],
      "2025-07-01",
    );
    expect(p.totals.unrecordedCostCount).toBe(1);
    expect(p.totals.unrealizedPaise).toBe(0);
  });

  it("uses the latest dated valuation and flags stale ones", () => {
    const d = deriveHolding(
      holding,
      [op({ id: "a", amount_paise: 100_000, units: 100 })],
      [
        valuation({ id: "v1", value_paise: 110_000, as_of: "2025-05-01" }),
        valuation({ id: "v2", value_paise: 120_000, as_of: "2025-08-01" }),
      ],
      100_000,
      "2025-09-01",
    );
    expect(d.valueSource).toBe("valuation");
    expect(d.currentValuePaise).toBe(120_000);
    expect(d.valuationAsOf).toBe("2025-08-01");
    expect(d.unrealizedPaise).toBe(20_000);
    expect(d.stale).toBe(false);

    const old = deriveHolding(
      holding,
      [op({ id: "a", amount_paise: 100_000, units: 100 })],
      [valuation({ value_paise: 120_000, as_of: "2025-01-05" })],
      100_000,
      "2025-09-01",
    );
    expect(old.stale).toBe(true);
  });

  it("ignores voided operations", () => {
    const d = deriveHolding(
      holding,
      [
        op({ id: "a", amount_paise: 100_000, units: 100 }),
        op({ id: "b", amount_paise: 50_000, units: 50, status: "void" }),
      ],
      [],
      100_000,
      "2025-07-01",
    );
    expect(d.investedPaise).toBe(100_000);
    expect(d.unitsHeld).toBe(100);
  });
});

describe("portfolio and net worth", () => {
  it("replaces internal cash-basis balances with tracked values without double counting", () => {
    const holdings = [holding];
    const operations = [op({ id: "a", amount_paise: 150_000, units: 100 })];
    const valuations = [valuation({ value_paise: 200_000 })];
    const balances = [
      { account_id: "bank", balance_paise: 500_000 },
      { account_id: "inv-acc", balance_paise: 150_000 },
    ];
    const p = derivePortfolio(holdings, operations, valuations, balances, "2025-07-01");
    expect(p.totals.trackedPaise).toBe(200_000);
    expect(p.totals.unrealizedPaise).toBe(50_000);
    expect(p.byKind[0]?.pct).toBeCloseTo(100);
    // Ledger ₹6,500 − internal ₹1,500 + tracked ₹2,000.
    expect(trackedNetWorth(balances, holdings, p)).toBe(700_000);
  });

  it("counts nothing for a fully redeemed holding whose internal account went negative", () => {
    const holdings = [holding];
    const operations = [
      op({ id: "a", amount_paise: 100_000, units: 100 }),
      op({
        id: "b",
        kind: "withdrawal",
        amount_paise: 160_000,
        is_full_redemption: true,
        occurred_at: "2025-03-01T00:00:00Z",
      }),
    ];
    const balances = [
      { account_id: "bank", balance_paise: 500_000 },
      { account_id: "inv-acc", balance_paise: -60_000 },
    ];
    const p = derivePortfolio(holdings, operations, [], balances, "2025-07-01");
    expect(p.totals.trackedPaise).toBe(0);
    // The bank money returned, so net worth is the bank balance again.
    expect(trackedNetWorth(balances, holdings, p)).toBe(500_000);
  });

  it("splits allocation by kind using recorded capital when no value exists", () => {
    const stock: Holding = { ...holding, id: "h2", kind: "stock_etf", account_id: "inv-acc-2" };
    const p = derivePortfolio(
      [holding, stock],
      [
        op({ id: "a", amount_paise: 100_000, units: 100 }),
        op({ id: "b", investment_id: "h2", amount_paise: 300_000 }),
      ],
      [],
      [
        { account_id: "inv-acc", balance_paise: 100_000 },
        { account_id: "inv-acc-2", balance_paise: 300_000 },
      ],
      "2025-07-01",
    );
    expect(p.totals.missingCount).toBe(2);
    const mutual = p.byKind.find((k) => k.kind === "mutual_fund");
    expect(mutual?.valuePaise).toBe(100_000);
    expect(mutual?.pct).toBeCloseTo(25);
  });
});

describe("XIRR", () => {
  it("solves a simple one-year 10% return", () => {
    const flows = [
      { at: "2025-01-01T00:00:00Z", paise: -100_000 },
      { at: "2026-01-01T00:00:00Z", paise: 110_000 },
    ];
    const rate = xirrPct(flows);
    expect(rate).not.toBeNull();
    expect(rate!).toBeCloseTo(9.98, 0);
  });

  it("returns null when the flows cannot support a rate", () => {
    expect(xirrPct([{ at: "2025-01-01T00:00:00Z", paise: -100_000 }])).toBeNull();
    expect(
      xirrPct([
        { at: "2025-01-01T00:00:00Z", paise: -100_000 },
        { at: "2026-01-01T00:00:00Z", paise: -50_000 },
      ]),
    ).toBeNull();
    expect(
      xirrPct([
        { at: "2025-01-01T00:00:00Z", paise: -100_000 },
        { at: "2025-01-01T00:00:00Z", paise: 120_000 },
      ]),
    ).toBeNull();
  });

  it("builds dated flows from posted operations plus the current value", () => {
    const flows = cashFlows(
      [
        op({ id: "a", amount_paise: 100_000 }),
        op({ id: "b", amount_paise: 50_000, occurred_at: "2025-02-01T00:00:00Z" }),
        op({ id: "c", amount_paise: 1, status: "void" }),
        op({ id: "d", investment_id: "other", amount_paise: 999 }),
      ],
      new Set(["h1"]),
      180_000,
      "2025-07-01",
    );
    expect(flows).toHaveLength(3);
    expect(flows.at(-1)?.at.startsWith("2025-07-01")).toBe(true);
  });
});

describe("savings goal progress", () => {
  const goal = {
    id: "g1",
    target_paise: 100_000,
    planned_monthly_paise: 5_000,
    target_date: "2026-01-01",
    status: "active",
    linked_account_id: null,
    linked_investment_id: null,
  };

  it("funds from allocations and projects the required monthly amount", () => {
    const d = deriveGoal(
      goal,
      [
        { goal_id: "g1", amount_paise: 20_000 },
        { goal_id: "g1", amount_paise: 5_000 },
        { goal_id: "other", amount_paise: 50_000 },
      ],
      "2025-07-01",
    );
    expect(d.fundedPaise).toBe(25_000);
    expect(d.remainingPaise).toBe(75_000);
    expect(d.progressPct).toBe(25);
    expect(d.monthsToTarget).toBe(6);
    expect(d.requiredMonthlyPaise).toBe(12_500);
  });

  it("caps progress, flags over-target funding and handles a passed date", () => {
    const over = deriveGoal(goal, [{ goal_id: "g1", amount_paise: 120_000 }], "2025-07-01");
    expect(over.progressPct).toBe(100);
    expect(over.overTarget).toBe(true);
    expect(over.remainingPaise).toBe(0);

    const late = deriveGoal(goal, [], "2026-03-01");
    expect(late.monthsToTarget).toBe(0);
    expect(late.requiredMonthlyPaise).toBeNull();
  });
});
