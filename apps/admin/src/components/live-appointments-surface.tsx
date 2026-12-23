"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { MapPin } from "lucide-react";
import { toast } from "sonner";

import { EmptyState, LoadError } from "@/components/load-error";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { selectActiveBusiness } from "@/lib/active-business";
import { dayKey, formatDayHeading } from "@/lib/duration";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { PhoneLink } from "@/components/phone-link";
import { requestJson } from "@/lib/request-json";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { cn } from "@/lib/utils";

type Business = { businessId: string; name: string; role: string; active: boolean };
type Address = { line1?: string; unit?: string; city?: string; region?: string; postalCode?: string; country?: string; instructions?: string };
type Appointment = {
  id: string; contactId?: string | null; startsAt: string; endsAt: string; timezone: string; status: string;
  calendarSyncState: string; intakeCompletionStatus?: string; serviceLocation?: Address | null; intakeAnswers?: Record<string, string> | null;
  contactName: string | null; contactPhone?: string | null; serviceName: string; staffName: string;
};

const addressFields = ["line1", "unit", "city", "region", "postalCode", "country", "instructions"] as const;
const isCancelled = (status: string) => status === "cancelled" || status === "canceled";

export function LiveAppointmentsSurface() {
  const { t, i18n } = useTranslation("common");
  const queryClient = useQueryClient();
  const [range, setRange] = useState<"upcoming" | "past">("upcoming");
  const [editing, setEditing] = useState<Appointment | null>(null);
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const businessId = business?.businessId;
  const refetchInterval = useLiveRefresh(businessId, "appointments", "appointment.updated");
  const appointments = useQuery({
    queryKey: range === "past" ? ["appointments", businessId, "past"] : ["appointments", businessId],
    queryFn: () => requestJson<{ appointments: Appointment[] }>(`/api/appointments?businessId=${encodeURIComponent(businessId!)}${range === "past" ? "&range=past" : ""}`),
    enabled: Boolean(business),
    refetchInterval,
  });
  const rows = appointments.data?.appointments ?? [];
  const canEdit = Boolean(business && ["business_owner", "business_admin", "scheduler"].includes(business.role));
  const days = new Map<string, Appointment[]>();
  for (const row of rows) {
    const key = dayKey(row.startsAt, row.timezone);
    days.set(key, [...(days.get(key) ?? []), row]);
  }
  const booked = rows.filter((row) => !isCancelled(row.status)).length;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        actions={
          <div aria-label={t("appointments.range")} className="flex gap-1" role="group">
            {(["upcoming", "past"] as const).map((value) => (
              <button aria-pressed={range === value} className="h-9 rounded-full px-3.5 text-sm font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-foreground aria-pressed:text-background" key={value} onClick={() => setRange(value)} type="button">{t(`appointments.${value}`)}</button>
            ))}
          </div>
        }
        description={appointments.data && range === "upcoming" && booked > 0 ? t("appointments.summary", { count: booked }) : t("appointments.pageDescription")}
        title={t("appointments.title")}
      />
      {businesses.isError || (appointments.isError && !appointments.data)
        ? <LoadError onRetry={() => void (businesses.isError ? businesses.refetch() : appointments.refetch())} retrying={businesses.isFetching || appointments.isFetching} title={t("appointments.unavailable")} />
        : businesses.isLoading || appointments.isLoading ? <div className="flex flex-col gap-3"><Skeleton className="h-6 w-32" /><Skeleton className="h-64 rounded-xl" /></div>
        : !rows.length ? <EmptyState title={t(range === "past" ? "appointments.emptyPast" : "appointments.empty")}>{t(range === "past" ? "appointments.emptyPastHint" : "appointments.emptyHint")}</EmptyState>
        : [...days].map(([key, visits]) => (
          <section className="flex flex-col gap-2" key={key}>
            <h2 className="type-item-title">{formatDayHeading(visits[0]!.startsAt, i18n.language, visits[0]!.timezone)}</h2>
            <Surface className="divide-y overflow-hidden">
              {visits.map((visit) => <Visit key={visit.id} onEdit={canEdit && range === "upcoming" && !isCancelled(visit.status) && (visit.serviceLocation || visit.intakeCompletionStatus === "pending_follow_up") ? () => setEditing(visit) : undefined} visit={visit} />)}
            </Surface>
          </section>
        ))}
      <Dialog onOpenChange={(open) => { if (!open) setEditing(null); }} open={editing !== null}>
        {editing && businessId ? <AddressDialog appointment={editing} businessId={businessId} onSaved={() => { setEditing(null); toast.success(t("appointments.locationSaved")); void queryClient.invalidateQueries({ queryKey: ["appointments", businessId] }); }} /> : null}
      </Dialog>
    </div>
  );
}

function Visit({ visit, onEdit }: { visit: Appointment; onEdit?: (() => void) | undefined }) {
  const { t, i18n } = useTranslation("common");
  const time = new Intl.DateTimeFormat(i18n.language, { hour: "numeric", minute: "2-digit", timeZone: visit.timezone });
  const address = visit.serviceLocation;
  const addressText = address ? [[address.line1, address.unit].filter(Boolean).join(" "), address.city, [address.region, address.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "";
  const answers = Object.entries(visit.intakeAnswers ?? {}).filter(([key]) => key !== "customerName" && key !== "callbackPhone");
  const cancelled = isCancelled(visit.status);
  const name = visit.contactName ?? t("appointments.unknownContact");
  return (
    <article className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:gap-6 sm:px-5">
      <p className={cn("shrink-0 text-[15px] font-semibold tabular-nums sm:w-36", cancelled && "text-muted-foreground line-through")}>{time.formatRange(new Date(visit.startsAt), new Date(visit.endsAt ?? visit.startsAt))}</p>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="ph-mask min-w-0 text-[15px] font-medium break-words">{visit.contactId ? <Link className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" href={`/contacts/${visit.contactId}`}>{name}</Link> : name}</h3>
          <Badge className={cancelled ? undefined : "bg-success-soft text-success"} variant={cancelled ? "destructive" : "secondary"}>{t(`appointments.statuses.${visit.status}`, { defaultValue: visit.status })}</Badge>
        </div>
        <p className="mt-0.5 text-[15px] break-words">{t("appointments.serviceWithStaff", { service: visit.serviceName, staff: visit.staffName })}</p>
        <p className="ph-mask mt-1.5 flex items-start gap-1.5 text-sm break-words text-muted-foreground"><MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{addressText || t("appointments.noAddress")}</p>
        {address?.instructions ? <p className="ph-mask mt-1 text-sm break-words text-muted-foreground">{t("appointments.instructionsLine", { text: address.instructions })}</p> : null}
        {answers.map(([key, value]) => <p className="ph-mask mt-1 text-sm break-words text-muted-foreground" key={key}>{t("appointments.answerLine", { question: key.replaceAll(/([A-Z])/g, " $1").replaceAll("_", " ").toLowerCase().replace(/^\s*\w/, (letter) => letter.toUpperCase()), answer: value })}</p>)}
        {visit.calendarSyncState === "error" || visit.calendarSyncState === "failed" ? <p className="mt-2 text-sm text-destructive">{t("appointments.calendarProblem")}</p> : null}
        {visit.intakeCompletionStatus === "pending_follow_up" && !cancelled ? <p className="mt-2 w-fit rounded-xl bg-signal-soft px-3 py-1.5 text-sm">{t("appointments.detailsMissing")}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-start gap-2">
        {visit.contactPhone ? <PhoneLink className="ph-mask max-sm:h-11" phone={visit.contactPhone} size="sm" variant="outline">{formatPhoneNumberDisplay(visit.contactPhone, i18n.language)}</PhoneLink> : null}
        {onEdit ? <Button className="max-sm:h-11" onClick={onEdit} size="sm" variant="ghost">{t("appointments.editAddress")}</Button> : null}
      </div>
    </article>
  );
}

function AddressDialog({ appointment, businessId, onSaved }: { appointment: Appointment; businessId: string; onSaved: () => void }) {
  const { t } = useTranslation("common");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const required = new Set<string>(["line1", "city", "country"]);
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t("appointments.editAddress")}</DialogTitle>
        <DialogDescription>{t("appointments.editAddressHint", { name: appointment.contactName ?? t("appointments.unknownContact") })}</DialogDescription>
      </DialogHeader>
      <form className="grid grid-cols-2 gap-4" onSubmit={async (event) => {
        event.preventDefault();
        setSaving(true); setFailed(false);
        const form = new FormData(event.currentTarget);
        const serviceLocation = Object.fromEntries(addressFields.map((key) => [key, String(form.get(key) ?? "").trim()] as const).filter(([key, value]) => required.has(key) || Boolean(value)));
        try {
          await requestJson(`/api/appointments/${encodeURIComponent(appointment.id)}?businessId=${encodeURIComponent(businessId)}`, { method: "PATCH", body: JSON.stringify({ serviceLocation }) });
          onSaved();
        } catch { setFailed(true); } finally { setSaving(false); }
      }}>
        {addressFields.map((key) => (
          <label className={cn("flex flex-col gap-1.5 text-sm font-medium", (key === "line1" || key === "instructions") && "col-span-2")} key={key}>
            {t(key === "line1" ? "appointments.address" : `appointments.${key}`)}
            <Input className="ph-mask font-normal" defaultValue={appointment.serviceLocation?.[key] ?? (key === "country" ? "US" : "")} maxLength={key === "country" ? 2 : undefined} name={key} required={required.has(key)} />
          </label>
        ))}
        {failed ? <p className="col-span-2 text-sm text-destructive" role="alert">{t("appointments.locationSaveFailed")}</p> : null}
        <Button className="col-span-2 justify-self-end" loading={saving} loadingLabel={t("appointments.saving")} type="submit">{t("appointments.saveLocation")}</Button>
      </form>
    </DialogContent>
  );
}
