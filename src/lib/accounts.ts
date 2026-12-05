import type { Database } from "@/integrations/supabase/types";

export type AccountType = Database["public"]["Enums"]["account_type"];

export const ACCOUNT_TYPES: { value: AccountType; label: string; liability: boolean }[] = [
  { value: "bank_savings", label: "Savings account", liability: false },
  { value: "bank_current", label: "Current account", liability: false },
  { value: "cash", label: "Cash", liability: false },
  { value: "wallet", label: "Wallet", liability: false },
  { value: "credit_card", label: "Credit card", liability: true },
  { value: "fixed_deposit", label: "Fixed deposit", liability: false },
  { value: "loan", label: "Loan", liability: true },
  { value: "investment", label: "Investment", liability: false },
  { value: "other", label: "Other", liability: false },
];

export function accountTypeLabel(t: AccountType): string {
  return ACCOUNT_TYPES.find((a) => a.value === t)?.label ?? t;
}

export function isLiabilityType(t: AccountType): boolean {
  return t === "credit_card" || t === "loan";
}

/** Liabilities are entered as a positive "amount owed" and stored as a negative balance. */
export function openingBalanceToLedger(type: AccountType, enteredPaise: number): number {
  return isLiabilityType(type) ? -enteredPaise : enteredPaise;
}
