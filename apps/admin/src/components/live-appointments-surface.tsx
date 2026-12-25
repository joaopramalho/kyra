"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CalendarPlus, MapPin } from "lucide-react";
import { toast } from "sonner";

import { formatServiceAddress, serviceAddressMapUrl, type ServiceAddress } from "@lobbystack/shared";
import { AddressFields, readAddress } from "@/components/appointments/address-fields";
import { NewAppointmentDialog } from "@/components/appointments/new-appointment-dialog";
import { OpenTimePicker, localDate } from "@/components/appointments/open-time-picker";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { EmptyState, LoadError } from "@/components/load-error";
import { FilterTabs } from "@/components/filter-tabs";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { selectActiveBusiness } from "@/lib/active-business";
import { dayKey, formatDayHeading } from "@/lib/duration";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { VisitStatusBadge } from "@/components/visit-status";
import { PhoneLink } from "@/components/phone-link";
import { requestJson } from "@/lib/request-json";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { cn } from "@/lib/utils";

type Business = { businessId: string; name: string; role: string; active: boolean };
type Appointment = {
  id: string; contactId?: string | null; startsAt: string; endsAt: string; timezone: string; status: string;
  calendarSyncState: string; intakeCompletionStatus?: string; serviceLocation?: Partial<ServiceAddress> | null; intakeAnswers?: Record<string, string> | null;
  contactName: string | null; contactPhone?: string | null; serviceName: string; staffName: string;
};

const isCancelled = (status: string) => status === "cancelled" || status === "canceled";

const appointmentUrl = (id: string, businessId: string) => `/api/appointments/${encodeURIComponent(id)}?businessId=${encodeURIComponent(businessId)}`;

export function LiveAppointmentsSurface() {
  const { t, i18n } = useTranslation("common");
  const queryClient = useQueryClient();
  const [range, setRange] = useState<"upcoming" | "past">("upcoming");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [moving, setMoving] = useState<Appointment | null>(null);
  const [cancelling, setCancelling] = useState<Appointment | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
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
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["appointments", businessId] });
  const booked = rows.filter((row) => !isCancelled(row.status)).length;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        actions={<>
          <FilterTabs label={t("appointments.range")} onChange={setRange} options={(["upcoming", "past"] as const).map((value) => ({ value, label: t(`appointments.${value}`) }))} value={range} />
          {canEdit ? <Button className="max-sm:h-11" onClick={() => setCreating(true)}><CalendarPlus aria-hidden="true" />{t("appointments.new")}</Button> : null}
        </>}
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
              {visits.map((visit) => {
                const open = canEdit && range === "upcoming" && !isCancelled(visit.status);
                return <Visit
                  key={visit.id}
                  onCancel={open ? () => setCancelling(visit) : undefined}
                  onEdit={open && (visit.serviceLocation || visit.intakeCompletionStatus === "pending_follow_up") ? () => setEditing(visit) : undefined}
                  onReschedule={open ? () => setMoving(visit) : undefined}
                  visit={visit}
                />;
              })}
            </Surface>
          </section>
        ))}
      <Dialog onOpenChange={setCreating} open={creating}>
        {creating && businessId ? <NewAppointmentDialog businessId={businessId} onSaved={() => { setCreating(false); setRange("upcoming"); toast.success(t("appointments.created")); refresh(); }} /> : null}
      </Dialog>
      <Dialog onOpenChange={(open) => { if (!open) setEditing(null); }} open={editing !== null}>
        {editing && businessId ? <AddressDialog appointment={editing} businessId={businessId} onSaved={() => { setEditing(null); toast.success(t("appointments.locationSaved")); refresh(); }} /> : null}
      </Dialog>
      <Dialog onOpenChange={(open) => { if (!open) setMoving(null); }} open={moving !== null}>
        {moving && businessId ? <RescheduleDialog appointment={moving} businessId={businessId} onSaved={() => { setMoving(null); toast.success(t("appointments.rescheduled")); refresh(); }} /> : null}
      </Dialog>
      <ConfirmActionDialog
        cancelLabel={t("appointments.keep")}
        confirmLabel={t("appointments.cancelConfirm")}
        confirmVariant="destructive"
        description={t("appointments.cancelBody", { name: cancelling?.contactName ?? t("appointments.unknownContact") })}
        onConfirm={async () => {
          if (!cancelling || !businessId) return;
          setCancelPending(true);
          try {
            await requestJson(appointmentUrl(cancelling.id, businessId), { method: "PATCH", body: JSON.stringify({ action: "cancel" }) });
            toast.success(t("appointments.canceled"));
            refresh();
          } catch (error) {
            toast.error(t("appointments.cancelFailed"));
            throw error;
          } finally { setCancelPending(false); }
        }}
        onOpenChange={(open) => { if (!open) setCancelling(null); }}
        open={cancelling !== null}
        pending={cancelPending}
        title={t("appointments.cancelTitle")}
      />
    </div>
  );
}

function Visit({ visit, onEdit, onReschedule, onCancel }: { visit: Appointment; onEdit?: (() => void) | undefined; onReschedule?: (() => void) | undefined; onCancel?: (() => void) | undefined }) {
  const { t, i18n } = useTranslation("common");
  const time = new Intl.DateTimeFormat(i18n.language, { hour: "numeric", minute: "2-digit", timeZone: visit.timezone });
  const address = visit.serviceLocation;
  const addressText = formatServiceAddress(address);
  const mapUrl = serviceAddressMapUrl(address);
  const answers = Object.entries(visit.intakeAnswers ?? {}).filter(([key]) => key !== "customerName" && key !== "callbackPhone");
  const cancelled = isCancelled(visit.status);
  const name = visit.contactName ?? t("appointments.unknownContact");
  return (
    <article className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:gap-6 sm:px-5">
      <p className={cn("shrink-0 text-[15px] font-semibold tabular-nums sm:w-36", cancelled && "text-muted-foreground line-through")}>{time.formatRange(new Date(visit.startsAt), new Date(visit.endsAt ?? visit.startsAt))}</p>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="ph-mask min-w-0 text-[15px] font-medium break-words">{visit.contactId ? <Link className="relative before:absolute before:-inset-x-1 before:-inset-y-3 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" href={`/contacts/${visit.contactId}`}>{name}</Link> : name}</h3>
          <VisitStatusBadge status={visit.status} />
        </div>
        <p className="mt-0.5 text-[15px] break-words">{t("appointments.serviceWithStaff", { service: visit.serviceName, staff: visit.staffName })}</p>
        <p className="ph-mask mt-1.5 flex items-start gap-1.5 text-sm break-words text-muted-foreground"><MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{mapUrl
          ? <a aria-label={t("appointments.openMap", { address: addressText })} className="relative rounded-sm underline underline-offset-4 outline-none before:absolute before:-inset-x-1 before:-inset-y-2.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" href={mapUrl} rel="noreferrer" target="_blank">{addressText}</a>
          : addressText || t("appointments.noAddress")}</p>
        {address?.instructions ? <p className="ph-mask mt-1 text-sm break-words text-muted-foreground">{t("appointments.instructionsLine", { text: address.instructions })}</p> : null}
        {answers.map(([key, value]) => <p className="ph-mask mt-1 text-sm break-words text-muted-foreground" key={key}>{t("appointments.answerLine", { question: key.replaceAll(/([A-Z])/g, " $1").replaceAll("_", " ").toLowerCase().replace(/^\s*\w/, (letter) => letter.toUpperCase()), answer: value })}</p>)}
        {visit.calendarSyncState === "error" || visit.calendarSyncState === "failed" ? <p className="mt-2 text-sm text-destructive">{t("appointments.calendarProblem")}</p> : null}
        {visit.intakeCompletionStatus === "pending_follow_up" && !cancelled ? <p className="mt-2 w-fit rounded-xl bg-signal-soft px-3 py-1.5 text-sm">{t("appointments.detailsMissing")}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-start gap-2">
        {visit.contactPhone ? <PhoneLink className="ph-mask max-sm:h-11" phone={visit.contactPhone} size="sm" variant="outline">{formatPhoneNumberDisplay(visit.contactPhone, i18n.language)}</PhoneLink> : null}
        {onEdit ? <Button className="max-sm:h-11" onClick={onEdit} size="sm" variant="ghost">{t("appointments.editAddress")}</Button> : null}
        {onReschedule ? <Button className="max-sm:h-11" onClick={onReschedule} size="sm" variant="outline">{t("appointments.reschedule")}</Button> : null}
        {onCancel ? <Button className="max-sm:h-11" onClick={onCancel} size="sm" variant="ghost">{t("appointments.cancel")}</Button> : null}
      </div>
    </article>
  );
}

function AddressDialog({ appointment, businessId, onSaved }: { appointment: Appointment; businessId: string; onSaved: () => void }) {
  const { t } = useTranslation("common");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t("appointments.editAddress")}</DialogTitle>
        <DialogDescription>{t("appointments.editAddressHint", { name: appointment.contactName ?? t("appointments.unknownContact") })}</DialogDescription>
      </DialogHeader>
      <form className="grid grid-cols-2 gap-4" onSubmit={async (event) => {
        event.preventDefault();
        setSaving(true); setFailed(false);
        const serviceLocation = readAddress(new FormData(event.currentTarget));
        try {
          await requestJson(appointmentUrl(appointment.id, businessId), { method: "PATCH", body: JSON.stringify({ serviceLocation }) });
          onSaved();
        } catch { setFailed(true); } finally { setSaving(false); }
      }}>
        <AddressFields address={appointment.serviceLocation} />
        {failed ? <p className="col-span-2 text-sm text-destructive" role="alert">{t("appointments.locationSaveFailed")}</p> : null}
        <Button className="col-span-2 justify-self-end" loading={saving} loadingLabel={t("appointments.saving")} type="submit">{t("appointments.saveLocation")}</Button>
      </form>
    </DialogContent>
  );
}

function RescheduleDialog({ appointment, businessId, onSaved }: { appointment: Appointment; businessId: string; onSaved: () => void }) {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
  const [startsAt, setStartsAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<"unavailable" | "other" | null>(null);
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{t("appointments.reschedule")}</DialogTitle>
        <DialogDescription>{t("appointments.rescheduleHint", { name: appointment.contactName ?? t("appointments.unknownContact"), timezone: appointment.timezone })}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={async (event) => {
        event.preventDefault();
        if (!startsAt) return;
        setSaving(true); setFailure(null);
        try {
          await requestJson(appointmentUrl(appointment.id, businessId), { method: "PATCH", body: JSON.stringify({ action: "reschedule", startsAt }) });
          onSaved();
        } catch (error) {
          const taken = (error as { code?: string }).code === "time_unavailable";
          setFailure(taken ? "unavailable" : "other");
          // Someone else took it since the list loaded: show what is still open.
          if (taken) { setStartsAt(null); void queryClient.invalidateQueries({ queryKey: ["appointments", businessId, "openings"] }); }
        } finally { setSaving(false); }
      }}>
        <OpenTimePicker businessId={businessId} initialDate={localDate(appointment.timezone, new Date(appointment.startsAt))} onChange={setStartsAt} target={{ appointmentId: appointment.id }} timezone={appointment.timezone} value={startsAt} />
        {failure ? <p className="text-sm text-destructive" role="alert">{t(failure === "unavailable" ? "appointments.timeTaken" : "appointments.rescheduleFailed")}</p> : null}
        <Button className="self-end" disabled={!startsAt} loading={saving} loadingLabel={t("appointments.saving")} type="submit">{t("appointments.saveTime")}</Button>
      </form>
    </DialogContent>
  );
}
