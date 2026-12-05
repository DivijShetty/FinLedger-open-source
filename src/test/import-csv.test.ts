import { beforeAll, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { TXN_CSV_HEADERS } from "@/lib/exports";
import {
  EMPTY_MAPPING,
  assignImportRequestIds,
  guessMapping,
  importCounts,
  markImportDuplicates,
  parseImportDate,
  parseImportRows,
  parseImportTime,
  type ImportAccount,
  type ImportCategory,
  type ImportOptions,
} from "@/lib/importCsv";

beforeAll(() => {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
});

const accounts: ImportAccount[] = [
  { id: "a1", name: "Everyday account", archived_at: null },
  { id: "a2", name: "Old account", archived_at: "2026-01-01T00:00:00Z" },
];

const categories: ImportCategory[] = [
  { id: "c-food", name: "Food", kind: "expense", archived_at: null },
  { id: "c-salary", name: "Salary", kind: "income", archived_at: null },
  { id: "c-old", name: "Old", kind: "expense", archived_at: "2026-01-01T00:00:00Z" },
];

const options: ImportOptions = {
  dateFormat: "yyyy-mm-dd",
  defaultType: "expense",
  defaultAccountId: "",
  defaultExpenseCategoryId: "c-food",
  defaultIncomeCategoryId: "c-salary",
  timeZone: "Asia/Kolkata",
};

const mapping = {
  ...EMPTY_MAPPING,
  date: 0,
  time: 1,
  type: 2,
  amount: 3,
  account: 4,
  category: 5,
  merchant: 6,
  description: 7,
  payment_method: 8,
};

describe("date and time parsing", () => {
  it("accepts both explicit date formats and rejects impossible dates", () => {
    expect(parseImportDate("2026-12-05", "yyyy-mm-dd")).toBe("2026-12-05");
    expect(parseImportDate("2026-2-9", "yyyy-mm-dd")).toBe("2026-02-09");
    expect(parseImportDate("05/12/2026", "dd/mm/yyyy")).toBe("2026-12-05");
    expect(parseImportDate("29/02/2028", "dd/mm/yyyy")).toBe("2028-02-29");
    expect(parseImportDate("29/02/2027", "dd/mm/yyyy")).toBeNull();
    expect(parseImportDate("12/31/2026", "dd/mm/yyyy")).toBeNull();
    expect(parseImportDate("2026-13-01", "yyyy-mm-dd")).toBeNull();
  });

  it("accepts HH:mm and drops seconds", () => {
    expect(parseImportTime("09:30")).toBe("09:30");
    expect(parseImportTime("23:59:42")).toBe("23:59");
    expect(parseImportTime("24:00")).toBeNull();
    expect(parseImportTime("9:30")).toBeNull();
  });
});

describe("mapping", () => {
  it("maps the current transaction export headers including the currency column", () => {
    expect(guessMapping([...TXN_CSV_HEADERS])).toMatchObject({
      date: 1,
      time: 2,
      type: 4,
      amount: 6,
      account: 9,
      category: 11,
      merchant: 12,
      description: 13,
      payment_method: 14,
    });
  });

  it("guesses the template headers and common aliases", () => {
    const guess = guessMapping([
      "Date",
      "Time",
      "Type",
      "Amount (INR)",
      "Account name",
      "Category",
      "Payee",
      "Notes",
      "Payment mode",
    ]);
    expect(guess).toMatchObject({
      date: 0,
      time: 1,
      type: 2,
      amount: 3,
      account: 4,
      category: 5,
      merchant: 6,
      description: 7,
      payment_method: 8,
    });
  });
});

describe("row parsing", () => {
  it("parses a valid expense and applies the user timezone", () => {
    const rows = parseImportRows({
      rows: [
        ["2026-12-05", "09:30", "expense", "450.50", "Everyday account", "Food", "Shop", "", "UPI"],
      ],
      mapping,
      options,
      accounts,
      categories,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rowNumber: 2,
      status: "valid",
      type: "expense",
      amountPaise: 45050,
      accountId: "a1",
      categoryId: "c-food",
      precision: "exact",
      occurredAt: "2026-12-05T04:00:00.000Z",
      merchant: "Shop",
      paymentMethod: "UPI",
    });
  });

  it("stores a missing time as a date-only noon entry", () => {
    const rows = parseImportRows({
      rows: [["2026-12-05", "", "income", "50000", "Everyday account", "Salary", "", "", ""]],
      mapping,
      options,
      accounts,
      categories,
    });
    expect(rows[0]).toMatchObject({
      precision: "date",
      occurredAt: "2026-12-05T06:30:00.000Z",
      type: "income",
      categoryId: "c-salary",
    });
  });

  it("reports row-level errors for bad dates, amounts, accounts and categories", () => {
    const rows = parseImportRows({
      rows: [
        ["31/12/2026", "09:30", "expense", "10", "Everyday account", "Food", "", "", ""],
        ["2026-12-05", "", "expense", "-10", "Everyday account", "Food", "", "", ""],
        ["2026-12-05", "09:30", "expense", "10", "Missing", "Food", "", "", ""],
        ["2026-12-05", "09:30", "income", "10", "Everyday account", "Food", "", "", ""],
        ["2026-12-05", "09:30", "transfer", "10", "Everyday account", "Food", "", "", ""],
      ],
      mapping,
      options,
      accounts,
      categories,
    });
    expect(rows.map((r) => r.status)).toEqual([
      "invalid",
      "invalid",
      "invalid",
      "invalid",
      "invalid",
    ]);
    expect(rows[0]?.error).toContain("Date must be YYYY-MM-DD");
    expect(rows[1]?.error).toContain("Amount must be a positive value");
    expect(rows[2]?.error).toContain("was not found");
    expect(rows[3]?.error).toContain("for income entries");
    expect(rows[4]?.error).toContain("income");
  });

  it("uses defaults when optional columns are unmapped", () => {
    const bare = { ...EMPTY_MAPPING, date: 0, amount: 1 };
    const rows = parseImportRows({
      rows: [["2026-12-05", "10.00"]],
      mapping: bare,
      options: { ...options, defaultType: "income", defaultAccountId: "a1" },
      accounts,
      categories,
    });
    expect(rows[0]).toMatchObject({
      status: "valid",
      type: "income",
      accountId: "a1",
      categoryId: "c-salary",
      precision: "date",
    });
  });

  it("skips fully empty rows", () => {
    const rows = parseImportRows({
      rows: [["", "", "", "", "", "", "", "", ""]],
      mapping,
      options,
      accounts,
      categories,
    });
    expect(rows).toHaveLength(0);
  });
});

describe("duplicate detection", () => {
  const base = parseImportRows({
    rows: [
      ["2026-12-05", "09:30", "expense", "450.50", "Everyday account", "Food", "Shop", "", ""],
    ],
    mapping,
    options,
    accounts,
    categories,
  });

  it("flags a repeated row inside the file", () => {
    const rows = markImportDuplicates([...base, ...base], [], true);
    expect(rows[0]?.status).toBe("valid");
    expect(rows[1]?.status).toBe("duplicate");
    expect(rows[1]?.duplicateOf).toBe("file");
  });

  it("flags rows already posted, and can keep them when skipping is off", () => {
    const existing = [
      {
        id: "t1",
        occurred_at: base[0]!.occurredAt!,
        type: "expense",
        amount_paise: 45050,
        account_id: "a1",
        merchant: "Shop",
        description: null,
      },
    ];
    const skipped = markImportDuplicates(base, existing, true);
    expect(skipped[0]?.status).toBe("duplicate");
    expect(skipped[0]?.duplicateOf).toBe("existing");
    const kept = markImportDuplicates(base, existing, false);
    expect(kept[0]?.status).toBe("valid");
    expect(kept[0]?.duplicateOf).toBe("existing");
    expect(importCounts(kept).valid).toBe(1);
  });

  it("matches PostgREST's +00:00 instants against the client's Z form", () => {
    const row = base[0]!;
    const existing = [
      {
        id: "t2",
        occurred_at: row.occurredAt!.replace(/\.\d{3}Z$|Z$/, "+00:00"),
        type: "expense",
        amount_paise: 45050,
        account_id: "a1",
        merchant: "Shop",
        description: null,
      },
    ];
    const flagged = markImportDuplicates(base, existing, true);
    expect(flagged[0]?.status).toBe("duplicate");
    expect(flagged[0]?.duplicateOf).toBe("existing");
  });
});

describe("idempotency keys", () => {
  const rows = parseImportRows({
    rows: [
      ["2026-12-05", "09:30", "expense", "450.50", "Everyday account", "Food", "Shop", "", ""],
    ],
    mapping,
    options,
    accounts,
    categories,
  });

  it("derives the same UUID for the same user and row", async () => {
    const a = await assignImportRequestIds("user-1", rows);
    const b = await assignImportRequestIds("user-1", rows);
    expect(a[0]?.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(a[0]?.requestId).toBe(b[0]?.requestId);
  });

  it("derives a different UUID for another user or another amount", async () => {
    const a = await assignImportRequestIds("user-1", rows);
    const otherUser = await assignImportRequestIds("user-2", rows);
    expect(otherUser[0]?.requestId).not.toBe(a[0]?.requestId);

    const changed = await assignImportRequestIds("user-1", [{ ...rows[0]!, amountPaise: 45051 }]);
    expect(changed[0]?.requestId).not.toBe(a[0]?.requestId);
  });

  it("leaves invalid rows without a key", async () => {
    const invalid = parseImportRows({
      rows: [["bad", "", "expense", "10", "Everyday account", "Food", "", "", ""]],
      mapping,
      options,
      accounts,
      categories,
    });
    const out = await assignImportRequestIds("user-1", invalid);
    expect(out[0]?.requestId).toBeNull();
  });
});
