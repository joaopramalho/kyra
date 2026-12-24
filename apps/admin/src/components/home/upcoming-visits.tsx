"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";

import { Surface } from "@/components/ui/surface";
import { formatDayHeading } from "@/lib/duration";

export type UpcomingVisit = {
  id: string; startsAt: string; timezone: string; status: string;
  contactName: string | null; serviceName: string | null; staffName: string | null;
};

export function UpcomingVisits({ visits }: { visits: UpcomingVisit[] }) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <Surface className="divide-y overflow-hidden">
      {visits.map((visit) => (
        <Link className="flex items-start justify-between gap-4 px-4 py-3.5 outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5" href="/appointments" key={visit.id}>
          <div className="min-w-0">
            <p className="ph-mask truncate text-[15px] font-medium">{visit.contactName ?? t("home.upcoming.unknownContact")}</p>
            <p className="line-clamp-2 text-sm text-muted-foreground">
              {visit.staffName
                ? t("home.upcoming.serviceWithStaff", { service: visit.serviceName ?? t("home.upcoming.unknownService"), staff: visit.staffName })
                : visit.serviceName ?? t("home.upcoming.unknownService")}
            </p>
          </div>
          <div className="shrink-0 text-end text-sm">
            <p className="font-medium">{formatDayHeading(visit.startsAt, i18n.language, visit.timezone)}</p>
            <p className="text-muted-foreground tabular-nums">{new Intl.DateTimeFormat(i18n.language, { hour: "numeric", minute: "2-digit", timeZone: visit.timezone }).format(new Date(visit.startsAt))}</p>
          </div>
        </Link>
      ))}
    </Surface>
  );
}
