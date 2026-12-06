import type { ReactNode } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatPaise } from "@/lib/money";
const CHART_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

const TOOLTIP_STYLE = {
  fontSize: 12,
  background: "var(--popover)",
  borderColor: "var(--border)",
  color: "var(--popover-foreground)",
};

export type FlowPoint = { label: string; income: number; spending: number };

export type CategorySlice = { name: string; amount: number };

export type BudgetActualPoint = { label: string; limit: number; spent: number };

function inrTick(value: number): string {
  if (Math.abs(value) >= 100000)
    return `${(value / 100000).toFixed(Number.isInteger(value / 100000) ? 0 : 1)}L`;
  if (Math.abs(value) >= 1000) return `${Math.round(value / 1000)}k`;
  return String(value);
}

function rupees(value: number): number {
  return Math.round(value) / 100;
}

function Card({
  title,
  aside,
  children,
  note,
}: {
  title: string;
  aside: string;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium text-muted-foreground">{title}</h2>
        <span className="text-xs text-muted-foreground">{aside}</span>
      </div>
      {children}
      {note ? <p className="mt-2 text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{children}</p>
  );
}

function ChartLegend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-4 text-xs text-muted-foreground">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-full" style={{ background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  );
}

export function FlowCharts({
  points,
  truncated,
}: {
  points: FlowPoint[];
  truncated: { shown: number; total: number } | null;
}) {
  const active = points.some((p) => p.income !== 0 || p.spending !== 0);
  const data = points.map((p) => ({
    label: p.label,
    income: rupees(p.income),
    spending: rupees(p.spending),
    savings: rupees(p.income - p.spending),
  }));

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title="Income vs expenses"
        aside="Recorded per month"
        note={
          truncated
            ? `Showing the most recent ${truncated.shown} of ${truncated.total} months. Totals above cover the full range.`
            : "Refunds reduce expenses. Transfers are excluded."
        }
      >
        {!active ? (
          <Empty>No recorded activity in this period.</Empty>
        ) : (
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
                />
                <YAxis
                  tickFormatter={inrTick}
                  tickLine={false}
                  axisLine={false}
                  width={44}
                  tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
                />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  formatter={(value) => formatPaise(Math.round(Number(value) * 100))}
                  labelFormatter={(label) => String(label)}
                />
                <Bar
                  dataKey="income"
                  name="Income"
                  fill="var(--positive)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={48}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="spending"
                  name="Expenses"
                  fill="var(--negative)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={48}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
        {active && (
          <ChartLegend
            items={[
              { label: "Income", color: "var(--positive)" },
              { label: "Expenses", color: "var(--negative)" },
            ]}
          />
        )}
      </Card>

      <Card
        title="Monthly savings"
        aside="Income minus expenses"
        note="Negative months are shown in red."
      >
        {!active ? (
          <Empty>No savings recorded in this period.</Empty>
        ) : (
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
                />
                <YAxis
                  tickFormatter={inrTick}
                  tickLine={false}
                  axisLine={false}
                  width={44}
                  tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
                />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  formatter={(value) => formatPaise(Math.round(Number(value) * 100))}
                  labelFormatter={(label) => String(label)}
                />
                <Bar
                  dataKey="savings"
                  name="Savings"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={48}
                  isAnimationActive={false}
                >
                  {data.map((p) => (
                    <Cell
                      key={p.label}
                      fill={p.savings < 0 ? "var(--negative)" : "var(--positive)"}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
        {active && (
          <ChartLegend
            items={[
              { label: "Saved", color: "var(--positive)" },
              { label: "Overspent", color: "var(--negative)" },
            ]}
          />
        )}
      </Card>
    </div>
  );
}

export function SpendingDonut({ categories }: { categories: CategorySlice[] }) {
  const positive = categories.filter((c) => c.amount > 0);
  const slices =
    positive.length > 8
      ? [
          ...positive.slice(0, 7),
          {
            name: "Other categories",
            amount: positive.slice(7).reduce((sum, c) => sum + c.amount, 0),
          },
        ]
      : positive;
  const total = slices.reduce((sum, c) => sum + c.amount, 0);

  return (
    <div>
      {slices.length === 0 ? (
        <Empty>No positive net spending recorded in this period.</Empty>
      ) : (
        <div className="grid items-center gap-3 sm:grid-cols-[minmax(0,170px)_1fr]">
          <div className="h-44">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={slices}
                  dataKey="amount"
                  nameKey="name"
                  innerRadius={42}
                  outerRadius={72}
                  paddingAngle={2}
                  isAnimationActive={false}
                >
                  {slices.map((slice, i) => (
                    <Cell key={slice.name} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  formatter={(value) => formatPaise(Number(value))}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="space-y-1.5">
            {slices.map((slice, i) => (
              <li key={slice.name} className="flex items-center justify-between gap-2 text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ background: CHART_COLORS[i % CHART_COLORS.length] }}
                  />
                  <span className="truncate">{slice.name}</span>
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {formatPaise(slice.amount)} · {((slice.amount / total) * 100).toFixed(0)}%
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Net of refunds. Categories without positive net spending are omitted.
      </p>
    </div>
  );
}

export function BudgetActualChart({ months }: { months: BudgetActualPoint[] }) {
  return (
    <Card
      title="Budget vs actual"
      aside="Overall monthly limit"
      note="Actual spending includes recorded expenses net of refunds and excludes transfers."
    >
      {months.length === 0 ? (
        <Empty>No overall monthly budget set for the months in this period.</Empty>
      ) : (
        <>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={months.map((m) => ({
                  label: m.label,
                  budget: rupees(m.limit),
                  spent: rupees(m.spent),
                }))}
                margin={{ top: 4, right: 4, bottom: 0, left: 0 }}
                barGap={2}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
                />
                <YAxis
                  tickFormatter={inrTick}
                  tickLine={false}
                  axisLine={false}
                  width={44}
                  tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
                />
                <Tooltip
                  contentStyle={TOOLTIP_STYLE}
                  formatter={(value) => formatPaise(Math.round(Number(value) * 100))}
                  labelFormatter={(label) => String(label)}
                />
                <Bar
                  dataKey="budget"
                  name="Budget"
                  fill="var(--chart-2)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={48}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="spent"
                  name="Spent"
                  fill="var(--chart-1)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={48}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <ChartLegend
            items={[
              { label: "Budget", color: "var(--chart-2)" },
              { label: "Spent", color: "var(--chart-1)" },
            ]}
          />
        </>
      )}
    </Card>
  );
}
