"use client";

import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

export type FilterOption<T extends string> = {
  value: T;
  label: string;
  count?: number | undefined;
  /** Counts that matter even on a phone, where the others are left out to save room. */
  keepCount?: boolean;
};

/** Narrows the list below it. Same look and touch size on every page. */
export function FilterTabs<T extends string>({ label, options, value, onChange, className }: {
  label: string; options: readonly FilterOption<T>[]; value: T; onChange: (value: T) => void; className?: string;
}) {
  const { i18n } = useTranslation();
  return (
    <div aria-label={label} className={cn("flex flex-wrap gap-1 max-md:rounded-2xl max-md:bg-muted max-md:p-1", className)} role="group">
      {options.map((option) => (
        <button
          aria-pressed={option.value === value}
          className="h-9 min-w-10 rounded-full px-3.5 text-sm font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-foreground aria-pressed:text-background max-md:h-10 max-md:flex-auto max-md:rounded-xl max-md:px-1.5 max-md:text-[13px]"
          key={option.value} onClick={() => onChange(option.value)} type="button"
        >
          {option.label}
          {option.count ? <span className={cn("ms-1.5 tabular-nums opacity-70 max-md:ms-1", !option.keepCount && "max-md:hidden")}>{option.count.toLocaleString(i18n.language)}</span> : null}
        </button>
      ))}
    </div>
  );
}
