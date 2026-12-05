import {
  ArrowLeftRight,
  BarChart3,
  CreditCard,
  Home,
  PieChart,
  Settings,
  TrendingUp,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  to:
    | "/dashboard"
    | "/transactions"
    | "/accounts"
    | "/planning"
    | "/loans"
    | "/investments"
    | "/reports"
    | "/settings";
  label: string;
  icon: LucideIcon;
};

export const NAV_ITEMS: NavItem[] = [
  { to: "/dashboard", label: "Home", icon: Home },
  { to: "/transactions", label: "Transactions", icon: ArrowLeftRight },
  { to: "/accounts", label: "Accounts", icon: Wallet },
  { to: "/planning", label: "Planning", icon: PieChart },
  { to: "/loans", label: "Loans", icon: CreditCard },
  { to: "/investments", label: "Investments", icon: TrendingUp },
  { to: "/settings", label: "Settings", icon: Settings },
];

/** Reports stays reachable without taking a primary navigation slot. */
export const SECONDARY_ITEMS: NavItem[] = [{ to: "/reports", label: "Reports", icon: BarChart3 }];

export const MOBILE_PRIMARY: NavItem["to"][] = ["/dashboard", "/transactions", "/accounts"];
