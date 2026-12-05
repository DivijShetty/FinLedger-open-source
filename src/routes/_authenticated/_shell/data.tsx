import { createFileRoute, stripSearchParams, useNavigate } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { z } from "zod";
import { PageHeader } from "@/components/app/PageHeader";
import { Button } from "@/components/ui/button";
import { ExportPanel } from "@/components/data/ExportPanel";
import { ImportPanel } from "@/components/data/ImportPanel";
import { APP_TIMEZONE } from "@/lib/dates";
import { balancesQuery, categoriesQuery, preferencesQuery, profileQuery } from "@/lib/queries";

const searchSchema = z.object({
  tab: z.enum(["export", "import"]).default("export"),
});

type DataSearch = z.infer<typeof searchSchema>;

export const Route = createFileRoute("/_authenticated/_shell/data")({
  validateSearch: (search: Record<string, unknown>): DataSearch => searchSchema.parse(search),
  search: {
    middlewares: [stripSearchParams<DataSearch>({ tab: "export" })],
  },
  head: () => ({
    meta: [
      { title: "Data · FinLedger" },
      {
        name: "description",
        content: "Export your records as CSV, Excel or JSON, or import income and expenses.",
      },
      { property: "og:title", content: "Data · FinLedger" },
      {
        property: "og:description",
        content: "Export your records as CSV, Excel or JSON, or import income and expenses.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  loader: async ({ context }) => {
    const id = context.user.id;
    await Promise.all([
      context.queryClient.ensureQueryData(preferencesQuery(id)),
      context.queryClient.ensureQueryData(profileQuery(id)),
      context.queryClient.ensureQueryData(balancesQuery(id)),
      context.queryClient.ensureQueryData(categoriesQuery(id)),
    ]);
  },
  component: DataPage,
});

const TABS = [
  { value: "export", label: "Export" },
  { value: "import", label: "Import" },
] as const;

function DataPage() {
  const { user } = Route.useRouteContext();
  const { tab } = Route.useSearch();
  const navigate = useNavigate();
  const { data: prefs } = useSuspenseQuery(preferencesQuery(user.id));
  const tz = prefs?.timezone ?? APP_TIMEZONE;

  return (
    <>
      <PageHeader
        title="Data"
        description="Your records, portable. Exports are built in the browser; imports use the same ledger as normal entry."
      />
      <div
        role="tablist"
        aria-label="Data sections"
        className="mb-5 inline-flex rounded-lg border p-1"
      >
        {TABS.map((t) => (
          <Button
            key={t.value}
            role="tab"
            aria-selected={tab === t.value}
            size="sm"
            variant={tab === t.value ? "default" : "ghost"}
            onClick={() => navigate({ to: "/data", search: { tab: t.value }, replace: true })}
          >
            {t.label}
          </Button>
        ))}
      </div>
      {tab === "export" ? (
        <ExportPanel userId={user.id} tz={tz} />
      ) : (
        <ImportPanel userId={user.id} tz={tz} />
      )}
    </>
  );
}
