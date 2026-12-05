import { describe, expect, it } from "vitest";
import {
  TXN_CSV_HEADERS,
  composeJsonExport,
  paiseToDecimal,
  parseCsvText,
  sanitizeSpreadsheetCell,
  toCsv,
  transactionCsvRows,
  type ExportTxn,
} from "@/lib/exports";

function exportTxn(over: Partial<ExportTxn> & { id: string }): ExportTxn {
  return {
    type: "expense",
    status: "posted",
    occurred_at: "2026-12-01T05:00:00Z",
    time_precision: "exact",
    merchant: null,
    description: null,
    payment_method: null,
    tags: [],
    refund_of_id: null,
    source: "manual",
    created_at: "2026-12-01T05:00:00Z",
    category_id: null,
    categories: null,
    transaction_entries: [{ account_id: "a1", amount_paise: -12550 }],
    ...over,
  };
}

describe("spreadsheet safety", () => {
  it("neutralises every formula-leading character", () => {
    for (const value of ["=SUM(A1)", "+1", "-1", "@cmd", "\tvalue", "\rvalue"]) {
      expect(sanitizeSpreadsheetCell(value).startsWith("'")).toBe(true);
    }
    expect(sanitizeSpreadsheetCell("Groceries")).toBe("Groceries");
    expect(sanitizeSpreadsheetCell("₹450")).toBe("₹450");
  });

  it("formats paise without floating point", () => {
    expect(paiseToDecimal(12550)).toBe("125.50");
    expect(paiseToDecimal(5)).toBe("0.05");
    expect(paiseToDecimal(-1234)).toBe("-12.34");
    expect(paiseToDecimal(100)).toBe("1.00");
  });

  it("quotes CSV fields and keeps numbers exact", () => {
    const csv = toCsv(["A", "B", "C"], [["x,y", 'say "hi"', 100]]);
    expect(csv).toBe('A,B,C\r\n"x,y","say ""hi""",100');
  });
});

describe("transaction CSV export", () => {
  const accounts = new Map([
    ["a1", "Everyday account"],
    ["a2", "Savings"],
  ]);

  it("names both sides of a transfer and formats local date and time", () => {
    const rows = transactionCsvRows(
      [
        exportTxn({
          id: "t1",
          type: "transfer",
          transaction_entries: [
            { account_id: "a1", amount_paise: -100000 },
            { account_id: "a2", amount_paise: 100000 },
          ],
        }),
      ],
      accounts,
      "Asia/Kolkata",
    );
    const row = rows[0]!;
    expect(row[TXN_CSV_HEADERS.indexOf("Date")]).toBe("2026-12-01");
    expect(row[TXN_CSV_HEADERS.indexOf("Time")]).toBe("10:30");
    expect(row[TXN_CSV_HEADERS.indexOf("Account")]).toBe("Everyday account");
    expect(row[TXN_CSV_HEADERS.indexOf("To account")]).toBe("Savings");
    expect(row[TXN_CSV_HEADERS.indexOf("Amount (paise)")]).toBe(100000);
    expect(row[TXN_CSV_HEADERS.indexOf("Amount")]).toBe("1000.00");
    expect(row[TXN_CSV_HEADERS.indexOf("Currency")]).toBe("INR");
  });

  it("records the chosen currency code without converting the amount", () => {
    const rows = transactionCsvRows(
      [exportTxn({ id: "t3", type: "expense" })],
      accounts,
      "Asia/Kolkata",
      "USD",
    );
    const row = rows[0]!;
    expect(row[TXN_CSV_HEADERS.indexOf("Currency")]).toBe("USD");
    expect(row[TXN_CSV_HEADERS.indexOf("Amount")]).toBe("125.50");
    expect(row[TXN_CSV_HEADERS.indexOf("Amount (paise)")]).toBe(12550);
  });

  it("keeps a single-entry expense exact and neutralises hostile merchant text", () => {
    const rows = transactionCsvRows(
      [exportTxn({ id: "t2", merchant: '=HYPERLINK("http://x")' })],
      accounts,
      "Asia/Kolkata",
    );
    const row = rows[0]!;
    expect(row[TXN_CSV_HEADERS.indexOf("Amount (paise)")]).toBe(12550);
    // Rows stay raw for XLSX (written as text cells); CSV serialization adds
    // the apostrophe so Excel never evaluates the merchant as a formula.
    expect(row[TXN_CSV_HEADERS.indexOf("Merchant / payee")]).toBe('=HYPERLINK("http://x")');
    const csv = toCsv(TXN_CSV_HEADERS, rows);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).not.toMatch(/(^|[,"\r\n])=HYPERLINK/);
    expect(row[TXN_CSV_HEADERS.indexOf("Account")]).toBe("Everyday account");
    expect(row[TXN_CSV_HEADERS.indexOf("To account")]).toBe("");
  });
});

describe("JSON export envelope", () => {
  it("includes metadata, counts and only the supplied user tables", () => {
    const envelope = composeJsonExport({
      userId: "u1",
      profile: { id: "u1", display_name: "Owner", email: "owner@example.com" },
      prefs: { currency: "INR", timezone: "Asia/Kolkata", date_format: "DD/MM/YYYY" },
      tables: {
        transactions: [{ id: "t1", type: "expense" }],
        accounts: [],
      },
      now: new Date("2026-12-05T12:00:00Z"),
    });
    expect(envelope["format"]).toBe("finledger-json-export");
    expect(envelope["version"]).toBe(1);
    expect(envelope["generated_at"]).toBe("2026-12-05T12:00:00.000Z");
    expect(envelope["user"]).toEqual({
      id: "u1",
      display_name: "Owner",
      email: "owner@example.com",
    });
    expect(envelope["preferences"]).toEqual({
      currency: "INR",
      timezone: "Asia/Kolkata",
      date_format: "DD/MM/YYYY",
    });
    expect(envelope["counts"]).toEqual({ transactions: 1, accounts: 0 });
    expect(Object.keys(envelope)).not.toContain("token");
    expect(String(envelope["note"])).toContain("not a database recovery backup");
  });
});

describe("parseCsvText", () => {
  it("ignores empty trailing lines so the row count matches data rows", () => {
    const parsed = parseCsvText("Date,Amount\r\n2026-12-01,10\r\n2026-12-02,20\r\n");
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0]).toEqual(["Date", "Amount"]);
    expect(parsed.errors).toEqual([]);
  });

  it("keeps rows whose fields are all empty strings", () => {
    const parsed = parseCsvText('Date,Amount\r\n"",""\r\n');
    expect(parsed.rows).toHaveLength(2);
  });
});
