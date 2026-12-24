import type { ReactNode } from "react";

import { Surface } from "@/components/ui/surface";
import { cn } from "@/lib/utils";

/** A titled group of settings. Every settings screen uses the same two pieces. */
export function SettingGroup({ title, description, children }: { title: ReactNode; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="type-section-title">{title}</h2>
        {description ? <p className="mt-1 max-w-prose text-sm leading-6 text-muted-foreground">{description}</p> : null}
      </div>
      <Surface className="divide-y divide-border">{children}</Surface>
    </section>
  );
}

/** `stacked` puts a wide control under its label; `inline` keeps a switch beside it even on a phone. */
export function SettingRow({ label, hint, htmlFor, children, stacked = false, inline = false }: { label: string; hint?: ReactNode; htmlFor?: string; children: ReactNode; stacked?: boolean; inline?: boolean }) {
  const Label = htmlFor ? "label" : "p";
  return (
    <div className={cn("flex gap-3 p-5", inline ? "items-center justify-between gap-6" : "flex-col", !stacked && !inline && "sm:flex-row sm:items-center sm:justify-between sm:gap-8")}>
      <div className="min-w-0">
        <Label className="type-item-title block" {...(htmlFor ? { htmlFor } : {})}>{label}</Label>
        {hint ? <p className="mt-0.5 max-w-prose text-sm leading-6 text-muted-foreground">{hint}</p> : null}
      </div>
      <div className={cn(inline ? "shrink-0" : !stacked && "sm:shrink-0")}>{children}</div>
    </div>
  );
}
