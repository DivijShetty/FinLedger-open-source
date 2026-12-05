import { createFileRoute } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/app/PageHeader";
import { InvestmentsPanel } from "@/components/planning/InvestmentsPanel";
import { APP_TIMEZONE } from "@/lib/dates";
import {
  balancesQuery,
  categoriesQuery,
  investmentOperationsQuery,
  investmentsQuery,
  investmentValuationsQuery,
  preferencesQuery,
  recurrenceRulesQuery,
} from "@/lib/queries";

export const Route = createFileRoute("/_authenticated/_shell/investments")({
  head: () => ({
    meta: [
      { title: "Investments · FinLedger" },
      {
        name: "description",
        content: "Holdings, contributions and recorded valuations in one place.",
      },
      { property: "og:title", content: "Investments · FinLedger" },
      {
        property: "og:description",
        content: "Holdings, contributions and recorded valuations in one place.",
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
      context.queryClient.ensureQueryData(investmentsQuery(id)),
      context.queryClient.ensureQueryData(investmentOperationsQuery(id)),
      context.queryClient.ensureQueryData(investmentValuationsQuery(id)),
      context.queryClient.ensureQueryData(recurrenceRulesQuery(id)),
    ]);
  },
  component: InvestmentsPage,
});

function InvestmentsPage() {
  const { user } = Route.useRouteContext();
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;
  return (
    <>
      <PageHeader title="Investments" description="Holdings and contributions you have recorded." />
      <InvestmentsPanel userId={user.id} tz={tz} />
    </>
  );
}
