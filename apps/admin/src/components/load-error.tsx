"use client";

import { CircleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

/** A failed load must never look like an empty list. */
export function LoadError({ title, onRetry, retrying = false }: { title: string; onRetry: () => void; retrying?: boolean }) {
  const { t } = useTranslation("common");
  return (
    <div className="flex flex-col items-start gap-4 rounded-xl border border-destructive/40 bg-card p-5 sm:flex-row sm:items-center" role="alert">
      <CircleAlert aria-hidden="true" className="size-5 shrink-0 text-destructive" />
      <div className="flex-1">
        <p className="type-item-title">{title}</p>
        <p className="text-sm text-muted-foreground">{t("loadError.hint")}</p>
      </div>
      <Button loading={retrying} loadingLabel={t("loadError.retry")} onClick={onRetry} variant="outline">{t("loadError.retry")}</Button>
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1 rounded-xl border border-dashed border-input px-5 py-8">
      <p className="type-item-title">{title}</p>
      {children ? <p className="max-w-prose text-sm leading-6 text-muted-foreground">{children}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}
