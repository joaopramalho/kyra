"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { StatusPill } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { requestJson } from "@/lib/request-json";
import { LocalTime } from "./local-time";

export type Problem = { id: string; category: string; severity: string; description: string; status: string; occurrenceCount: number; lastSeenAt: Date | string; client?: { id: string; name: string } | null };

/** Problems in plain words. What the system recorded stays one click away. */
export function ProblemList({ problems, showClient = false }: { problems: Problem[]; showClient?: boolean }) {
  const { t, i18n } = useTranslation("internal");
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  async function change(problem: Problem, action: "acknowledge" | "resolve") {
    setPending(problem.id);
    try {
      await requestJson("/api/internal/superadmin/operations", { method: "PATCH", body: JSON.stringify({ incidentId: problem.id, action }) });
      router.refresh();
    } catch { toast.error(t("common.failed")); }
    finally { setPending(null); }
  }
  return (
    <ul className="divide-y">
      {problems.map((problem) => {
        const base = problem.category.split(":")[0]!;
        const kind = i18n.exists(`problem.kind.${base}.title`, { ns: "internal" }) ? base : "other";
        const severity = ["critical", "error", "warning"].includes(problem.severity) ? problem.severity : "info";
        const seen = problem.status === "acknowledged";
        return (
          <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6" key={problem.id}>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <p className="type-item-title">{t(`problem.kind.${kind}.title`)}</p>
                <StatusPill tone={severity === "critical" || severity === "error" ? "danger" : "neutral"}>{t(`problem.severity.${severity}`)}</StatusPill>
                {seen ? <StatusPill tone="quiet">{t("problem.seenBadge")}</StatusPill> : null}
              </div>
              <p className="mt-0.5 max-w-prose text-sm leading-6 text-muted-foreground">{t(`problem.kind.${kind}.help`)}</p>
              <p className="mt-1 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                {showClient ? problem.client ? <Link className="font-medium text-foreground underline-offset-4 hover:underline" href={`/internal/clients/${problem.client.id}?tab=activity`}>{problem.client.name}</Link> : <span>{t("problem.platform")}</span> : null}
                <LocalTime format="relative" value={problem.lastSeenAt} />
                <span>{t("problem.times", { count: problem.occurrenceCount })}</span>
              </p>
              <details className="mt-1 text-sm"><summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">{t("problem.details")}</summary><p className="mt-1 max-w-prose break-words text-muted-foreground">{problem.description}</p></details>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {!seen ? <Button disabled={pending !== null} onClick={() => void change(problem, "acknowledge")} size="sm" type="button" variant="ghost">{t("problem.seen")}</Button> : null}
              <Button disabled={pending !== null} onClick={() => void change(problem, "resolve")} size="sm" type="button" variant="outline">{t("problem.resolve")}</Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
