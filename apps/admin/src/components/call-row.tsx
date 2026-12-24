"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { CalendarCheck2, MessageSquareText, Phone, PhoneCall, PhoneForwarded, PhoneOff, ShieldBan } from "lucide-react";

import type { CallOutcome } from "../../../../packages/domain/src/server/callOutcome";
import { StatusPill, type StatusTone } from "@/components/status-pill";
import { VoiceBars } from "@/components/voice/voice-bars";
import { classifyCall, describeCall, type CallResult } from "@/lib/call-outcome";
import { formatCallDuration } from "@/lib/duration";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { cn } from "@/lib/utils";

export type CallSummary = {
  id: string;
  startedAt: string;
  endedAt?: string | null;
  status: string;
  disposition: string | null;
  outcome?: CallOutcome;
  contactName: string | null;
  contactPhone: string | null;
  durationSeconds?: number | null;
  providerDurationSeconds?: number | null;
  transcriptPreview?: string | null;
};

const looks: Record<CallResult, { icon: typeof Phone; tone: string; pill: StatusTone }> = {
  live: { icon: PhoneCall, tone: "bg-primary text-primary-foreground", pill: "attention" },
  booked: { icon: CalendarCheck2, tone: "bg-success-soft text-success", pill: "success" },
  message: { icon: MessageSquareText, tone: "bg-signal-soft text-accent-foreground", pill: "open" },
  transferred: { icon: PhoneForwarded, tone: "bg-secondary text-foreground", pill: "neutral" },
  failed: { icon: PhoneOff, tone: "bg-destructive/10 text-destructive", pill: "danger" },
  blocked: { icon: ShieldBan, tone: "bg-muted text-muted-foreground", pill: "quiet" },
  answered: { icon: Phone, tone: "bg-muted text-muted-foreground", pill: "quiet" },
};

export function CallResultBadge({ result, className }: { result: CallResult; className?: string }) {
  const { t } = useTranslation("calls");
  return <StatusPill className={className} tone={looks[result].pill}>{t(`result.${result}`)}</StatusPill>;
}

/** One call, as a single link. Used by Home and by the call list. */
export function CallRow({ call, timeFormat = { hour: "numeric", minute: "2-digit" } }: { call: CallSummary; timeFormat?: Intl.DateTimeFormatOptions }) {
  const { t, i18n } = useTranslation("calls");
  const result = classifyCall(call);
  const Icon = looks[result].icon;
  const phone = call.contactPhone ? formatPhoneNumberDisplay(call.contactPhone, i18n.language) : null;
  const duration = formatCallDuration(call.durationSeconds ?? call.providerDurationSeconds, i18n.language);
  const summary = describeCall(call, i18n.language, t);
  return (
    <Link
      className="blade-row flex items-start gap-3 px-4 py-3.5 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5"
      href={`/calls/${encodeURIComponent(call.id)}`}
    >
      <span aria-hidden="true" className={cn("mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full", looks[result].tone)}>{result === "live" ? <VoiceBars state="live" /> : <Icon className="size-4" />}</span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="ph-mask min-w-0 truncate text-[15px] font-medium">{call.contactName ?? phone ?? t("table.unknownCaller")}</span>
          <CallResultBadge result={result} />
        </span>
        {call.contactName && phone ? <span className="ph-mask block text-sm text-muted-foreground tabular-nums">{phone}</span> : null}
        {summary ? <span className="ph-mask mt-0.5 line-clamp-2 block text-sm text-muted-foreground">{summary}</span> : null}
      </span>
      <span className="shrink-0 text-end text-sm text-muted-foreground tabular-nums">
        <time className="block text-foreground" dateTime={call.startedAt}>{new Intl.DateTimeFormat(i18n.language, timeFormat).format(new Date(call.startedAt))}</time>
        {duration}
      </span>
    </Link>
  );
}
