import { describe, expect, it } from "vitest";
import {
  availableBalance,
  formatPaise,
  ledgerNetWorth,
  parseRupeesToPaise,
  savingsRate,
  totalLiabilities,
} from "@/lib/money";
import { openingBalanceToLedger } from "@/lib/accounts";
import { formatDate } from "@/lib/dates";

describe("money", () => {
  it("formats paise in Indian grouping", () => {
    expect(formatPaise(1950050)).toBe("₹19,500.50");
    expect(formatPaise(1234567800)).toBe("₹1,23,45,678.00");
    expect(formatPaise(-2000000)).toBe("−₹20,000.00");
  });
  it("parses rupees to exact paise", () => {
    expect(parseRupeesToPaise("19,500.5")).toBe(1950050);
    expect(parseRupeesToPaise("₹ 20000")).toBe(2000000);
    expect(parseRupeesToPaise("0.1")).toBe(10);
    expect(parseRupeesToPaise("1.005")).toBeNull();
    expect(parseRupeesToPaise("-5")).toBeNull();
    expect(parseRupeesToPaise("abc")).toBeNull();
  });
  it("salary edited from ₹20,000 to ₹19,500 is stored as the actual amount", () => {
    expect(parseRupeesToPaise("19500")).toBe(1950000);
  });
});

const rows = [
  { balance_paise: 5000000, is_liquid: true, is_liability: false, archived_at: null }, // bank ₹50,000
  { balance_paise: 200000, is_liquid: true, is_liability: false, archived_at: null }, // cash ₹2,000
  { balance_paise: -1500000, is_liquid: false, is_liability: true, archived_at: null }, // card owed ₹15,000
  { balance_paise: 3000000, is_liquid: false, is_liability: false, archived_at: null }, // FD ₹30,000
];

describe("ledger calculations", () => {
  it("available balance counts only liquid accounts, never credit cards", () => {
    expect(availableBalance(rows)).toBe(5200000);
  });
  it("net worth = assets − liabilities", () => {
    expect(ledgerNetWorth(rows)).toBe(5000000 + 200000 + 3000000 - 1500000);
    expect(totalLiabilities(rows)).toBe(1500000);
  });
  it("a transfer between own accounts leaves net worth unchanged", () => {
    const after = [
      { ...rows[0]!, balance_paise: 4000000 },
      { ...rows[1]!, balance_paise: 1200000 },
      rows[2]!,
      rows[3]!,
    ];
    expect(ledgerNetWorth(after)).toBe(ledgerNetWorth(rows));
  });
  it("credit card owed amount is stored negative", () => {
    expect(openingBalanceToLedger("credit_card", 1500000)).toBe(-1500000);
    expect(openingBalanceToLedger("bank_savings", 1500000)).toBe(1500000);
  });
  it("savings rate only when income is positive; a refund reduces expense", () => {
    const income = 2000000;
    const expense = 1200000 - 100000; // ₹12,000 spent, ₹1,000 refunded
    expect(savingsRate(income, expense)).toBeCloseTo(0.45);
    expect(savingsRate(0, 5000)).toBeNull();
  });
});

describe("dates", () => {
  it("formats as DD/MM/YYYY", () => {
    expect(formatDate("2026-12-03")).toBe("03/12/2026");
  });
});
