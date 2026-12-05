import {
  ArrowLeftRight,
  BarChart3,
  LayoutDashboard,
  PiggyBank,
  Settings,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  to: "/dashboard" | "/transactions" | "/accounts" | "/planning" | "/reports" | "/settings";
  label: string;
  icon: LucideIcon;
};

// Only shipped modules are navigable. Planned modules return to the nav when
// their pages are functional.
export const NAV_ITEMS: NavItem[] = [
  { to: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { to: "/transactions", label: "Transactions", icon: ArrowLeftRight },
  { to: "/accounts", label: "Accounts", icon: Wallet },
  { to: "/planning", label: "Planning", icon: PiggyBank },
  { to: "/reports", label: "Reports", icon: BarChart3 },
  { to: "/settings", label: "Settings", icon: Settings },
];

export const MOBILE_PRIMARY: NavItem["to"][] = ["/dashboard", "/transactions", "/accounts"];
