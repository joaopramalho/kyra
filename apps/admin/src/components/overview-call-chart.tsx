"use client";

import { useTranslation } from "react-i18next";
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Props = {
  data: Array<{ name: string; total: number | null; prior: number | null }>;
  current: string;
  previous: string;
  format: (n: number) => string;
};
type BladeProps = { x?: number; y?: number; width?: number; height?: number; value?: number | [number, number] };

const axis = { axisLine: false, fontSize: 12, stroke: "var(--stage-muted)", tickLine: false } as const;

/** One blade of the receptionist's wave: lit face, darker side, rising from the line. */
function Blade({ x = 0, y = 0, width = 0, height = 0 }: BladeProps) {
  const top = Math.min(y, y + height);
  const tall = Math.abs(height);
  // A quiet day is a dot on the line, like silence in a recording.
  if (tall < 1) return <circle className="fill-electric/60" cx={x + width / 2} cy={y} r={1.5} />;
  const depth = width < 6 ? 0 : Math.min(width * 0.4, 5);
  const lift = Math.min(depth * 0.55, tall);
  return (
    <g>
      {depth ? <path className="fill-primary dark:fill-chart-context" d={`M${x + width - depth} ${top + lift}l${depth} ${-lift}V${top + tall}h${-depth}z`} /> : null}
      <rect fill="url(#blade)" height={tall - lift} width={Math.max(width - depth, 2)} x={x} y={top + lift} />
    </g>
  );
}

function Echo({ x = 0, y = 0, width = 0, height = 0 }: BladeProps) {
  const face = Math.max(2, width < 6 ? width : width - Math.min(width * 0.4, 5));
  return <rect className="fill-stage-muted/60" height={Math.abs(height)} width={face} x={x} y={Math.min(y, y + height)} />;
}

/** Round steps for each half, so neither leaves empty space beyond its tallest blade. */
export function waveTicks(up: number, down: number) {
  const peak = Math.max(up, down);
  if (!(peak > 0)) return [0, 1];
  const rough = peak / 3;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((size) => size * unit).find((size) => size >= rough)!;
  const first = -Math.ceil(down / step - 1e-9);
  const last = Math.max(1, Math.ceil(up / step - 1e-9));
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(6)));
}

/** This period as a wave above the line, with the period before mirrored below it. */
export function OverviewCallChart({ data, current, previous, format }: Props) {
  const { t } = useTranslation("dashboard");
  const cell = (value: number | null) => value === null ? "—" : format(value);
  const animate = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const wave = data.map((row) => ({ name: row.name, total: row.total ?? 0, prior: -(row.prior ?? 0), row }));
  // Both halves share one scale, so heights compare directly.
  const priorPeak = Math.max(0, ...data.map((row) => row.prior ?? 0));
  const ticks = waveTicks(Math.max(0, ...data.map((row) => row.total ?? 0)), priorPeak);
  return (
    <div className="min-w-0">
      <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-stage-muted">
        <span className="flex items-center gap-2"><i className="h-3 w-1.5 rounded-[1px] bg-electric" />{current}</span>
        <span className="flex items-center gap-2"><i className="h-3 w-1.5 rounded-[1px] bg-stage-muted/60" />{previous}</span>
        <span className="sr-only">{t("results.mirror")}</span>
      </div>
      <div aria-hidden="true" className="drop-shadow-[0_0_14px_rgb(52_82_245/0.45)]">
        <ResponsiveContainer height={priorPeak ? 280 : 220} width="100%">
          <BarChart barCategoryGap="22%" data={wave} margin={{ top: 8, right: 4, left: -20, bottom: 0 }} stackOffset="sign">
            <defs>
              <linearGradient id="blade" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="#c3d0ff" /><stop offset="0.35" stopColor="#6b8aff" /><stop offset="1" stopColor="#3452f5" />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="rgb(255 255 255 / 0.08)" vertical={false} />
            <XAxis {...axis} dataKey="name" minTickGap={28} />
            <YAxis {...axis} domain={[ticks[0]!, ticks.at(-1)!]} interval={0} ticks={ticks} tickFormatter={(value: number) => format(Math.abs(value))} />
            <Tooltip
              contentStyle={{ background: "#101637", border: "1px solid rgb(255 255 255 / 0.14)", borderRadius: 12, fontSize: 13 }}
              cursor={{ fill: "rgb(255 255 255 / 0.06)" }}
              formatter={(_value, name, item) => cell(name === current ? item.payload.row.total : item.payload.row.prior)}
              itemStyle={{ color: "#fff" }} labelStyle={{ color: "var(--stage-muted)" }}
            />
            <ReferenceLine stroke="rgb(255 255 255 / 0.28)" y={0} />
            <Bar animationDuration={450} dataKey="total" isAnimationActive={animate} maxBarSize={18} name={current} shape={(props: BladeProps) => <Blade {...props} />} stackId="wave" />
            <Bar animationDuration={450} dataKey="prior" isAnimationActive={animate} maxBarSize={18} name={previous} shape={(props: BladeProps) => <Echo {...props} />} stackId="wave" />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <table className="sr-only">
        <thead><tr><th scope="col">{t("results.day")}</th><th scope="col">{current}</th><th scope="col">{previous}</th></tr></thead>
        <tbody>{data.map((row) => <tr key={row.name}><th scope="row">{row.name}</th><td>{cell(row.total)}</td><td>{cell(row.prior)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
