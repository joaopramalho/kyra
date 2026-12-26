"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Circle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type { ManagedClientReadiness, ManagedOnboardingItem } from "@lobbystack/domain";

import { LocalTime } from "@/components/operator/local-time";
import { StatusPill } from "@/components/status-pill";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Surface } from "@/components/ui/surface";
import { Switch } from "@/components/ui/switch";
import { requestJson } from "@/lib/request-json";
import { cn } from "@/lib/utils";

const notes = ["paymentConfirmed", "inboundCallVerified", "appointmentBookingVerified", "customerReady"] as const satisfies readonly ManagedOnboardingItem[];

type Invitation = { status: string; expiresAt: Date | string | null; sentAt: Date | string | null };

export function ManagedClientSetup({ readiness, ownerEmail, invitation, phoneAssigned, limitsConfigured, senderEmail, checklist, billed = false }: {
  readiness: ManagedClientReadiness; ownerEmail: string; invitation: Invitation; phoneAssigned: boolean; limitsConfigured: boolean; senderEmail: string; billed?: boolean;
  checklist: Partial<Record<ManagedOnboardingItem, boolean>>;
}) {
  const { t } = useTranslation("internal");
  const router = useRouter();
  const { tenantId, checks } = readiness;
  const [pending, setPending] = useState(false);
  const [voice, setVoice] = useState(readiness.voiceEnabled);
  useEffect(() => setVoice(readiness.voiceEnabled), [readiness.voiceEnabled]);
  const base = `/api/internal/superadmin/clients/${tenantId}`;
  const expired = invitation.status === "pending" && invitation.expiresAt !== null && new Date(invitation.expiresAt) <= new Date();
  const invited = checks.verifiedOwner || (invitation.status === "pending" && !expired);

  async function run(action: () => Promise<unknown>, done?: string) {
    setPending(true);
    try { await action(); if (done) toast.success(done); router.refresh(); }
    catch (error) { toast.error(error instanceof Error ? error.message : t("common.failed")); throw error; }
    finally { setPending(false); }
  }
  const invite = () => void run(
    () => requestJson(`${base}/invite`, { method: "POST", headers: { "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ resend: invitation.status === "pending" }) }),
    t("setup.inviteSent", { email: ownerEmail }),
  ).catch(() => undefined);
  const toggleVoice = (enabled: boolean) => {
    setVoice(enabled);
    void run(() => requestJson(`${base}/voice`, { method: "PATCH", body: JSON.stringify({ enabled }) })).catch(() => setVoice(!enabled));
  };
  const tabLink = (tab: string, label: string) => <Link className={buttonVariants({ variant: "outline", size: "sm" })} href={`/internal/clients/${tenantId}?tab=${tab}`}>{label}</Link>;

  const steps: Array<{ key: string; who: "you" | "owner"; done: boolean; action?: ReactNode; extra?: ReactNode }> = [
    ...(billed ? [{ key: "paid", who: "owner" as const, done: checks.paid }] : []),
    { key: "details", who: "you", done: checks.draft, action: tabLink("details", t("setup.edit")) },
    {
      key: "invited", who: "you", done: invited,
      action: checks.verifiedOwner ? null : <Button disabled={pending} onClick={invite} size="sm" type="button" variant={invited ? "outline" : "default"}>{t(invitation.status === "pending" ? "setup.resend" : "setup.invite")}</Button>,
      extra: checks.verifiedOwner ? null : expired ? t("setup.expired") : invited && invitation.sentAt ? <Sent value={invitation.sentAt} /> : null,
    },
    { key: "accepted", who: "owner", done: checks.verifiedOwner },
    { key: "calendar", who: "owner", done: checks.calendarSelected },
    { key: "synced", who: "owner", done: checks.calendarFresh, extra: readiness.calendar?.lastSyncedAt ? <LocalTime format="relative" value={readiness.calendar.lastSyncedAt} /> : null },
    {
      key: "sender", who: "you", done: checks.senderConfigured,
      extra: checks.senderConfigured ? null : (
        <details><summary className="w-fit cursor-pointer hover:text-foreground">{t("setup.senderHelp")}</summary>
          <div className="mt-2 flex max-w-prose flex-col gap-1.5"><p>{t("setup.senderBody")}</p><p>{senderEmail ? t("setup.senderApproved", { email: senderEmail }) : t("setup.senderNone")}</p>{senderEmail ? <p>{t("setup.senderMismatch")}</p> : null}</div>
        </details>
      ),
    },
    { key: "phone", who: "you", done: phoneAssigned, action: phoneAssigned ? null : tabLink("phone", t("setup.assign")) },
    { key: "limits", who: "you", done: limitsConfigured, action: limitsConfigured ? null : tabLink("phone", t("setup.setLimit")) },
    { key: "voice", who: "you", done: voice, action: <Switch aria-label={t("setup.voiceSwitch")} checked={voice} disabled={pending} onCheckedChange={toggleVoice} /> },
  ];

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div className="flex items-end justify-between gap-4">
          <div><h2 className="type-section-title">{t("setup.title")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("setup.description")} <span className="tabular-nums">{t("setup.progress", { done: steps.filter((step) => step.done).length, total: steps.length })}</span></p></div>
          <Button className="shrink-0" onClick={() => router.refresh()} size="sm" type="button" variant="ghost"><RefreshCw data-icon="inline-start" />{t("setup.refresh")}</Button>
        </div>
        <Surface>
          <ol className="divide-y">
            {steps.map(({ key, who, done, action, extra }) => (
              <li className="flex items-start gap-3 px-5 py-4" key={key}>
                {done ? <CheckCircle2 aria-label={t("setup.done")} className="mt-0.5 size-5 shrink-0 text-success" role="img" /> : <Circle aria-label={t("setup.todo")} className="mt-0.5 size-5 shrink-0 text-muted-foreground/60" role="img" />}
                <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                  <div className="min-w-0">
                    <p className={cn("type-item-title flex flex-wrap items-center gap-2", done && "font-normal")}>{t(`setup.item.${key}.title`)}{done ? null : <StatusPill tone="quiet">{t(`setup.${who}`)}</StatusPill>}</p>
                    {done ? null : <p className="mt-0.5 text-sm leading-6 text-muted-foreground">{t(`setup.item.${key}.help`)}</p>}
                    {extra ? <div className="mt-0.5 text-sm leading-6 text-muted-foreground">{extra}</div> : null}
                  </div>
                  {action ? <div className="shrink-0">{action}</div> : null}
                </div>
              </li>
            ))}
          </ol>
        </Surface>
      </section>
      <OwnChecks initial={checklist} url={`${base}/checklist`} />
    </div>
  );
}

function Sent({ value }: { value: Date | string }) {
  const { t } = useTranslation("internal");
  // The time renders on its own, so the sentence is split around it.
  const [before, after] = t("setup.sentAt", { time: "\u0000" }).split("\u0000");
  return <>{before}<LocalTime format="relative" value={value} />{after}</>;
}

function OwnChecks({ initial, url }: { initial: Partial<Record<ManagedOnboardingItem, boolean>>; url: string }) {
  const { t } = useTranslation("internal");
  const [items, setItems] = useState(initial);
  const [pending, setPending] = useState(false);
  async function toggle(key: ManagedOnboardingItem, value: boolean) {
    setItems((current) => ({ ...current, [key]: value })); setPending(true);
    try { await requestJson(url, { method: "PATCH", body: JSON.stringify({ items: { [key]: value } }) }); }
    catch { setItems((current) => ({ ...current, [key]: !value })); toast.error(t("common.failed")); }
    finally { setPending(false); }
  }
  return (
    <section className="flex flex-col gap-3">
      <div><h2 className="type-section-title">{t("setup.notesTitle")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("setup.notesDescription")}</p></div>
      <Surface className="grid grid-cols-1 sm:grid-cols-2">
        {notes.map((key) => (
          <label className="flex min-h-12 cursor-pointer items-center gap-3 px-5 py-3 text-sm hover:bg-muted/40" key={key}><Checkbox checked={items[key] === true} disabled={pending} onCheckedChange={(checked) => void toggle(key, checked === true)} />{t(`setup.note.${key}`)}</label>
        ))}
      </Surface>
    </section>
  );
}
