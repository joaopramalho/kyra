import { cn } from "@/lib/utils";

/** Five blades of the receptionist's wave, each with its lit edge. */
const blades = [[13, 25, 14], [22, 17, 30], [31, 22, 20], [40, 13, 38], [49, 25, 14]] as const;

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={cn("size-8 shrink-0", className)} viewBox="0 0 64 64">
      <rect className="fill-stage" height="64" rx="17" width="64" />
      {blades.map(([x, y, height]) => (
        <g key={x}>
          <path d={`M${x} ${y}l3.5 -2v${height}l-3.5 2z`} fill="#2f4be0" />
          <rect fill="#a9bbff" height={height} width="2.6" x={x - 2.6} y={y} />
        </g>
      ))}
    </svg>
  );
}
