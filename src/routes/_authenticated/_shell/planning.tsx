import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { z } from "zod";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { BudgetsPanel } from "@/components/planning/BudgetsPanel";
import { GoalsPanel } from "@/components/planning/GoalsPanel";
import { InvestmentsPanel } from "@/components/planning/InvestmentsPanel";
import { LoansPanel } from "@/components/planning/LoansPanel";
import { APP_TIMEZONE, currentMonthISO } from "@/lib/dates";
import {
  balancesQuery,
  budgetsQuery,
  categoriesQuery,
  earmarkableQuery,
  goalAllocationsQuery,
  investmentOperationsQuery,
  investmentsQuery,
  investmentValuationsQuery,
  loanRepaymentsQuery,
  loansQuery,
  preferencesQuery,
  recurrenceRulesQuery,
  savingsGoalsQuery,
  upcomingQuery,
} from "@/lib/queries";

const searchSchema = z.object({
  tab: z.enum(["budgets", "loans", "investments", "goals"]).default("budgets"),
});

const TAB_VALUES = new Set(["budgets", "loans", "investments", "goals"]);

export const Route = createFileRoute("/_authenticated/_shell/planning")({
  validateSearch: (search) =>
    searchSchema.parse({
      tab:
        typeof search["tab"] === "string" && TAB_VALUES.has(search["tab"])
          ? search["tab"]
          : "budgets",
    }),
  head: () => ({
    meta: [
      { title: "Planning · FinLedger" },
      {
        name: "description",
        content: "Budgets, loans, investments and savings goals, reconciled against your ledger.",
      },
      { property: "og:title", content: "Planning · FinLedger" },
      {
        property: "og:description",
        content: "Budgets, loans, investments and savings goals, reconciled against your ledger.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: async ({ context }) => {
    const id = context.user.id;
    const prefs = await context.queryClient.ensureQueryData(preferencesQuery(id));
    const tz = prefs?.timezone ?? APP_TIMEZONE;
    await Promise.all([
      context.queryClient.ensureQueryData(balancesQuery(id)),
      context.queryClient.ensureQueryData(categoriesQuery(id)),
      context.queryClient.ensureQueryData(budgetsQuery(id, currentMonthISO(new Date(), tz))),
      context.queryClient.ensureQueryData(loansQuery(id)),
      context.queryClient.ensureQueryData(loanRepaymentsQuery(id)),
      context.queryClient.ensureQueryData(recurrenceRulesQuery(id)),
      context.queryClient.ensureQueryData(upcomingQuery(id)),
      context.queryClient.ensureQueryData(investmentsQuery(id)),
      context.queryClient.ensureQueryData(investmentOperationsQuery(id)),
      context.queryClient.ensureQueryData(investmentValuationsQuery(id)),
      context.queryClient.ensureQueryData(savingsGoalsQuery(id)),
      context.queryClient.ensureQueryData(goalAllocationsQuery(id)),
      context.queryClient.ensureQueryData(earmarkableQuery(id)),
    ]);
  },
  component: PlanningPage,
});

const TABS = [
  { value: "budgets", label: "Budgets" },
  { value: "loans", label: "Loans" },
  { value: "investments", label: "Investments" },
  { value: "goals", label: "Goals" },
] as const;

function PlanningPage() {
  const { user } = Route.useRouteContext();
  const { tab } = Route.useSearch();
  const navigate = useNavigate();
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;

  return (
    <>
      <PageHeader
        title="Planning"
        description="Budgets, loans, investments and savings goals, reconciled against your ledger."
      />
      <div
        role="tablist"
        aria-label="Planning sections"
        className="mb-5 inline-flex rounded-lg border p-1"
      >
        {TABS.map((t) => (
          <Button
            key={t.value}
            role="tab"
            aria-selected={tab === t.value}
            size="sm"
            variant={tab === t.value ? "default" : "ghost"}
            onClick={() => navigate({ to: "/planning", search: { tab: t.value }, replace: true })}
          >
            {t.label}
          </Button>
        ))}
      </div>
      {tab === "budgets" ? (
        <BudgetsPanel userId={user.id} tz={tz} />
      ) : tab === "loans" ? (
        <LoansPanel userId={user.id} tz={tz} />
      ) : tab === "investments" ? (
        <InvestmentsPanel userId={user.id} tz={tz} />
      ) : (
        <GoalsPanel userId={user.id} tz={tz} />
      )}
    </>
  );
}
