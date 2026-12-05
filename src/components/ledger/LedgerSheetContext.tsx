import { createContext, useContext } from "react";
import type { TxnRow } from "@/lib/queries";

export type QuickAddPreset = {
  type?: "expense" | "income";
  repeatMonthly?: boolean;
  categoryHint?: string;
};

export type LedgerSheetApi = {
  openQuickAdd: (preset?: QuickAddPreset) => void;
  openEdit: (txn: TxnRow) => void;
  openRefund: (expense: TxnRow) => void;
};
export const LedgerSheetContext = createContext<LedgerSheetApi>({
  openQuickAdd: () => {},
  openEdit: () => {},
  openRefund: () => {},
});
export const useLedgerSheet = () => useContext(LedgerSheetContext);
