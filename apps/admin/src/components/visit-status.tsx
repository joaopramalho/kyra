"use client";

import { useTranslation } from "react-i18next";

import { StatusPill, type StatusTone } from "./status-pill";

const tones: Record<string, StatusTone> = { cancelled: "danger", canceled: "danger", no_show: "danger", completed: "quiet", pending: "open" };

export function VisitStatusBadge({ status }: { status: string }) {
  const { t } = useTranslation("common");
  return <StatusPill tone={tones[status] ?? "success"}>{t(`appointments.statuses.${status}`, { defaultValue: status })}</StatusPill>;
}
