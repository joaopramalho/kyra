"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Props = {
  data: Array<{ name: string; total: number | null; prior?: number | null }>;
  current: string;
  previous: string;
  format: (n: number) => string;
};

export function OverviewCallChart({ data, current, previous, format }: Props) {
  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap gap-4 text-sm text-muted-foreground">
        <span className="flex items-center gap-2"><i className="w-4 border-t-2 border-primary" />{current}</span>
        {data[0]?.prior !== undefined && <span className="flex items-center gap-2"><i className="w-4 border-t-2 border-dashed" />{previous}</span>}
      </div>
      <ResponsiveContainer height={220} width="100%">
        <AreaChart data={data} margin={{ top: 8, right: 12 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="4 4" />
          <XAxis axisLine={false} dataKey="name" fontSize={12} stroke="var(--muted-foreground)" tickLine={false} minTickGap={24} />
          <YAxis axisLine={false} fontSize={12} stroke="var(--muted-foreground)" tickLine={false} tickFormatter={format} />
          <Tooltip formatter={value => format(Number(value))} contentStyle={{ background: "var(--card)", borderRadius: 12, borderColor: "var(--border)" }} />
          <Area name={previous} dataKey="prior" fill="none" stroke="var(--muted-foreground)" strokeDasharray="5 5" isAnimationActive={false} />
          <Area name={current} dataKey="total" type="monotone" stroke="var(--primary)" strokeWidth={2.5} fill="var(--primary)" fillOpacity={0.08} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
