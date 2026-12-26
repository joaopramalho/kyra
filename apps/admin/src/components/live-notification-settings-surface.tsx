"use client";

import { OPERATOR_SMS_DISCLOSURE_TEXT } from "@lobbystack/shared";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import type { WorkspaceViewModel } from "@/lib/page-view-models";
import { requestJson } from "@/lib/request-json";
import { selectActiveBusiness } from "@/lib/active-business";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { LoadError } from "@/components/load-error";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type EventKey = "voiceMessage" | "pausedSms" | "widgetChat" | "smsFailed" | "calendarSync" | "transferFailed" | "aiReplyFailed" | "webhookDisabled" | "missedCall" | "emergency" | "ownerBrief" | "appointment";
type Preferences = { emailEnabled: boolean; smsEnabled: boolean; smsConsent: boolean; eventPreferences: Record<EventKey, { email: boolean; sms: boolean }>; dailySummaryEnabled: boolean; dailySummarySendTime: string | null; canUseSms: boolean; smsUnavailableReason: "phone_unverified" | "sender_missing" | null };
const communicationEvents: EventKey[] = ["appointment", "emergency", "missedCall", "voiceMessage", "pausedSms", "ownerBrief"];
const issueEvents: EventKey[] = ["smsFailed", "calendarSync", "transferFailed", "webhookDisabled"];

/** Client workspaces have no texting, webhooks or automations, so nothing would ever trigger the other alerts. */
const essentialEvents: ReadonlySet<EventKey> = new Set<EventKey>(["appointment", "emergency", "voiceMessage", "calendarSync", "transferFailed"]);

export function LiveNotificationSettingsSurface({ widgetOnly = false, essentialsOnly = false }: { widgetOnly?: boolean; essentialsOnly?: boolean }) {
  const { t } = useTranslation("settings");
  const shown = (events: EventKey[]) => essentialsOnly ? events.filter((event) => essentialEvents.has(event)) : events;
  const queryClient = useQueryClient();
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: WorkspaceViewModel[] }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const preferences = useQuery({ queryKey: ["notification-preferences", business?.businessId], queryFn: () => requestJson<Preferences>(`/api/notification-preferences?businessId=${encodeURIComponent(business!.businessId)}`), enabled: Boolean(business?.businessId) });
  const [pendingSmsConsent, setPendingSmsConsent] = useState<Preferences | null>(null);
  useEffect(() => { setPendingSmsConsent(null); }, [business?.businessId]);
  const [draft, setDraft] = useState<Preferences | null>(null);
  useEffect(() => { if (preferences.data) setDraft(preferences.data); }, [preferences.data]);
  const save = useMutation({ mutationFn: (next: Preferences) => requestJson(`/api/notification-preferences?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PUT", body: JSON.stringify(next) }), onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ["notification-preferences", business?.businessId] }); }, onError: () => toast.error(t("notifications.toast.saveFailed")) });
  function persist(next: Preferences) { setDraft(next); save.mutate(next); }

  if ((businesses.isError && !business) || (preferences.isError && !draft)) return <LoadError onRetry={() => void (business ? preferences : businesses).refetch()} retrying={businesses.isFetching || preferences.isFetching} title={t("notifications.loadFailed")} />;
  if (!draft || preferences.isLoading || businesses.isLoading) return <div className="flex flex-col gap-12"><Skeleton className="h-40 w-full rounded-xl" /><Skeleton className="h-64 w-full rounded-xl" /><Skeleton className="h-40 w-full rounded-xl" /></div>;
  return <><div className="w-full overflow-y-auto pb-12"><div className="flex w-full flex-col gap-12"><section className="flex flex-col gap-4"><h3 className="text-sm font-medium">{t("notifications.sources.title")}</h3><Surface className="flex flex-col"><Item className="rounded-none border-x-0 border-t-0 border-b border-border last:border-b-0"><ItemContent><ItemTitle>{t("notifications.sources.email.title")}</ItemTitle><ItemDescription>{t("notifications.sources.email.description")}</ItemDescription></ItemContent><ItemActions><Switch aria-label={t("notifications.sources.email.title")} checked={draft.emailEnabled} onCheckedChange={(checked) => persist({ ...draft, emailEnabled: checked })} /></ItemActions></Item>{essentialsOnly && !draft.canUseSms ? null : <Item className="rounded-none border-x-0 border-t-0 border-b border-border last:border-b-0"><ItemContent><ItemTitle>{t("notifications.sources.sms.title")}</ItemTitle><ItemDescription>{draft.canUseSms ? t("notifications.sources.sms.description") : t(draft.smsUnavailableReason === "sender_missing" ? "notifications.sources.sms.senderMissingDescription" : "notifications.sources.sms.unverifiedDescription")}</ItemDescription></ItemContent><ItemActions><Switch aria-label={t("notifications.sources.sms.title")} checked={draft.smsEnabled} disabled={!draft.canUseSms} onCheckedChange={(checked) => { const next = { ...draft, smsEnabled: checked }; if (checked && !draft.smsConsent) { setPendingSmsConsent(next); return; } persist(next); }} /></ItemActions></Item>}</Surface></section>{widgetOnly ? null : <DailySummary draft={draft} onChange={persist} />}<NotificationTable draft={draft} events={widgetOnly ? ["widgetChat"] : shown(communicationEvents)} onChange={persist} title={t("notifications.communication.title")} t={t} />{!widgetOnly ? <NotificationTable draft={draft} events={shown(issueEvents)} onChange={persist} title={t("notifications.systemIssues.title")} t={t} /> : null}</div></div>
    <Dialog open={pendingSmsConsent !== null} onOpenChange={open => { if (!open) setPendingSmsConsent(null); }}>
      <DialogContent><DialogHeader><DialogTitle>{t("notifications.smsConsent.title")}</DialogTitle><DialogDescription>{t("notifications.smsConsent.description")}</DialogDescription></DialogHeader>
        <p className="rounded-xl border border-border bg-muted/40 p-4 text-sm text-foreground">{OPERATOR_SMS_DISCLOSURE_TEXT}</p>
        <DialogFooter><Button variant="outline" onClick={() => setPendingSmsConsent(null)}>{t("notifications.smsConsent.cancel")}</Button><Button onClick={() => { if (pendingSmsConsent) { persist({ ...pendingSmsConsent, smsConsent: true }); setPendingSmsConsent(null); } }}>{t("notifications.smsConsent.accept")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}

const DEFAULT_SUMMARY_TIME = "07:00";
const summaryTimes = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`);

function DailySummary({ draft, onChange }: { draft: Preferences; onChange: (next: Preferences) => void }) {
  const { i18n, t } = useTranslation("settings");
  const time = draft.dailySummarySendTime ?? DEFAULT_SUMMARY_TIME;
  const label = (value: string) => new Intl.DateTimeFormat(i18n.language, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date(`2026-01-01T${value}:00Z`));
  return (
    <section className="flex flex-col gap-4">
      <h3 className="text-sm font-medium">{t("notifications.dailySummary.title")}</h3>
      <Surface>
        <Item className="rounded-none border-0">
          <ItemContent>
            <ItemTitle>{t("notifications.dailySummary.label")}</ItemTitle>
            <ItemDescription>{t("notifications.dailySummary.description")}</ItemDescription>
          </ItemContent>
          <ItemActions>
            {draft.dailySummaryEnabled ? (
              <NativeSelect aria-label={t("notifications.dailySummary.time")} onChange={(event) => onChange({ ...draft, dailySummarySendTime: event.target.value })} value={time}>
                {[...new Set([...summaryTimes, time])].sort().map((value) => <NativeSelectOption key={value} value={value}>{label(value)}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
            <Switch aria-label={t("notifications.dailySummary.label")} checked={draft.dailySummaryEnabled} onCheckedChange={(checked) => onChange({ ...draft, dailySummaryEnabled: checked, dailySummarySendTime: time })} />
          </ItemActions>
        </Item>
      </Surface>
    </section>
  );
}

function NotificationTable({ draft, events: rows, onChange, title, t }: { draft: Preferences; events: EventKey[]; onChange: (next: Preferences) => void; title: string; t: (key: string) => string }) {
  return <section className="flex flex-col gap-4"><div><h3 className="text-sm font-medium text-foreground">{title}</h3></div><Surface><Table><TableHeader className="bg-transparent"><TableRow className="border-b border-border hover:bg-transparent"><TableHead className="h-12 px-6 align-middle text-sm font-medium text-foreground">{t("notifications.communication.eventColumn")}</TableHead>{draft.emailEnabled ? <TableHead className="h-12 w-[120px] px-6 text-center align-middle text-sm font-medium text-foreground">{t("notifications.sources.email.title")}</TableHead> : null}{draft.smsEnabled ? <TableHead className="h-12 w-[120px] px-6 text-center align-middle text-sm font-medium text-foreground">{t("notifications.sources.sms.title")}</TableHead> : null}</TableRow></TableHeader><TableBody>{rows.map((event) => <TableRow className="border-b border-border last:border-b-0 hover:bg-transparent" key={event}><TableCell className="whitespace-normal px-6 py-5"><div className="flex flex-col gap-1 pr-4"><span className="text-sm font-medium text-foreground">{t(`notifications.events.${event}.title`)}</span><span className="text-sm text-muted-foreground">{t(`notifications.events.${event}.description`)}</span>{event === "emergency" && draft.smsEnabled ? <span className="text-sm text-muted-foreground">{t("notifications.events.emergency.smsDefault")}</span> : null}</div></TableCell>{draft.emailEnabled ? <TableCell className="px-6 py-5 text-center align-middle !pr-6"><div className="flex w-full justify-center"><Checkbox aria-label={`${t("notifications.sources.email.title")} - ${t(`notifications.events.${event}.title`)}`} checked={draft.eventPreferences[event]?.email ?? false} onCheckedChange={(checked) => onChange({ ...draft, eventPreferences: { ...draft.eventPreferences, [event]: { ...(draft.eventPreferences[event] ?? { email: false, sms: false }), email: checked === true } } })} /></div></TableCell> : null}{draft.smsEnabled ? <TableCell className="px-6 py-5 text-center align-middle !pr-6"><div className="flex w-full justify-center"><Checkbox aria-label={`${t("notifications.sources.sms.title")} - ${t(`notifications.events.${event}.title`)}`} checked={draft.eventPreferences[event]?.sms ?? false} onCheckedChange={(checked) => onChange({ ...draft, eventPreferences: { ...draft.eventPreferences, [event]: { ...(draft.eventPreferences[event] ?? { email: false, sms: false }), sms: checked === true } } })} /></div></TableCell> : null}</TableRow>)}</TableBody></Table></Surface></section>;
}
