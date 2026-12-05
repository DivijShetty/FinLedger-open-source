// Multi-sheet XLSX report using write-excel-file (MIT). Strings are written as
// text cells, never formulas, and are sanitized against spreadsheet injection.
// Integer paise are kept in their own numeric columns.

import writeXlsxFile, { type Sheet, type SheetData } from "write-excel-file/universal";
import { sanitizeSpreadsheetCell } from "@/lib/exports";

export type XlsxCell = string | number | null;
export type XlsxSheetSpec = {
  name: string;
  headers: string[];
  rows: XlsxCell[][];
  /** Optional per-column width, matching the headers order. */
  widths?: number[];
};

function safeCell(value: XlsxCell): string | number | null {
  if (value === null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return sanitizeSpreadsheetCell(value);
}

function widthFor(header: string, rows: XlsxCell[][], index: number, given?: number): number {
  if (given) return Math.min(Math.max(given, 8), 48);
  const longest = rows.reduce((max, row) => {
    const v = row[index];
    return Math.max(max, v === null || v === undefined ? 0 : String(v).length);
  }, header.length);
  return Math.min(Math.max(longest + 2, 10), 42);
}

/** Build and download a multi-sheet workbook. Sheets with no rows still keep their header. */
export async function buildXlsxBlob(sheets: XlsxSheetSpec[]): Promise<Blob> {
  const prepared = sheets.map((sheet) => {
    const data: SheetData = [
      sheet.headers.map((header) => ({
        value: sanitizeSpreadsheetCell(header),
        fontWeight: "bold" as const,
        backgroundColor: "#EEF2F1",
      })),
      ...sheet.rows.map((row) => row.map((cell) => safeCell(cell))),
    ];
    return {
      data,
      sheet: sheet.name.slice(0, 31),
      columns: sheet.headers.map((header, i) => ({
        width: widthFor(header, sheet.rows, i, sheet.widths?.[i]),
      })),
      stickyRowsCount: 1,
    } as Sheet<Blob>;
  });
  return writeXlsxFile(prepared).toBlob();
}
