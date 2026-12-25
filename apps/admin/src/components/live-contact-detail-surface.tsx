"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calendar, Ellipsis, Mail, MessageSquare, Pencil, RotateCcw, ShieldBan, ShieldCheck, ThumbsDown, Trash2, Trophy, UsersRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { BackLink } from "@/components/back-link";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { ContactDetailsDialog, type ContactDetails } from "@/components/contact-details-dialog";
import { LeadStatusBadge, type LeadStatus } from "@/components/lead-status";
import { VisitStatusBadge } from "@/components/visit-status";
import { PhoneLink } from "@/components/phone-link";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { CallRow } from "@/components/call-row";
import { EmptyState, LoadError } from "@/components/load-error";
import { selectActiveBusiness } from "@/lib/active-business";
import { formatRelativeTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson, requestStatus } from "@/lib/request-json";
import { usePageTitle } from "@/lib/use-page-title";

type Business = { businessId: string; name: string; active: boolean; role: string };
type Detail = {
  leadStatus: LeadStatus | null;
  notes?: string | null;
  samePerson: { id: string; name: string | null; phone: string | null; email: string | null; reason: "phone" | "name" } | null;
  emails: Array<{ id: string; subject: string; status: string; receivedAt: string | null; createdAt: string }>;
  emailInbox: boolean;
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

export function LiveContactDetailSurface({ contactId }: { contactId: string }) {
  const { i18n, t } = useTranslation("contacts");
  usePageTitle(t("page.title"));
  const router = useRouter();
  const queryClient = useQueryClient();
  const [blockDialogOpen, setBlockDialogOpen] = useState(false);
  const [combineDialogOpen, setCombineDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const canMutate = business ? ["business_owner", "business_admin"].includes(business.role) : false;
  const canDecide = canMutate || business?.role === "scheduler";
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
  const patch = (body: unknown) => requestJson<{ contactId: string }>(`/api/contacts/${encodeURIComponent(contactId)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PATCH", body: JSON.stringify(body) });
  const decide = useMutation({
    onError: () => toast.error(t("outcome.failed")),
    mutationFn: (outcome: "won" | "lost" | null) => patch({ outcome }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["contact", business?.businessId, contactId] });
      void queryClient.invalidateQueries({ queryKey: ["contacts", business?.businessId] });
    },
  });
  const combine = useMutation({
    onError: () => toast.error(t("samePerson.failed")),
    mutationFn: (otherId: string) => patch({ combineWith: otherId }),
    onSuccess: (result) => {
      setCombineDialogOpen(false);
      toast.success(t("samePerson.done"));
      void queryClient.invalidateQueries({ queryKey: ["contacts", business?.businessId] });
      // The caller's record is the one that stays, which may be the other one.
      if (result.contactId === contactId) void queryClient.invalidateQueries({ queryKey: ["contact", business?.businessId, contactId] });
      else router.replace(`/contacts/${result.contactId}`);
    },
  });
  const saveDetails = async (details: ContactDetails) => {
    await patch(details);
    setEditing(false);
    toast.success(t("edit.saved"));
    void queryClient.invalidateQueries({ queryKey: ["contact", business?.businessId, contactId] });
    void queryClient.invalidateQueries({ queryKey: ["contacts", business?.businessId] });
  };
  const remove = useMutation({
    onError: (error) => toast.error(error instanceof Error ? error.message : t("table.actions.deleteFailed")),
    mutationFn: () => requestJson(`/api/contacts/${encodeURIComponent(contactId)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["contacts", business?.businessId] });
      router.push("/contacts");
    },
  });

  if (businesses.isLoading || detail.isLoading) return <DetailSkeleton />;
  const data = detail.data;
  if (businesses.isError || (detail.isError && requestStatus(detail.error) !== 404)) {
    return <div className="flex flex-col gap-6"><BackLink href="/contacts">{t("detail.backToList")}</BackLink><LoadError onRetry={() => void (businesses.isError ? businesses.refetch() : detail.refetch())} retrying={detail.isFetching} title={t("detail.loadFailed")} /></div>;
  }
  if (!data?.contact) {
    return <div className="flex flex-col gap-6"><BackLink href="/contacts">{t("detail.backToList")}</BackLink><EmptyState title={t("detail.notFound")}>{t("detail.notFoundDescription")}</EmptyState></div>;
  }
  const contact = data.contact;
  const phone = contact.phone ? formatPhoneNumberDisplay(contact.phone, i18n.language) : null;
  const upcoming = data.appointments.filter((visit) => Date.parse(visit.endsAt) >= Date.now() && !visit.status.startsWith("cancel")).reverse();

  const removed = data.leadStatus === "removed";
  const decided = data.leadStatus === "won" || data.leadStatus === "lost" || removed;
  const match = data.samePerson;
  const matchContact = match ? match.email ?? (match.phone ? formatPhoneNumberDisplay(match.phone, i18n.language) : "") : "";
  const matchName = match?.name ? t("samePerson.person", { name: match.name, contact: matchContact }) : matchContact;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-5">
        <BackLink href="/contacts">{t("detail.backToList")}</BackLink>
        <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="type-page-title ph-mask min-w-0 break-words">{contact.name ?? phone ?? t("detail.unknownContact")}</h1>
              {data.leadStatus ? <LeadStatusBadge status={data.leadStatus} /> : null}
            </div>
            <p className="mt-1 text-[15px] text-muted-foreground">{data.activityCounts.calls || data.activityCounts.appointments ? t("detail.summary", { calls: t("table.calls", { count: data.activityCounts.calls }), visits: t("table.visits", { count: data.activityCounts.appointments }), date: dateTime(contact.createdAt, i18n.language, true) }) : t("detail.firstContact", { date: dateTime(contact.createdAt, i18n.language, true) })}</p>
            {contact.email ? <a className="ph-mask mt-1 inline-block text-[15px] break-all text-primary underline-offset-4 hover:underline" href={`mailto:${contact.email}`}>{contact.email}</a> : null}
            {contact.operatorBlockedAt ? <p className="mt-2 text-sm text-muted-foreground">{t("detail.blocking.blockedAtInline", { time: dateTime(contact.operatorBlockedAt, i18n.language) })}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {phone && contact.phone ? <PhoneLink className="ph-mask max-sm:h-11 max-sm:flex-1" phone={contact.phone}>{phone}</PhoneLink> : contact.email ? null : <p className="text-sm text-muted-foreground">{t("table.hiddenNumber")}</p>}
            {canDecide ? <Button className="max-sm:h-11" onClick={() => setEditing(true)} variant="outline"><Pencil data-icon="inline-start" />{t("edit.action")}</Button> : null}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button aria-label={t("table.actions.moreOptions")} className="max-sm:size-11" size="icon" variant="outline" />}><Ellipsis /></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-48">
                {decided ? <DropdownMenuItem disabled={!canDecide} onClick={() => decide.mutate(null)}><RotateCcw />{removed ? t("outcome.restore") : t("outcome.reopen")}</DropdownMenuItem> : null}
                <DropdownMenuItem disabled={!canMutate} onClick={() => setBlockDialogOpen(true)}>{contact.operatorBlockedAt ? <ShieldCheck /> : <ShieldBan />}{contact.operatorBlockedAt ? t("detail.blocking.unblockAction") : t("detail.blocking.blockAction")}</DropdownMenuItem>
                {removed ? null : <DropdownMenuItem disabled={!canMutate} onClick={() => setDeleteDialogOpen(true)} variant="destructive"><Trash2 />{t("table.actions.deleteContact")}</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        {data.leadStatus && data.leadStatus !== "blocked" && !decided && canDecide ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="me-1 text-sm text-muted-foreground max-sm:w-full">{t("outcome.question")}</p>
            <Button className="max-sm:h-11 max-sm:flex-1" disabled={decide.isPending} onClick={() => decide.mutate("won")} variant="outline"><Trophy data-icon="inline-start" />{t("outcome.markWon")}</Button>
            <Button className="max-sm:h-11 max-sm:flex-1" disabled={decide.isPending} onClick={() => decide.mutate("lost")} variant="outline"><ThumbsDown data-icon="inline-start" />{t("outcome.markLost")}</Button>
          </div>
        ) : null}
      </div>

      {data.notes ? (
        <section aria-labelledby="customer-notes" className="flex flex-col gap-3">
          <h2 className="type-section-title" id="customer-notes">{t("edit.notes")}</h2>
          <Surface className="p-4 sm:p-5"><p className="ph-mask text-[15px] break-words whitespace-pre-wrap">{data.notes}</p></Surface>
        </section>
      ) : null}

      {match && canMutate ? (
        <Surface className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
          <UsersRound aria-hidden="true" className="size-5 shrink-0 text-primary max-sm:hidden" />
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-medium">{t("samePerson.title")}</h2>
            <p className="ph-mask text-sm break-words text-muted-foreground">{t(`samePerson.${match.reason}`, { person: matchName })}</p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button className="max-sm:h-11 max-sm:flex-1" nativeButton={false} render={<Link href={`/contacts/${match.id}`} />} variant="ghost">{t("samePerson.view")}</Button>
            <Button className="max-sm:h-11 max-sm:flex-1" onClick={() => setCombineDialogOpen(true)} variant="outline">{t("samePerson.combine")}</Button>
          </div>
        </Surface>
      ) : null}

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

      <Dialog onOpenChange={setEditing} open={editing}>
        {editing ? <ContactDetailsDialog contact={{ ...contact, notes: data.notes ?? null }} onSave={saveDetails} /> : null}
      </Dialog>
      <ConfirmActionDialog cancelLabel={t("detail.blocking.cancel")} confirmLabel={contact.operatorBlockedAt ? t("detail.blocking.unblockConfirm") : t("detail.blocking.blockConfirm")} confirmVariant={contact.operatorBlockedAt ? "default" : "destructive"} description={contact.operatorBlockedAt ? t("detail.blocking.unblockDescription") : t("detail.blocking.blockDescription")} onConfirm={async () => { await updateBlock.mutateAsync(!contact.operatorBlockedAt); }} onOpenChange={(open) => { if (!updateBlock.isPending) setBlockDialogOpen(open); }} open={blockDialogOpen} pending={updateBlock.isPending} title={contact.operatorBlockedAt ? t("detail.blocking.unblockTitle") : t("detail.blocking.blockTitle")} />
      <ConfirmActionDialog cancelLabel={t("detail.blocking.cancel")} confirmLabel={t("samePerson.combine")} confirmVariant="default" description={t("samePerson.confirm", { person: matchName })} onConfirm={async () => { if (match) await combine.mutateAsync(match.id); }} onOpenChange={(open) => { if (!combine.isPending) setCombineDialogOpen(open); }} open={combineDialogOpen && Boolean(match)} pending={combine.isPending} title={t("samePerson.title")} />
      <ConfirmDeleteDialog cancelLabel={t("table.actions.deleteCancel")} confirmLabel={t("table.actions.deleteConfirm")} description={t("table.actions.deleteDescription")} onConfirm={async () => { await remove.mutateAsync(); }} onOpenChange={(open) => { if (!remove.isPending) setDeleteDialogOpen(open); }} open={deleteDialogOpen} pending={remove.isPending} title={t("table.actions.deleteTitle")} />
    </div>
  );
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
      <VisitStatusBadge status={visit.status} />
    </div>
  );
}

function History({ data, locale }: { data: Detail; locale: string }) {
  const { t } = useTranslation("contacts");
  const rows = useMemo(() => [
    ...data.calls.map((call) => ({ id: call.id, timestamp: call.startedAt, node: <CallRow call={{ ...call, contactName: t("detail.activity.callInbound"), contactPhone: null }} timeFormat={{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }} /> })),
    ...data.appointments.map((visit) => ({ id: visit.id, timestamp: visit.startsAt, node: <VisitRow locale={locale} visit={visit} /> })),
    ...data.emails.map((email) => {
      const at = email.receivedAt ?? email.createdAt;
      const body = <>
        <Mail aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium">{t("detail.activity.emailInbound")}</span><span className="ph-mask line-clamp-2 text-sm break-words text-muted-foreground">{email.subject || t("detail.activity.noSubject")}</span></span>
        <span className="shrink-0 text-sm text-muted-foreground">{formatRelativeTime(at, locale)}</span>
      </>;
      const row = "flex items-start gap-3 px-4 py-3.5 sm:px-5";
      return { id: email.id, timestamp: at, node: data.emailInbox
        ? <Link className={`${row} outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset`} href={`/leads?lead=${email.id}`}>{body}</Link>
        : <div className={row}>{body}</div> };
    }),
    ...data.messages.map((message) => ({ id: message.id, timestamp: message.createdAt, node: (
      <div className="flex items-start gap-3 px-4 py-3.5 sm:px-5">
        <MessageSquare aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1"><p className="text-[15px] font-medium">{t(message.channel === "email" ? message.direction === "outbound" ? "detail.activity.emailOutbound" : "detail.activity.emailInbound" : message.direction === "outbound" ? "detail.activity.smsOutbound" : "detail.activity.smsInbound")}</p><p className="ph-mask line-clamp-2 text-sm break-words text-muted-foreground">{message.body}</p></div>
        <span className="shrink-0 text-sm text-muted-foreground">{formatRelativeTime(message.createdAt, locale)}</span>
      </div>
    ) })),
  ].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)), [data.appointments, data.calls, data.emailInbox, data.emails, data.messages, locale, t]);
  if (!rows.length) return <EmptyState title={t("detail.activity.empty")} />;
  return <Surface className="divide-y overflow-hidden">{rows.map((row) => <div key={row.id}>{row.node}</div>)}</Surface>;
}

function DetailSkeleton() {
  return <div className="flex flex-col gap-8"><div className="flex flex-col gap-4"><Skeleton className="h-5 w-24" /><Skeleton className="h-9 w-64" /></div><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-80 rounded-xl" /></div>;
}
