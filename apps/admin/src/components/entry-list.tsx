"use client";

import type { ReactNode } from "react";

import { SearchField } from "@/components/search-field";
import { Surface } from "@/components/ui/surface";

/** Search box plus the one main action, above a list of things the receptionist knows. */
export function EntryToolbar({ search, onSearch, placeholder, action, showSearch = true }: { search: string; onSearch: (value: string) => void; placeholder: string; action?: ReactNode; showSearch?: boolean }) {
  if (!showSearch && !action) return null;
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      {showSearch ? <SearchField label={placeholder} onChange={onSearch} value={search} /> : <span />}
      {action}
    </div>
  );
}

export function EntryList({ label, children }: { label: string; children: ReactNode }) {
  return <Surface className="overflow-hidden"><ul aria-label={label} className="divide-y divide-border">{children}</ul></Surface>;
}

export function EntryRow({ title, detail, badge, icon, menu, onOpen, expanded, children }: { title: string; detail?: ReactNode; badge?: ReactNode; icon?: ReactNode; menu?: ReactNode; onOpen?: (() => void) | undefined; expanded?: boolean | undefined; children?: ReactNode }) {
  const body = (
    <>
      {icon ? <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span> : null}
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="type-item-title break-words">{title}</span>{badge}</span>
        {detail ? <span className="mt-0.5 line-clamp-2 text-sm leading-6 text-muted-foreground">{detail}</span> : null}
      </span>
    </>
  );
  return (
    <li>
      <div className="flex items-start gap-1 pe-3">
      {onOpen
        ? <button className="flex min-w-0 flex-1 items-start gap-3 px-5 py-4 text-start transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" onClick={onOpen} type="button" {...(expanded === undefined ? {} : { "aria-expanded": expanded })}>{body}</button>
        : <div className="flex min-w-0 flex-1 items-start gap-3 px-5 py-4">{body}</div>}
      {menu ? <span className="mt-3 shrink-0">{menu}</span> : null}
      </div>
      {children ? <div className="px-5 pb-5">{children}</div> : null}
    </li>
  );
}
