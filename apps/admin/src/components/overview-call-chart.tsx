"use client";

import { useId } from "react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Props = {
  data: Array<{ name: string; total: number | null; prior?: number | null }>;
  current: string;
  previous: string;
  format: (n: number) => string;
};

export function OverviewCallChart({ data, current, previous, format }: Props) {
  const fillId = useId().replaceAll(":", "");
  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap gap-4 px-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-2"><i className="w-4 border-t-2 border-primary" />{current}</span>
        {data[0]?.prior !== undefined && <span className="flex items-center gap-2"><i className="w-4 border-t-2 border-dashed" />{previous}</span>}
      </div>
      <ResponsiveContainer height={220} width="100%">
        <AreaChart data={data} margin={{ top: 8, right: 12 }}>
          <defs>
            <linearGradient id={fillId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.22} />
              <stop offset="100%" stopColor="var(--primary)" stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="4 4" />
          <XAxis axisLine={false} dataKey="name" fontSize={11} stroke="var(--muted-foreground)" tickLine={false} minTickGap={24} />
          <YAxis axisLine={false} fontSize={11} stroke="var(--muted-foreground)" tickLine={false} tickFormatter={format} />
          <Tooltip formatter={value => format(Number(value))} contentStyle={{ background: "var(--card)", borderRadius: 12, borderColor: "var(--border)" }} />
          <Area name={previous} dataKey="prior" fill="none" stroke="var(--muted-foreground)" strokeDasharray="5 5" isAnimationActive={false} />
          <Area name={current} dataKey="total" type="monotone" stroke="var(--primary)" strokeWidth={2.5} fill={`url(#${fillId})`} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
