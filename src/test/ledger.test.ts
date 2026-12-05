import { describe, expect, it } from "vitest";
import {
  buildEntries,
  displayAmount,
  monthlySummary,
  refundRemaining,
  isDefinitiveError,
  spendingByCategory,
} from "@/lib/ledger";
import {
  availableBalance,
  ledgerNetWorth,
  parseRupeesToPaise,
  totalLiabilities,
} from "@/lib/money";
import { monthRange, periodRange, zonedParts, zonedToISO } from "@/lib/dates";
import { isMissingRecurrenceBackend } from "@/lib/recurrence";

const posted = (type: string, ...amounts: number[]) => ({
  type,
  status: "posted",
  entries: amounts.map((a) => ({ amount_paise: a })),
});

describe("monthly calculations", () => {
  it("excludes opening balances from income", () => {
    const s = monthlySummary([posted("opening_balance", 1066840), posted("income", 2000000)]);
    expect(s.income).toBe(2000000);
  });
  it("salary edited from ₹20,000 to ₹19,500 counts only the edited amount", () => {
    expect(monthlySummary([posted("income", 1950000)]).income).toBe(1950000);
  });
  it("voided expenses do not count", () => {
    const s = monthlySummary([
      posted("expense", -50000),
      { ...posted("expense", -30000), status: "void" },
    ]);
    expect(s.spending).toBe(50000);
  });
  it("partial and full refunds reduce spending", () => {
    expect(monthlySummary([posted("expense", -100000), posted("refund", 40000)]).spending).toBe(
      60000,
    );
    expect(monthlySummary([posted("expense", -100000), posted("refund", 100000)]).spending).toBe(0);
  });
  it("a refund received in a later month reduces that month's spending only", () => {
    expect(monthlySummary([posted("refund", 40000)]).spending).toBe(-40000);
  });
  it("transfers and adjustments are neutral", () => {
    const s = monthlySummary([
      posted("transfer", -500000, 500000),
      posted("adjustment", 1234),
      posted("income", 100),
    ]);
    expect(s).toMatchObject({ income: 100, spending: 0, savings: 100 });
  });
  it("savings rate = savings ÷ income × 100, unavailable without income", () => {
    expect(
      monthlySummary([posted("income", 2000000), posted("expense", -1500000)]).savingsRatePct,
    ).toBe(25);
    expect(monthlySummary([posted("expense", -1500000)]).savingsRatePct).toBeNull();
  });
  it("uses exact paise", () => {
    const s = monthlySummary([posted("income", 10), posted("income", 20), posted("expense", -30)]);
    expect(s.savings).toBe(0);
    expect(Number(parseRupeesToPaise("0.1")) + Number(parseRupeesToPaise("0.2"))).toBe(30);
  });
});

describe("entries", () => {
  it("builds signed entries per type", () => {
    expect(buildEntries("expense", 500, "a")).toEqual([{ account_id: "a", amount_paise: -500 }]);
    expect(buildEntries("refund", 500, "a")).toEqual([{ account_id: "a", amount_paise: 500 }]);
    const t = buildEntries("transfer", 500, "a", "b");
    expect(t.reduce((s, e) => s + e.amount_paise, 0)).toBe(0);
  });
  it("rejects invalid amounts and same-account transfers", () => {
    expect(() => buildEntries("expense", 0, "a")).toThrow();
    expect(() => buildEntries("expense", 1.5, "a")).toThrow();
    expect(() => buildEntries("transfer", 100, "a", "a")).toThrow();
  });
  it("shows a transfer as one amount", () => {
    expect(displayAmount("transfer", [{ amount_paise: -500 }, { amount_paise: 500 }])).toBe(500);
  });
  it("remaining refundable never goes negative", () => {
    expect(refundRemaining(1000, 400)).toBe(600);
    expect(refundRemaining(1000, 1200)).toBe(0);
  });
});

describe("balances", () => {
  const rows = [
    { balance_paise: 1066840, is_liquid: true, is_liability: false, archived_at: null },
    { balance_paise: -250000, is_liquid: false, is_liability: true, archived_at: null },
    {
      balance_paise: 50000,
      is_liquid: true,
      is_liability: false,
      archived_at: "2026-12-01T00:00:00Z",
    },
  ];
  it("credit card is a liability shown as amount owed", () => {
    expect(totalLiabilities(rows)).toBe(250000);
  });
  it("archived accounts still count", () => {
    expect(availableBalance(rows)).toBe(1116840);
    expect(ledgerNetWorth(rows)).toBe(866840);
  });
});

describe("timezone month boundaries", () => {
  it("31 Dec 20:00 UTC is already January in IST", () => {
    const r = monthRange(new Date("2026-12-31T20:00:00Z"));
    expect(r.start).toBe("2026-12-31T18:30:00.000Z");
    expect(r.end).toBe("2027-01-31T18:30:00.000Z");
  });
  it("1 Dec 18:00 UTC is still December", () => {
    expect(monthRange(new Date("2026-11-30T18:00:00Z")).start).toBe("2026-10-31T18:30:00.000Z");
  });
  it("applies the requested zone's DST offset for month boundaries", () => {
    // 2026-04-01T03:00Z is 31 Mar 23:00 in New York (EDT, UTC-4).
    const r = monthRange(new Date("2026-04-01T03:00:00Z"), "America/New_York");
    expect(r.start).toBe("2026-03-01T05:00:00.000Z");
    expect(r.end).toBe("2026-04-01T04:00:00.000Z");
  });
});

describe("wall-clock conversion", () => {
  it("converts zoned date and time with standard and daylight offsets", () => {
    expect(zonedToISO("2026-01-15", "12:00", "America/New_York")).toBe("2026-01-15T17:00:00.000Z");
    expect(zonedToISO("2026-07-04", "12:00", "America/New_York")).toBe("2026-07-04T16:00:00.000Z");
  });
  it("round-trips an instant back to its zoned parts", () => {
    expect(zonedParts("2026-12-31T18:45:00Z")).toEqual({
      date: "2027-01-01",
      time: "00:15",
    });
  });
});

describe("request retry classification", () => {
  it("network failures keep the request id; server rejections renew it", () => {
    expect(isDefinitiveError({ code: "", message: "TypeError: Failed to fetch" })).toBe(false);
    expect(isDefinitiveError({ code: "P0001", message: "Refunds exceed" })).toBe(true);
  });
});

describe("category spending", () => {
  const row = (type: string, amount: number, category_id: string | null, status = "posted") => ({
    type,
    status,
    category_id,
    entries: [{ amount_paise: amount }],
  });
  it("nets refunds against their category and ignores income, transfers and voids", () => {
    const totals = spendingByCategory([
      row("expense", -100000, "food"),
      row("refund", 40000, "food"),
      row("expense", -50000, "transport"),
      row("expense", -99000, "shopping", "void"),
      row("income", 900000, null),
      row("transfer", -5000, null),
    ]);
    expect(totals.get("food")).toBe(60000);
    expect(totals.get("transport")).toBe(50000);
    expect(totals.has("shopping")).toBe(false);
    expect(totals.has("")).toBe(false);
  });
  it("keeps uncategorised spending under the empty key", () => {
    const totals = spendingByCategory([row("expense", -2500, null)]);
    expect(totals.get("")).toBe(2500);
  });
});

describe("dashboard periods", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  it("this month is the IST calendar month", () => {
    const r = periodRange("this-month", now);
    expect(r.start).toBe("2026-11-30T18:30:00.000Z");
    expect(r.end).toBe("2026-12-31T18:30:00.000Z");
    expect(r.label).toBe("December 2026");
  });
  it("last month crosses the turn of the year correctly", () => {
    const jan = periodRange("last-month", new Date("2027-01-15T10:00:00Z"));
    expect(jan.start).toBe("2026-11-30T18:30:00.000Z");
    expect(jan.end).toBe("2026-12-31T18:30:00.000Z");
    expect(jan.label).toBe("December 2026");
  });
  it("last 3 months spans three calendar months", () => {
    const r = periodRange("last-3-months", now);
    expect(r.start).toBe("2026-09-30T18:30:00.000Z");
    expect(r.end).toBe("2026-12-31T18:30:00.000Z");
  });
  it("this year starts on 1 January in the user's timezone", () => {
    const r = periodRange("this-year", now);
    expect(r.start).toBe("2025-12-31T18:30:00.000Z");
    expect(r.end).toBe("2026-12-31T18:30:00.000Z");
  });
  it("uses the requested zone's DST offsets", () => {
    const r = periodRange("this-month", new Date("2026-04-15T12:00:00Z"), "America/New_York");
    expect(r.start).toBe("2026-04-01T04:00:00.000Z");
    expect(r.end).toBe("2026-05-01T04:00:00.000Z");
  });
});

describe("recurrence backend detection", () => {
  it("treats only a genuinely missing backend as the older-schema fallback", () => {
    expect(isMissingRecurrenceBackend({ code: "PGRST202" })).toBe(true);
    expect(isMissingRecurrenceBackend({ code: "42P01" })).toBe(true);
    expect(isMissingRecurrenceBackend({ code: "PGRST301", message: "JWT expired" })).toBe(false);
    expect(isMissingRecurrenceBackend({ code: "P0001", message: "denied" })).toBe(false);
    expect(isMissingRecurrenceBackend(new TypeError("Failed to fetch"))).toBe(false);
  });
});
