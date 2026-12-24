"use client";

import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import type { BoardClient } from "@/lib/client-board";
import { cn } from "@/lib/utils";

export function ClientStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation("internal");
  const known = ["draft", "active", "paused", "error"].includes(status) ? status : "draft";
  return <Badge className={known === "active" ? "bg-success-soft text-success" : undefined} variant={known === "error" ? "destructive" : known === "active" ? "secondary" : "outline"}>{t(`status.${known}`)}</Badge>;
}

export function useStepLabel() {
  const { t } = useTranslation("internal");
  return (client: Pick<BoardClient, "step" | "managed" | "openProblems">) =>
    client.step === "none" && !client.managed ? t("step.unmanaged")
      : client.step === "resolve_problem" ? t("step.resolve_problem", { count: client.openProblems })
        : t(`step.${client.step}`);
}

/** Who has to act: solid for you, hollow for the client, green when nothing is owed. */
export function StepDot({ client }: { client: Pick<BoardClient, "step" | "waitingOn" | "managed"> }) {
  return <span aria-hidden="true" className={cn("mt-1.5 size-2 shrink-0 rounded-full",
    client.waitingOn === "operator" ? (client.step === "resolve_problem" || client.step === "calendar_broken" || client.step === "limit_reached" ? "bg-destructive" : "bg-amber-500")
      : client.waitingOn === "client" ? "border-2 border-amber-500"
        : client.step === "none" && client.managed ? "bg-success" : "bg-muted-foreground/40")} />;
}

export function UsageBar({ used, limit, warningPercent, label }: { used: number; limit: number | null; warningPercent: number; label: string }) {
  if (limit === null) return null;
  const share = limit === 0 ? 1 : used / limit;
  return (
    <span aria-label={label} aria-valuemax={100} aria-valuemin={0} aria-valuenow={Math.min(100, Math.round(share * 100))} className="block h-1.5 w-full overflow-hidden rounded-full bg-muted" role="progressbar">
      <span className={cn("block h-full rounded-full", share >= 1 ? "bg-destructive" : share * 100 >= warningPercent ? "bg-amber-500" : "bg-primary")} style={{ width: `${Math.min(100, share * 100)}%` }} />
    </span>
  );
}
