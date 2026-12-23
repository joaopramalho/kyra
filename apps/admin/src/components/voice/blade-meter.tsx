import { cn } from "@/lib/utils";

const BLADES = 48;

/** A share of the whole, drawn as lit blades. Say the numbers next to it. */
export function BladeMeter({ share, className }: { share: number; className?: string }) {
  const clamped = Math.min(1, Math.max(0, share));
  // Something is never shown as nothing, and nearly all is never shown as all.
  const lit = clamped === 0 ? 0 : clamped === 1 ? BLADES : Math.min(BLADES - 1, Math.max(1, Math.round(clamped * BLADES)));
  return (
    <span aria-hidden="true" className={cn("flex h-10 items-center gap-[3px]", className)} data-lit={lit}>
      {Array.from({ length: BLADES }, (_, index) => (
        <i
          className={cn("min-w-0 flex-1 rounded-[1px] transition-[height,background-color,box-shadow] duration-500 ease-out motion-reduce:transition-none",
            index < lit ? "h-full bg-electric shadow-[0_0_10px_rgb(52_82_245/0.75)]" : "h-2/5 bg-white/15")}
          key={index}
          style={{ transitionDelay: `${index * 8}ms` }}
        />
      ))}
    </span>
  );
}
