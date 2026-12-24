"use client";

import { useTranslation } from "react-i18next";
import { Globe, Mail, MessageSquare, Phone, UserRound } from "lucide-react";

import type { LeadSource, LeadStatus } from "../../../../packages/domain/src/server/leads";
import { cn } from "@/lib/utils";

export type { LeadSource, LeadStatus };

const tones: Record<LeadStatus, string> = {
  needs_reply: "bg-signal text-signal-foreground",
  open: "bg-signal-soft text-accent-foreground",
  booked: "bg-success-soft text-success",
  won: "bg-success text-background",
  lost: "bg-muted text-muted-foreground",
  blocked: "bg-destructive/10 text-destructive",
};
const icons: Record<LeadSource, typeof Phone> = { call: Phone, sms: MessageSquare, web_chat: Globe, email: Mail };

export function LeadStatusBadge({ status, className }: { status: LeadStatus; className?: string }) {
  const { t } = useTranslation("contacts");
  return <span className={cn("inline-flex h-6 w-fit shrink-0 items-center rounded-full px-2.5 text-xs font-medium", tones[status], className)}>{t(`status.${status}`)}</span>;
}

/** How the person got in touch. Every way they used, because one lead can call and email. */
export function LeadSources({ sources }: { sources: LeadSource[] }) {
  const { t, i18n } = useTranslation("contacts");
  const label = sources.length ? new Intl.ListFormat(i18n.language).format(sources.map((source) => t(`source.${source}`))) : t("source.none");
  const shown = sources.length ? sources.map((source) => icons[source]) : [UserRound];
  return (
    <span aria-label={label} className="flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-muted px-2.5 text-muted-foreground" role="img" title={label}>
      {shown.map((Icon, index) => <Icon aria-hidden="true" className="size-4" key={index} />)}
    </span>
  );
}
