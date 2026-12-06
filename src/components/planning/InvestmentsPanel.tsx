import { useMemo, useState } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate, todayISO } from "@/lib/dates";
import { formatPaise } from "@/lib/money";
import { derivePortfolio, investmentKindLabel, type Holding } from "@/lib/investments";
import {
  balancesQuery,
  investmentOperationsQuery,
  investmentsQuery,
  investmentValuationsQuery,
  recurrenceRulesQuery,
  upcomingQuery,
} from "@/lib/queries";
import { AddHoldingDialog } from "./InvestmentForms";
import { InvestmentSheet } from "./InvestmentSheet";

const PIE_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

type BalanceInfo = { account_id: string; name: string; balance_paise: number };

function SummaryCard({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

export function InvestmentsPanel({ userId, tz }: { userId: string; tz: string }) {
  const { data: holdings } = useSuspenseQuery(investmentsQuery(userId));
  const { data: operations } = useSuspenseQuery(investmentOperationsQuery(userId));
  const { data: valuations } = useSuspenseQuery(investmentValuationsQuery(userId));
  const { data: balances } = useSuspenseQuery(balancesQuery(userId));
  const { data: rules } = useSuspenseQuery(recurrenceRulesQuery(userId));
  const { data: upcoming } = useSuspenseQuery(upcomingQuery(userId));
  const [adding, setAdding] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const today = useMemo(() => todayISO(new Date(), tz), [tz]);
  const portfolio = useMemo(
    () =>
      derivePortfolio(
        holdings as Holding[],
        operations,
        valuations,
        balances as BalanceInfo[],
        today,
      ),
    [holdings, operations, valuations, balances, today],
  );

  const open = portfolio.holdings.filter((d) => d.holding.status === "active");
  const finished = portfolio.holdings.filter((d) => d.holding.status !== "active");
  const ordered = [...open, ...finished];
  const selected = portfolio.holdings.find((d) => d.holding.id === selectedId) ?? null;
  const rule = selected
    ? (rules.find((r) => r.investment_id === selected.holding.id && r.status !== "ended") ??
      rules.find((r) => r.investment_id === selected.holding.id) ??
      null)
    : null;
  const t = portfolio.totals;
  const valuedNote = `${t.valuedCount} valued${
    t.missingCount > 0 ? `, ${t.missingCount} without a value` : ""
  }${t.staleCount > 0 ? `, ${t.staleCount} stale` : ""}`;
  const pie = portfolio.byKind.filter((k) => k.valuePaise > 0);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Values here are recorded manually. Nothing is fetched from markets and nothing is
          estimated.
        </p>
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Add holding
        </Button>
      </div>

      {holdings.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center">
          <p className="text-sm font-medium">No investments tracked yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            Add a mutual fund, stock, FD or other asset. Contributions move money out of your bank
            into the holding — they are not spending, and they never reduce your net worth.
          </p>
          <Button className="mt-3" variant="outline" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add your first holding
          </Button>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Portfolio summary">
            <SummaryCard
              label="Tracked value"
              value={formatPaise(t.trackedPaise)}
              note={valuedNote}
            />
            <SummaryCard
              label="Invested"
              value={formatPaise(t.investedPaise)}
              note="Contributions to open and closed holdings"
            />
            <SummaryCard
              label="Unrealized"
              value={formatPaise(t.unrealizedPaise)}
              note={
                t.unrecordedCostCount > 0
                  ? `${t.unrecordedCostCount} without recorded cost`
                  : "Value minus cost basis"
              }
            />
            <SummaryCard
              label="Realized"
              value={formatPaise(t.realizedPaise)}
              note="Proceeds minus cost released"
            />
          </div>

          {pie.length > 0 && (
            <section className="mt-6 rounded-lg border bg-card p-4" aria-label="Allocation">
              <p className="text-sm font-medium">Allocation by type</p>
              <div className="mt-2 grid items-center gap-4 sm:grid-cols-[minmax(0,220px)_1fr]">
                <div className="h-44">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={pie}
                        dataKey="valuePaise"
                        nameKey="label"
                        innerRadius={45}
                        outerRadius={75}
                        paddingAngle={2}
                        isAnimationActive={false}
                      >
                        {pie.map((k, i) => (
                          <Cell key={k.kind} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(value) => formatPaise(Number(value))}
                        contentStyle={{ fontSize: 12 }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <ul className="space-y-1.5">
                  {pie.map((k, i) => (
                    <li key={k.kind} className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ background: PIE_COLORS[i % PIE_COLORS.length] }}
                        />
                        <span className="truncate">{k.label}</span>
                      </span>
                      <span className="tabular-nums text-muted-foreground">
                        {formatPaise(k.valuePaise)} · {k.pct.toFixed(0)}%
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Holdings without a value use their recorded capital in this split.
              </p>
            </section>
          )}

          <ul className="mt-6 divide-y rounded-lg border bg-card" aria-label="Holdings">
            {ordered.map((d) => {
              const h = d.holding;
              const valueLabel =
                d.valueSource === "none"
                  ? `${formatPaise(d.trackedPaise)} recorded`
                  : formatPaise(d.currentValuePaise ?? 0);
              return (
                <li key={h.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(h.id)}
                    className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-3 text-left hover:bg-muted/50"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {h.name}
                        {h.status !== "active" && (
                          <Badge variant="outline" className="ml-2 align-middle">
                            {h.status === "closed" ? "Closed" : "Archived"}
                          </Badge>
                        )}
                        {d.stale && (
                          <Badge variant="secondary" className="ml-2 align-middle">
                            Stale value
                          </Badge>
                        )}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {investmentKindLabel(h.kind)}
                        {h.institution ? ` · ${h.institution}` : ""}
                        {d.unitsHeld !== null
                          ? ` · ${d.unitsHeld} units`
                          : d.investedPaise > 0
                            ? " · units not tracked"
                            : ""}
                        {d.valueSource === "valuation" && d.valuationAsOf
                          ? ` · valued ${formatDate(d.valuationAsOf, tz)}`
                          : d.valueSource === "none"
                            ? " · no value recorded"
                            : ""}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-medium tabular-nums">{valueLabel}</p>
                      <p className="text-xs text-muted-foreground">
                        {d.unrealizedPaise === null
                          ? d.valueSource === "valuation"
                            ? "No cost recorded"
                            : "—"
                          : `${d.unrealizedPaise >= 0 ? "+" : ""}${formatPaise(
                              d.unrealizedPaise,
                            )} unrealized`}
                      </p>
                    </div>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">
            Contributions and redemptions are transfers between your own accounts. Realized and
            unrealized returns are informational estimates, not tax statements.
          </p>
        </>
      )}

      {adding && <AddHoldingDialog userId={userId} tz={tz} onClose={() => setAdding(false)} />}
      {selected && (
        <InvestmentSheet
          userId={userId}
          tz={tz}
          derived={selected}
          operations={operations}
          valuations={valuations}
          rule={rule}
          upcoming={upcoming}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}
