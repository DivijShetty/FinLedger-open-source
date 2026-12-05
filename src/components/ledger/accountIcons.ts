import {
  Banknote,
  Building2,
  CreditCard,
  Landmark,
  PiggyBank,
  Smartphone,
  TrendingUp,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { AccountType } from "@/lib/accounts";

export const ACCOUNT_ICONS: Record<string, LucideIcon> = {
  bank: Building2,
  wallet: Wallet,
  cash: Banknote,
  card: CreditCard,
  loan: Landmark,
  savings: PiggyBank,
  phone: Smartphone,
  invest: TrendingUp,
};

export const ACCOUNT_COLORS = [
  "teal",
  "blue",
  "violet",
  "rose",
  "orange",
  "gold",
  "green",
  "slate",
];
const LEGACY_COLORS: Record<string, string> = {
  "#0f766e": "teal",
  "#2563eb": "blue",
  "#7c3aed": "violet",
  "#db2777": "rose",
  "#ea580c": "orange",
  "#ca8a04": "gold",
  "#16a34a": "green",
  "#475569": "slate",
};
export function accountColorKey(color: string | null): string {
  return color && ACCOUNT_COLORS.includes(color) ? color : (LEGACY_COLORS[color ?? ""] ?? "slate");
}
const COLOR_CLASS: Record<string, string> = {
  teal: "bg-account-teal",
  blue: "bg-account-blue",
  violet: "bg-account-violet",
  rose: "bg-account-rose",
  orange: "bg-account-orange",
  gold: "bg-account-gold",
  green: "bg-account-green",
  slate: "bg-account-slate",
};
export function accountColorClass(color: string | null): string {
  return COLOR_CLASS[accountColorKey(color)] ?? "bg-account-slate";
}

const DEFAULT_BY_TYPE: Record<AccountType, string> = {
  bank_savings: "bank",
  bank_current: "bank",
  cash: "cash",
  wallet: "wallet",
  credit_card: "card",
  fixed_deposit: "savings",
  loan: "loan",
  investment: "invest",
  other: "wallet",
};

export function accountIcon(icon: string | null, type: AccountType): LucideIcon {
  return ACCOUNT_ICONS[icon ?? ""] ?? ACCOUNT_ICONS[DEFAULT_BY_TYPE[type]] ?? Wallet;
}
