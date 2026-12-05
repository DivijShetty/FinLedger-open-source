import { describe, expect, it } from "vitest";
import {
  UNCATEGORISED,
  budgetReport,
  categoryReport,
  investmentFlows,
  monthlyCashFlow,
  repaymentBreakdown,
  reportRange,
  reportTotals,
  shortMonthLabel,
  type ReportTxn,
} from "@/lib/reports";

function txn(over: Partial<ReportTxn> & { id: string }): ReportTxn {
  return {
    type: "expense",
    status: "posted",
    occurred_at: "2026-12-01T05:00:00Z",
    category_id: null,
    categories: null,
    merchant: null,
    description: null,
    transaction_entries: [{ account_id: "a1", amount_paise: -10000 }],
    ...over,
  };
}

describe("reportRange", () => {
  const now = new Date("2026-12-05T10:00:00Z");

  it("resolves this year in the user's timezone with exclusive UTC bounds", () => {
    const range = reportRange("this-year", "", "", now, "Asia/Kolkata");
    expect(range.fromDate).toBe("2026-01-01");
    expect(range.toDate).toBe("2026-12-31");
    expect(range.start).toBe("2025-12-31T18:30:00.000Z");
    expect(range.end).toBe("2026-12-31T18:30:00.000Z");
    expect(range.months).toHaveLength(12);
  });

  it("resolves this month from local wall-clock dates", () => {
    const range = reportRange("this-month", "", "", now, "Asia/Kolkata");
    expect(range.fromDate).toBe("2026-12-01");
    expect(range.toDate).toBe("2026-12-31");
    expect(range.label).toBe("December 2026");
  });

  it("swaps a reversed custom range and accepts inclusive dates", () => {
    const range = reportRange("custom", "2026-03-31", "2026-03-01", now, "Asia/Kolkata");
    expect(range.fromDate).toBe("2026-03-01");
    expect(range.toDate).toBe("2026-03-31");
    expect(range.start).toBe("2026-02-28T18:30:00.000Z");
    expect(range.end).toBe("2026-03-31T18:30:00.000Z");
    expect(range.months).toEqual(["2026-03"]);
  });

  it("falls back to this month when custom dates are missing", () => {
    const range = reportRange("custom", "", "", now, "Asia/Kolkata");
    expect(range.fromDate).toBe("2026-12-01");
    expect(range.toDate).toBe("2026-12-31");
  });
});

describe("reportTotals", () => {
  it("nets refunds against expenses and reports cash flow and savings rate", () => {
    const rows = [
      txn({
        id: "i1",
        type: "income",
        transaction_entries: [{ account_id: "a1", amount_paise: 500000 }],
      }),
      txn({
        id: "e1",
        transaction_entries: [{ account_id: "a1", amount_paise: -100000 }],
        category_id: "food",
      }),
      txn({
        id: "r1",
        type: "refund",
        transaction_entries: [{ account_id: "a1", amount_paise: 25000 }],
        category_id: "food",
      }),
    ];
    const totals = reportTotals(rows);
    expect(totals.income).toBe(500000);
    expect(totals.expenses).toBe(100000);
    expect(totals.refunds).toBe(25000);
    expect(totals.spending).toBe(75000);
    expect(totals.net).toBe(425000);
    expect(totals.savingsRatePct).toBeCloseTo(85);
    expect(totals.counts).toEqual({ income: 1, expense: 1, refund: 1 });
  });

  it("scopes amounts to a filtered account", () => {
    const split = txn({
      id: "e2",
      type: "expense",
      transaction_entries: [
        { account_id: "a1", amount_paise: -50000 },
        { account_id: "a2", amount_paise: -50000 },
      ],
    });
    const totals = reportTotals([split], { accountId: "a2", categoryId: "" });
    expect(totals.spending).toBe(50000);
    expect(totals.counts.expense).toBe(1);
  });

  it("filters by category and uncategorised entries", () => {
    const rows = [
      txn({ id: "e1", category_id: "food" }),
      txn({
        id: "e2",
        category_id: null,
        transaction_entries: [{ account_id: "a1", amount_paise: -20000 }],
      }),
    ];
    expect(reportTotals(rows, { accountId: "", categoryId: "food" }).spending).toBe(10000);
    expect(reportTotals(rows, { accountId: "", categoryId: UNCATEGORISED }).spending).toBe(20000);
  });

  it("ignores voided and expected rows", () => {
    const rows = [
      txn({
        id: "v1",
        status: "void",
        transaction_entries: [{ account_id: "a1", amount_paise: -10000 }],
      }),
    ];
    expect(reportTotals(rows).spending).toBe(0);
  });
});

describe("categoryReport", () => {
  it("nets refunds into their category and computes shares", () => {
    const rows = [
      txn({
        id: "e1",
        category_id: "food",
        transaction_entries: [{ account_id: "a1", amount_paise: -60000 }],
      }),
      txn({
        id: "r1",
        type: "refund",
        category_id: "food",
        transaction_entries: [{ account_id: "a1", amount_paise: 10000 }],
      }),
      txn({
        id: "e2",
        category_id: "travel",
        transaction_entries: [{ account_id: "a1", amount_paise: -30000 }],
      }),
    ];
    const list = categoryReport(
      rows,
      { accountId: "", categoryId: "" },
      new Map([
        ["food", "Food"],
        ["travel", "Travel"],
      ]),
    );
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ categoryId: "food", name: "Food", amount: 50000 });
    expect(list[0]?.sharePct).toBeCloseTo(62.5);
    expect(list[1]).toMatchObject({ categoryId: "travel", name: "Travel", amount: 30000 });
  });

  it("labels uncategorised spending", () => {
    const list = categoryReport([txn({ id: "x", category_id: null })]);
    expect(list[0]?.name).toBe("Uncategorised");
  });
});

describe("monthlyCashFlow", () => {
  it("uses timezone-correct month boundaries", () => {
    const rows = [
      // 2026-11-30T20:00Z is 1 Dec 01:30 IST, so it belongs to December locally
      // even though its UTC date is still November.
      txn({
        id: "dec",
        occurred_at: "2026-11-30T20:00:00Z",
        transaction_entries: [{ account_id: "a1", amount_paise: -10000 }],
      }),
      // 2026-10-31T20:00Z is 1 Nov 01:30 IST: November locally, October in UTC.
      txn({
        id: "nov",
        occurred_at: "2026-10-31T20:00:00Z",
        type: "income",
        transaction_entries: [{ account_id: "a1", amount_paise: 200000 }],
      }),
    ];
    const points = monthlyCashFlow(rows, ["2026-11", "2026-12"], "Asia/Kolkata");
    expect(points[0]?.income).toBe(200000);
    expect(points[1]?.spending).toBe(10000);
  });

  it("labels short months with the year", () => {
    expect(shortMonthLabel("2026-09", "Asia/Kolkata")).toBe("Sep 26");
  });
});

describe("budgetReport", () => {
  it("reports monthly overall and category performance from recorded rows", () => {
    const rows = [
      txn({
        id: "e1",
        occurred_at: "2026-12-02T05:00:00Z",
        category_id: "food",
        transaction_entries: [{ account_id: "a1", amount_paise: -90000 }],
      }),
    ];
    const budgets = [
      {
        id: "b1",
        scope: "overall" as const,
        category_id: null,
        period_month: "2026-12-01",
        amount_paise: 100000,
        name: "December",
      },
      {
        id: "b2",
        scope: "category" as const,
        category_id: "food",
        period_month: "2026-12-01",
        amount_paise: 50000,
        name: "Food",
      },
    ];
    const [month] = budgetReport(
      ["2026-12"],
      budgets,
      rows,
      "Asia/Kolkata",
      { accountId: "", categoryId: "" },
      new Map([["food", "Food"]]),
    );
    expect(month?.overall?.spent).toBe(90000);
    expect(month?.overall?.progress.state).toBe("near");
    expect(month?.categories[0]?.spent).toBe(90000);
    expect(month?.categories[0]?.progress.state).toBe("over");
  });
});

describe("repayment and investment classifications", () => {
  const start = "2026-12-01T00:00:00.000Z";
  const end = "2027-01-01T00:00:00.000Z";

  it("separates principal, interest, fees and pending repayments in range", () => {
    const out = repaymentBreakdown(
      [
        {
          loan_id: "l1",
          amount_paise: 500000,
          principal_paise: 400000,
          interest_paise: 90000,
          fee_paise: 10000,
          unallocated_paise: 0,
          status: "allocated",
          paid_at: "2026-12-05T05:00:00Z",
        },
        {
          loan_id: "l1",
          amount_paise: 200000,
          principal_paise: 0,
          interest_paise: 0,
          fee_paise: 0,
          unallocated_paise: 200000,
          status: "unallocated",
          paid_at: "2026-12-20T05:00:00Z",
        },
        {
          loan_id: "l1",
          amount_paise: 999999,
          principal_paise: 0,
          interest_paise: 0,
          fee_paise: 0,
          unallocated_paise: 0,
          status: "allocated",
          paid_at: "2027-01-02T05:00:00Z",
        },
      ],
      start,
      end,
    );
    expect(out.count).toBe(2);
    expect(out.principal).toBe(400000);
    expect(out.interest).toBe(90000);
    expect(out.fee).toBe(10000);
    expect(out.pendingCount).toBe(1);
    expect(out.pending).toBe(200000);
  });

  it("counts posted capital movements only", () => {
    const out = investmentFlows(
      [
        {
          kind: "contribution",
          amount_paise: 100000,
          occurred_at: "2026-12-02T05:00:00Z",
          status: "posted",
        },
        {
          kind: "withdrawal",
          amount_paise: 40000,
          occurred_at: "2026-12-10T05:00:00Z",
          status: "posted",
        },
        {
          kind: "contribution",
          amount_paise: 70000,
          occurred_at: "2026-12-11T05:00:00Z",
          status: "void",
        },
      ],
      start,
      end,
    );
    expect(out.contributions).toBe(100000);
    expect(out.redemptions).toBe(40000);
    expect(out.contributionCount).toBe(1);
    expect(out.redemptionCount).toBe(1);
    expect(out.voidCount).toBe(1);
  });
});
