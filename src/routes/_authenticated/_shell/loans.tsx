import { createFileRoute } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/app/PageHeader";
import { LoansPanel } from "@/components/planning/LoansPanel";
import { APP_TIMEZONE } from "@/lib/dates";
import {
  balancesQuery,
  categoriesQuery,
  loanRepaymentsQuery,
  loansQuery,
  preferencesQuery,
  recurrenceRulesQuery,
  upcomingQuery,
} from "@/lib/queries";

export const Route = createFileRoute("/_authenticated/_shell/loans")({
  head: () => ({
    meta: [
      { title: "Loans · FinLedger" },
      {
        name: "description",
        content: "Loans, repayment plans and verified balances tracked against your ledger.",
      },
      { property: "og:title", content: "Loans · FinLedger" },
      {
        property: "og:description",
        content: "Loans, repayment plans and verified balances tracked against your ledger.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: async ({ context }) => {
    const id = context.user.id;
    await Promise.all([
      context.queryClient.ensureQueryData(preferencesQuery(id)),
      context.queryClient.ensureQueryData(balancesQuery(id)),
      context.queryClient.ensureQueryData(categoriesQuery(id)),
      context.queryClient.ensureQueryData(loansQuery(id)),
      context.queryClient.ensureQueryData(loanRepaymentsQuery(id)),
      context.queryClient.ensureQueryData(recurrenceRulesQuery(id)),
      context.queryClient.ensureQueryData(upcomingQuery(id)),
    ]);
  },
  component: LoansPage,
});

function LoansPage() {
  const { user } = Route.useRouteContext();
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;
  return (
    <>
      <PageHeader title="Loans" description="What you owe and what is due next." />
      <LoansPanel userId={user.id} tz={tz} />
    </>
  );
}
