"use client";

import { useTranslation } from "react-i18next";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Props = {
  data: Array<{ name: string; total: number | null; prior?: number | null }>;
  current: string;
  previous: string;
  format: (n: number) => string;
};
type BladeProps = { x?: number; y?: number; width?: number; height?: number };

/** One blade of the receptionist's wave, standing on the baseline. */
function Blade({ x = 0, y = 0, width = 0, height = 0 }: BladeProps) {
  if (!(height > 0)) return null;
  // Too narrow for a lit face: keep one solid colour so it stays visible.
  if (width < 6) return <rect className="fill-primary" height={height} width={Math.max(width, 3)} x={x} y={y} />;
  const depth = Math.min(width * 0.5, 5);
  const lift = Math.min(depth * 0.55, height);
  const face = width - depth;
  return (
    <g>
      <path className="fill-primary" d={`M${x + face} ${y + lift}l${depth} ${-lift}V${y + height}h${-depth}z`} />
      <rect className="fill-electric dark:fill-accent-foreground" height={height - lift} width={face} x={x} y={y + lift} />
    </g>
  );
}

export function OverviewCallChart({ data, current, previous, format }: Props) {
  const { t } = useTranslation("dashboard");
  const compared = data[0]?.prior !== undefined;
  const cell = (value: number | null | undefined) => value === null || value === undefined ? "—" : format(value);
  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap gap-4 text-sm text-muted-foreground">
        <span className="flex items-center gap-2"><i className="h-3 w-1.5 rounded-[1px] bg-primary" />{current}</span>
        {compared ? <span className="flex items-center gap-2"><i className="h-3 w-1 rounded-[1px] bg-chart-context" />{previous}</span> : null}
      </div>
      <div aria-hidden="true">
        <ResponsiveContainer height={240} width="100%">
          <BarChart barCategoryGap="12%" barGap={1} data={data} margin={{ top: 8, right: 4, left: -16 }}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis axisLine={false} dataKey="name" fontSize={12} minTickGap={24} stroke="var(--muted-foreground)" tickLine={false} />
            <YAxis allowDecimals axisLine={false} fontSize={12} stroke="var(--muted-foreground)" tickFormatter={format} tickLine={false} />
            <Tooltip
              contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 12, boxShadow: "var(--lift)", fontSize: 13 }}
              cursor={{ fill: "var(--accent)" }} formatter={(value) => format(Number(value))} itemStyle={{ color: "var(--foreground)" }}
            />
            {compared ? <Bar dataKey="prior" fill="var(--chart-context)" isAnimationActive={false} maxBarSize={5} name={previous} radius={1} /> : null}
            <Bar dataKey="total" isAnimationActive={false} maxBarSize={16} name={current} shape={(props: BladeProps) => <Blade {...props} />} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <table className="sr-only">
        <thead><tr><th scope="col">{t("results.day")}</th><th scope="col">{current}</th>{compared ? <th scope="col">{previous}</th> : null}</tr></thead>
        <tbody>{data.map((row) => <tr key={row.name}><th scope="row">{row.name}</th><td>{cell(row.total)}</td>{compared ? <td>{cell(row.prior)}</td> : null}</tr>)}</tbody>
      </table>
    </div>
  );
}
