import type { RecurrenceRule, RecurringUpcoming } from "@/lib/queries";
import { formatDate } from "@/lib/dates";

export const FREQUENCY_OPTIONS = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
] as const;

export function frequencyLabel(frequency: string, interval = 1): string {
  const unit =
    { daily: "day", weekly: "week", monthly: "month", quarterly: "quarter", yearly: "year" }[
      frequency
    ] ?? "period";
  return interval === 1 ? `Every ${unit}` : `Every ${interval} ${unit}s`;
}

const UNIT: Record<string, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

/** One-line schedule description for a rule. */
export function scheduleSummary(rule: RecurrenceRule): string {
  let text: string;
  if (rule.interval_count === 1) text = UNIT[rule.frequency] ?? rule.frequency;
  else text = `Every ${rule.interval_count} ${rule.frequency.replace(/ly$/, "s")}`;
  if (["monthly", "quarterly", "yearly"].includes(rule.frequency) && rule.anchor_day)
    text += ` on day ${rule.anchor_day}`;
  text += ` at ${rule.local_time.slice(0, 5)}`;
  if (rule.end_date) text += `, until ${formatDate(rule.end_date, rule.timezone)}`;
  return text;
}

export function isDue(dueAt: string, now = new Date()): boolean {
  return new Date(dueAt).getTime() < now.getTime();
}

export function isSipOccurrence(row: RecurringUpcoming): boolean {
  return row.investment_id !== null;
}

export function occurrenceTitle(row: RecurringUpcoming): string {
  if (isSipOccurrence(row)) return `SIP — ${row.investment_name ?? "Investment"}`;
  return (
    row.merchant ||
    row.category_name ||
    (row.type === "income" ? "Scheduled income" : "Scheduled expense")
  );
}

/** Earliest upcoming scheduled date per rule. */
export function nextDateByRule(rows: RecurringUpcoming[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const r of rows) {
    if (r.status !== "upcoming") continue;
    const d = r.scheduled_date ?? r.local_date;
    const seen = map.get(r.rule_id);
    if (!seen || d < seen) map.set(r.rule_id, d);
  }
  return map;
}

/**
 * True only when the database predates the F04 recurrence migration. That is a
 * supported compatibility fallback; any other sync failure must stay visible.
 */
export function isMissingRecurrenceBackend(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return (
    code === "PGRST202" || // function missing from the PostgREST schema cache
    code === "PGRST205" || // relation missing from the schema cache
    code === "42883" || // undefined_function
    code === "42P01" // undefined_table
  );
}
