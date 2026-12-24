"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { formatDateTime, formatRelativeTime } from "@/lib/locale";

const formats = {
  date: { dateStyle: "medium" },
  dateTime: { dateStyle: "medium", timeStyle: "short" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

/** The server runs in UTC, so the reader's own time zone is only known here. */
export function LocalTime({ value, format = "dateTime", className }: { value: Date | string; format?: "relative" | keyof typeof formats; className?: string }) {
  const { t, i18n } = useTranslation("internal");
  const iso = typeof value === "string" ? value : value.toISOString();
  const render = () => format === "relative" ? (Math.abs(Date.now() - new Date(iso).getTime()) < 60_000 ? t("common.now") : formatRelativeTime(iso, i18n.language)) : formatDateTime(iso, i18n.language, formats[format]);
  // The first paint has to match the server, so it's in UTC. Suppressed differences would stay on screen.
  const [local, setLocal] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- render only depends on these
  useEffect(() => { setLocal(render()); }, [iso, format, i18n.language]);
  return <time className={className} dateTime={iso} suppressHydrationWarning title={local !== null && format === "relative" ? new Date(iso).toLocaleString(i18n.language) : undefined}>{local ?? (format === "relative" ? formatRelativeTime(iso, i18n.language) : formatDateTime(iso, i18n.language, { ...formats[format], timeZone: "UTC" }))}</time>;
}

/** What time it is where the client is, to know whether this is a good moment to call. */
export function ClientClock({ timezone }: { timezone: string }) {
  const { t, i18n } = useTranslation("internal");
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  if (!now) return null;
  return <span>{t("client.localTime", { time: new Intl.DateTimeFormat(i18n.language, { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: timezone }).format(now) })}</span>;
}
