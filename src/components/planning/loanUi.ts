import type { useQueryClient } from "@tanstack/react-query";
import { LEDGER_KEYS } from "@/lib/queries";

/** Every query key a loan or budget mutation can change. */
export function invalidatePlanning(qc: ReturnType<typeof useQueryClient>) {
  LEDGER_KEYS.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
}

/** Integer paise as an editable rupee string ("150050" → "1500.50"). */
export function paiseInput(paise: number | null): string {
  if (paise === null) return "";
  const rupees = Math.floor(paise / 100);
  const fraction = paise % 100;
  return fraction === 0 ? String(rupees) : `${rupees}.${String(fraction).padStart(2, "0")}`;
}
