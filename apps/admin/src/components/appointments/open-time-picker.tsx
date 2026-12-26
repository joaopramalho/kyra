"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { requestJson } from "@/lib/request-json";
import { cn } from "@/lib/utils";

type OpenTimes = { timezone: string; openings: string[]; calendarReady: boolean };

/** Today, or the given moment, as the business sees it. */
export function localDate(timezone: string, at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** A date and the times that are really free on it, so nobody types a time only to learn it is taken. */
export function OpenTimePicker({ businessId, target, timezone, initialDate, value, onChange }: {
  businessId: string; target: { serviceId: string } | { appointmentId: string }; timezone: string; initialDate?: string; value: string | null; onChange: (startsAt: string | null) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const name = useId();
  const today = localDate(timezone);
  const [date, setDate] = useState(initialDate && initialDate > today ? initialDate : today);
  const times = useQuery({
    // Kept under the appointments key, so a change made elsewhere refreshes the open times too.
    queryKey: ["appointments", businessId, "openings", target, date],
    queryFn: () => requestJson<OpenTimes>(`/api/appointments/openings?${new URLSearchParams({ businessId, date, ...target }).toString()}`),
    enabled: Boolean(date),
    staleTime: 0,
  });
  const time = new Intl.DateTimeFormat(i18n.language, { hour: "numeric", minute: "2-digit", timeZone: times.data?.timezone ?? timezone });
  const day = new Intl.DateTimeFormat(i18n.language, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const openings = times.data?.openings ?? [];
  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        {t("appointments.date")}
        <Input className="font-normal" min={today} onChange={(event) => { setDate(event.target.value); onChange(null); }} required type="date" value={date} />
      </label>
      {date ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-medium">{t("appointments.openTimes")}</legend>
          {times.isLoading ? <Skeleton className="h-20 rounded-xl" />
            : times.isError ? <p className="text-sm text-destructive" role="alert">{t("appointments.openTimesFailed")}</p>
            : !openings.length ? <p className="text-sm text-muted-foreground" role="status">{t(times.data?.calendarReady === false ? "appointments.calendarNotReady" : "appointments.noOpenTimes", { day: day.format(new Date(`${date}T12:00:00Z`)) })}</p>
            : (
              <div className="grid max-h-48 grid-cols-3 gap-2 overflow-y-auto p-1 sm:grid-cols-4">
                {openings.map((startsAt) => (
                  <label className={cn("flex min-h-11 cursor-pointer items-center justify-center rounded-xl border border-input bg-card px-2 text-sm tabular-nums has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 sm:min-h-9", value === startsAt ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")} key={startsAt}>
                    <input checked={value === startsAt} className="sr-only" name={name} onChange={() => onChange(startsAt)} type="radio" value={startsAt} />
                    {time.format(new Date(startsAt))}
                  </label>
                ))}
              </div>
            )}
        </fieldset>
      ) : null}
    </div>
  );
}
