import { afterEach, describe, expect, it } from "vitest";
import {
  CURRENCIES,
  activeCurrency,
  availableBalance,
  currencyName,
  formatPaise,
  isCurrency,
  ledgerNetWorth,
  parseRupeesToPaise,
  savingsRate,
  setDisplayCurrency,
  totalLiabilities,
} from "@/lib/money";
import { openingBalanceToLedger } from "@/lib/accounts";
import { APP_TIMEZONE, formatDate, formatTime } from "@/lib/dates";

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

describe("currency preference", () => {
  afterEach(() => setDisplayCurrency("INR"));

  it("relabels the same integer amount without converting it", () => {
    expect(formatPaise(1000050, "INR")).toBe("₹10,000.50");
    expect(formatPaise(1000050, "USD")).toBe("$10,000.50");
    expect(formatPaise(1000050, "EUR")).toBe("€10,000.50");
    expect(formatPaise(-1000050, "USD")).toBe("−$10,000.50");
  });

  it("applies the active currency until it is changed again", () => {
    expect(activeCurrency()).toBe("INR");
    setDisplayCurrency("USD");
    expect(formatPaise(1000050)).toBe("$10,000.50");
    setDisplayCurrency("INR");
    expect(formatPaise(1000050)).toBe("₹10,000.50");
  });

  it("accepts only supported two-decimal ISO codes", () => {
    expect(CURRENCIES).toContain("INR");
    expect(isCurrency("USD")).toBe(true);
    expect(isCurrency("JPY")).toBe(false);
    expect(isCurrency("KWD")).toBe(false);
    expect(isCurrency("XYZ")).toBe(false);
    expect(isCurrency(undefined)).toBe(false);
    setDisplayCurrency("XYZ");
    expect(activeCurrency()).toBe("INR");
  });

  it("falls back to INR when formatting an unsupported code", () => {
    expect(formatPaise(1000050, "XYZ")).toBe("₹10,000.50");
  });

  it("names currencies for the picker", () => {
    expect(currencyName("USD")).toBe("US Dollar");
    expect(currencyName("INR")).toBe("Indian Rupee");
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
  it("defaults to DD/MM/YYYY", () => {
    expect(formatDate("2026-12-03")).toBe("03/12/2026");
  });
  it("formats a date in each supported format without ambiguity", () => {
    expect(formatDate("2026-12-03", APP_TIMEZONE, "DD/MM/YYYY")).toBe("03/12/2026");
    expect(formatDate("2026-12-03", APP_TIMEZONE, "MM/DD/YYYY")).toBe("12/03/2026");
    expect(formatDate("2026-12-03", APP_TIMEZONE, "YYYY-MM-DD")).toBe("2026-12-03");
    expect(formatDate("2026-12-03", APP_TIMEZONE, "DD MMM YYYY")).toBe("03 Dec 2026");
  });
  it("converts an instant to the chosen calendar date in the chosen zone", () => {
    // 2026-12-02T20:00Z is 03 Dec 01:30 in Kolkata (+05:30).
    const instant = "2026-12-02T20:00:00.000Z";
    expect(formatDate(instant, "Asia/Kolkata", "DD/MM/YYYY")).toBe("03/12/2026");
    expect(formatDate(instant, "UTC", "DD/MM/YYYY")).toBe("02/12/2026");
  });
  it("formats time as 12-hour or 24-hour", () => {
    const instant = "2026-12-03T10:15:00.000Z"; // 15:45 in Kolkata
    expect(formatTime(instant, APP_TIMEZONE, "12h")).toBe("3:45 pm");
    expect(formatTime(instant, APP_TIMEZONE, "24h")).toBe("15:45");
  });
});
