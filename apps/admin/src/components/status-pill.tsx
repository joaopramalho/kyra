import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const tones = {
  /** Waiting on the owner. */
  attention: "bg-signal text-signal-foreground",
  open: "bg-signal-soft text-accent-foreground",
  success: "bg-success-soft text-success",
  won: "bg-success text-background",
  neutral: "bg-secondary text-foreground",
  quiet: "bg-muted text-muted-foreground",
  danger: "bg-destructive/10 text-destructive",
} as const;

export type StatusTone = keyof typeof tones;

/** Where a lead, call, visit or email stands. One shape everywhere, so colour always means the same. */
export function StatusPill({ tone, className, children }: { tone: StatusTone; className?: string | undefined; children: ReactNode }) {
  return <span className={cn("inline-flex h-6 w-fit shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap [&_svg]:size-3.5", tones[tone], className)}>{children}</span>;
}
