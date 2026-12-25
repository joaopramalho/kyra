import { queryOptions } from "@tanstack/react-query";

import type { CallSummary } from "@/components/call-row";
import type { FollowUp } from "@/components/follow-up-card";
import type { PhoneState } from "@/components/home/status-panel";
import type { UpcomingVisit } from "@/components/home/upcoming-visits";
import type { CallFailure, VoiceDay } from "@/components/overview-model";
import { isTerminalReadError, requestJson } from "@/lib/request-json";

export type DashboardSummary = {
  businessId: string;
  capabilities?: { voice: boolean; email: boolean; sms: boolean };
  phone?: PhoneState | null;
  kpis: { appointments: { total: number } };
  liveCalls?: number;
  voiceDays?: VoiceDay[];
  failures?: CallFailure[];
  periodStart?: string;
  recentCalls: CallSummary[];
  actionRequired: Array<FollowUp & { conversationId?: string }>;
  upcoming: UpcomingVisit[];
};

export const HOME_DAYS = 30;

/**
 * Home, the sidebar and the phone status read one summary. They share a query,
 * and a refresh uses the options of whichever rendered last, so every reader
 * must start from these.
 */
export function dashboardSummaryQuery({ pilotMode, businessId, days = HOME_DAYS }: { pilotMode: boolean; businessId?: string | undefined; days?: number }) {
  const base = pilotMode ? ["dashboard", businessId] : ["dashboard"];
  return queryOptions({
    queryKey: days === HOME_DAYS ? base : [...base, days],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ ...(businessId ? { businessId } : {}), ...(days === HOME_DAYS ? {} : { days: String(days) }) }).toString();
      return requestJson<DashboardSummary>(`/api/dashboard${params ? `?${params}` : ""}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) });
    },
    networkMode: "always",
    retry: (failureCount, error) => failureCount < 1 && !isTerminalReadError(error),
  });
}
