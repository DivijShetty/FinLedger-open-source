import { createContext, useContext } from "react";
import type { TxnRow } from "@/lib/queries";

export type LedgerSheetApi = {
  openQuickAdd: () => void;
  openEdit: (txn: TxnRow) => void;
  openRefund: (expense: TxnRow) => void;
};
export const LedgerSheetContext = createContext<LedgerSheetApi>({
  openQuickAdd: () => {},
  openEdit: () => {},
  openRefund: () => {},
});
export const useLedgerSheet = () => useContext(LedgerSheetContext);
