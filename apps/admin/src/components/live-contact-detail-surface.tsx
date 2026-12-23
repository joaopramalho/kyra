"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Calendar, Ellipsis, MessageSquare, ShieldBan, ShieldCheck, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { PhoneLink } from "@/components/phone-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { CallRow } from "@/components/call-row";
import { EmptyState, LoadError } from "@/components/load-error";
import { selectActiveBusiness } from "@/lib/active-business";
import { formatRelativeTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson, requestStatus } from "@/lib/request-json";

type Business = { businessId: string; name: string; active: boolean; role: string };
type Detail = {
  contact: {
    id: string;
    legacyConvexId: string | null;
    name: string | null;
    phone: string | null;
    email: string | null;
    timezone: string | null;
    preferredLocale: string | null;
    smsConsentStatus: string | null;
    smsConsentUpdatedAt: string | null;
    smsConsentSource: string | null;
    operatorBlockedAt: string | null;
    createdAt: string;
  } | null;
  calls: Array<{ id: string; status: string; disposition: string | null; transport: string; startedAt: string; endedAt: string | null; providerDurationSeconds: number | null }>;
  messages: Array<{ id: string; conversationId: string; direction: string; channel: string; body: string; status: string; createdAt: string }>;
  appointments: Array<{ id: string; startsAt: string; endsAt: string; timezone: string; status: string; sourceChannel: string; calendarSyncState: string; serviceName: string; staffName: string }>;
  activityCounts: { calls: number; messages: number; appointments: number; conversations: number };
};

function dateTime(value: string, locale: string, dateOnly = false): string {
  return new Intl.DateTimeFormat(locale, dateOnly ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function appointmentStatusVariant(status: string): "default" | "secondary" | "destructive" {
  if (["cancelled", "canceled"].includes(status.toLowerCase())) return "destructive";
  if (["confirmed", "completed"].includes(status.toLowerCase())) return "default";
  return "secondary";
}

function humanize(value: string): string {
  return value.trim().replace(/[_:]+/g, " ").replace(/\s+/g, " ").toLowerCase().replace(/^\w/, (character) => character.toUpperCase());
}

function appointmentStatusLabel(status: string, t: ReturnType<typeof useTranslation<"contacts">>["t"]): string {
  const key = status.toLowerCase();
  if (key === "booked") return t("detail.appointments.booked");
  if (key === "confirmed") return t("detail.appointments.confirmed");
  if (key === "completed") return t("detail.appointments.completed");
  if (key === "cancelled" || key === "canceled") return t("detail.appointments.cancelled");
  if (key === "pending") return t("detail.appointments.pending");
  return humanize(status);
}

export function LiveContactDetailSurface({ contactId }: { contactId: string }) {
  const { i18n, t } = useTranslation("contacts");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [blockDialogOpen, setBlockDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const canMutate = business ? ["business_owner", "business_admin"].includes(business.role) : false;
  const detail = useQuery({
    queryKey: ["contact", business?.businessId, contactId],
    queryFn: () => requestJson<Detail>(`/api/contacts/${encodeURIComponent(contactId)}?businessId=${encodeURIComponent(business!.businessId)}`),
    enabled: Boolean(business?.businessId),
  });
  const updateBlock = useMutation({
    onError: () => toast.error(t("table.actions.blockFailed")),
    mutationFn: (blocked: boolean) => requestJson(`/api/contacts/${encodeURIComponent(contactId)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PATCH", body: JSON.stringify({ smsBlocked: blocked }) }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["contact", business?.businessId, contactId] }),
  });
  const remove = useMutation({
    onError: (error) => toast.error(error instanceof Error ? error.message : t("table.actions.deleteFailed")),
    mutationFn: () => requestJson(`/api/contacts/${encodeURIComponent(contactId)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "DELETE" }),
    onSuccess: () => router.push("/contacts"),
  });

  if (businesses.isLoading || detail.isLoading) return <DetailSkeleton />;
  const data = detail.data;
  if (businesses.isError || (detail.isError && requestStatus(detail.error) !== 404)) {
    return <div className="flex flex-col gap-6"><BackLink label={t("detail.backToList")} /><LoadError onRetry={() => void (businesses.isError ? businesses.refetch() : detail.refetch())} retrying={detail.isFetching} title={t("detail.loadFailed")} /></div>;
  }
  if (!data?.contact) {
    return <div className="flex flex-col gap-6"><BackLink label={t("detail.backToList")} /><EmptyState title={t("detail.notFound")}>{t("detail.notFoundDescription")}</EmptyState></div>;
  }
  const contact = data.contact;
  const phone = contact.phone ? formatPhoneNumberDisplay(contact.phone, i18n.language) : null;
  const upcoming = data.appointments.filter((visit) => Date.parse(visit.endsAt) >= Date.now() && !visit.status.startsWith("cancel")).reverse();

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-5">
        <BackLink label={t("detail.backToList")} />
        <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="type-page-title ph-mask min-w-0 break-words">{contact.name ?? phone ?? t("detail.unknownContact")}</h1>
              {contact.operatorBlockedAt ? <Badge variant="destructive">{t("detail.blocking.badge")}</Badge> : null}
            </div>
            <p className="mt-1 text-[15px] text-muted-foreground">{t("detail.summary", { calls: t("table.calls", { count: data.activityCounts.calls }), visits: t("table.visits", { count: data.activityCounts.appointments }), date: dateTime(contact.createdAt, i18n.language, true) })}</p>
            {contact.email ? <a className="ph-mask mt-1 inline-block text-[15px] break-all text-primary underline-offset-4 hover:underline" href={`mailto:${contact.email}`}>{contact.email}</a> : null}
            {contact.operatorBlockedAt ? <p className="mt-2 text-sm text-muted-foreground">{t("detail.blocking.blockedAtInline", { time: dateTime(contact.operatorBlockedAt, i18n.language) })}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {phone && contact.phone ? <PhoneLink className="ph-mask max-sm:h-11 max-sm:flex-1" phone={contact.phone}>{phone}</PhoneLink> : <p className="text-sm text-muted-foreground">{t("table.hiddenNumber")}</p>}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button aria-label={t("table.actions.moreOptions")} className="max-sm:size-11" size="icon" variant="outline" />}><Ellipsis /></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-48">
                <DropdownMenuItem disabled={!canMutate} onClick={() => setBlockDialogOpen(true)}>{contact.operatorBlockedAt ? <ShieldCheck /> : <ShieldBan />}{contact.operatorBlockedAt ? t("detail.blocking.unblockAction") : t("detail.blocking.blockAction")}</DropdownMenuItem>
                <DropdownMenuItem disabled={!canMutate} onClick={() => setDeleteDialogOpen(true)} variant="destructive"><Trash2 />{t("table.actions.deleteContact")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
      </div>

      {upcoming.length ? (
        <section aria-labelledby="customer-visits" className="flex flex-col gap-3">
          <h2 className="type-section-title" id="customer-visits">{t("detail.upcomingTitle")}</h2>
          <Surface className="divide-y overflow-hidden">{upcoming.map((visit) => <VisitRow key={visit.id} locale={i18n.language} visit={visit} />)}</Surface>
        </section>
      ) : null}

      <section aria-labelledby="customer-history" className="flex flex-col gap-3">
        <h2 className="type-section-title" id="customer-history">{t("detail.historyTitle")}</h2>
        <History data={data} locale={i18n.language} />
      </section>

      <ConfirmActionDialog cancelLabel={t("detail.blocking.cancel")} confirmLabel={contact.operatorBlockedAt ? t("detail.blocking.unblockConfirm") : t("detail.blocking.blockConfirm")} confirmVariant={contact.operatorBlockedAt ? "default" : "destructive"} description={contact.operatorBlockedAt ? t("detail.blocking.unblockDescription") : t("detail.blocking.blockDescription")} onConfirm={async () => { await updateBlock.mutateAsync(!contact.operatorBlockedAt); }} onOpenChange={(open) => { if (!updateBlock.isPending) setBlockDialogOpen(open); }} open={blockDialogOpen} pending={updateBlock.isPending} title={contact.operatorBlockedAt ? t("detail.blocking.unblockTitle") : t("detail.blocking.blockTitle")} />
      <ConfirmDeleteDialog cancelLabel={t("table.actions.deleteCancel")} confirmLabel={t("table.actions.deleteConfirm")} description={t("table.actions.deleteDescription")} onConfirm={async () => { await remove.mutateAsync(); }} onOpenChange={(open) => { if (!remove.isPending) setDeleteDialogOpen(open); }} open={deleteDialogOpen} pending={remove.isPending} title={t("table.actions.deleteTitle")} />
    </div>
  );
}

function BackLink({ label }: { label: string }) {
  return <Link className="type-body-muted inline-flex w-fit items-center gap-1.5 transition-colors hover:text-foreground" href="/contacts"><ArrowLeft className="size-4" />{label}</Link>;
}

function VisitRow({ visit, locale }: { visit: Detail["appointments"][number]; locale: string }) {
  const { t } = useTranslation("contacts");
  return (
    <div className="flex items-start gap-3 px-4 py-3.5 sm:px-5">
      <Calendar aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium">{visit.serviceName}</p>
        <p className="text-sm text-muted-foreground">{t("detail.visitLine", { time: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "short", timeZone: visit.timezone }).format(new Date(visit.startsAt)), staff: visit.staffName })}</p>
      </div>
      <Badge variant={appointmentStatusVariant(visit.status)}>{appointmentStatusLabel(visit.status, t)}</Badge>
    </div>
  );
}

function History({ data, locale }: { data: Detail; locale: string }) {
  const { t } = useTranslation("contacts");
  const rows = useMemo(() => [
    ...data.calls.map((call) => ({ id: call.id, timestamp: call.startedAt, node: <CallRow call={{ ...call, contactName: t("detail.activity.callInbound"), contactPhone: null }} timeFormat={{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }} /> })),
    ...data.appointments.map((visit) => ({ id: visit.id, timestamp: visit.startsAt, node: <VisitRow locale={locale} visit={visit} /> })),
    ...data.messages.map((message) => ({ id: message.id, timestamp: message.createdAt, node: (
      <div className="flex items-start gap-3 px-4 py-3.5 sm:px-5">
        <MessageSquare aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1"><p className="text-[15px] font-medium">{t(message.channel === "email" ? message.direction === "outbound" ? "detail.activity.emailOutbound" : "detail.activity.emailInbound" : message.direction === "outbound" ? "detail.activity.smsOutbound" : "detail.activity.smsInbound")}</p><p className="ph-mask line-clamp-2 text-sm break-words text-muted-foreground">{message.body}</p></div>
        <span className="shrink-0 text-sm text-muted-foreground">{formatRelativeTime(message.createdAt, locale)}</span>
      </div>
    ) })),
  ].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)), [data.appointments, data.calls, data.messages, locale, t]);
  if (!rows.length) return <EmptyState title={t("detail.activity.empty")} />;
  return <Surface className="divide-y overflow-hidden">{rows.map((row) => <div key={row.id}>{row.node}</div>)}</Surface>;
}

function DetailSkeleton() {
  return <div className="flex flex-col gap-8"><div className="flex flex-col gap-4"><Skeleton className="h-5 w-24" /><Skeleton className="h-9 w-64" /></div><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-80 rounded-xl" /></div>;
}
