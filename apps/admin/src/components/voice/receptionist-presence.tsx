"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import type { PhoneState } from "@/components/home/status-panel";
import { BrandMark } from "@/components/brand-mark";
import { VoiceBars } from "@/components/voice/voice-bars";
import { isTerminalReadError, requestJson } from "@/lib/request-json";
import { cn } from "@/lib/utils";

type Presence = { phone?: PhoneState | null; liveCalls?: number };

/** Whether the phone is being answered, on every page. Shares Home's summary. */
export function ReceptionistPresence({ businessId, compact = false }: { businessId: string; compact?: boolean }) {
  const { t } = useTranslation("nav");
  const { data, isError } = useQuery({
    queryKey: ["dashboard", businessId],
    queryFn: ({ signal }) => requestJson<Presence>(`/api/dashboard?${new URLSearchParams({ businessId })}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) }),
    networkMode: "always",
    retry: (count, error) => count < 1 && !isTerminalReadError(error),
    refetchInterval: (query) => isTerminalReadError(query.state.error) ? false : 30_000,
  });
  // A status that stopped updating must not pass for a current one.
  if (!data?.phone || isError) return compact ? <BrandMark /> : null;
  const on = data.phone.state === "on";
  const live = on && (data.liveCalls ?? 0) > 0;
  const status = live ? t("presence.live", { count: data.liveCalls ?? 0 }) : t(`presence.${data.phone.state}`);
  const bars = <VoiceBars className={cn("h-5", on ? "text-electric" : "text-stage-muted")} state={live ? "live" : on ? "idle" : "off"} />;
  if (compact) return (
    <Link className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-stage outline-none focus-visible:ring-2 focus-visible:ring-ring" href="/">
      {bars}<span className="sr-only">{t("presence.label", { status })}</span>
    </Link>
  );
  return (
    <Link
      className="flex items-center gap-3 rounded-xl bg-stage px-3 py-2.5 text-stage-foreground outline-none transition-shadow hover:shadow-[0_0_0_3px_var(--accent)] focus-visible:ring-2 focus-visible:ring-ring group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
      href="/"
    >
      {bars}
      <span className="min-w-0 group-data-[collapsible=icon]:sr-only">
        <span className="block text-[13px] leading-5 font-medium">{t("presence.name")}</span>
        <span className="block truncate text-xs leading-4 text-stage-muted">{status}</span>
      </span>
    </Link>
  );
}
