"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { listManagedPhoneNumbers } from "@lobbystack/domain";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Surface } from "@/components/ui/surface";
import { Switch } from "@/components/ui/switch";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson } from "@/lib/request-json";

type PhoneRow = Awaited<ReturnType<typeof listManagedPhoneNumbers>>[number];

type OtherClient = { id: string; name: string; phone: string | null };

export function ManagedClientPhones({ tenantId, numbers, clients, voiceEnabled, clientActive }: { tenantId: string; numbers: PhoneRow[]; clients: OtherClient[]; voiceEnabled: boolean; clientActive: boolean }) {
  const { t, i18n } = useTranslation("internal");
  const router = useRouter();
  const [e164, setE164] = useState("");
  const [sid, setSid] = useState("");
  const [voice, setVoice] = useState(true);
  const [sms, setSms] = useState(false);
  const [pending, setPending] = useState(false);
  const [removing, setRemoving] = useState<PhoneRow | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [moving, setMoving] = useState<PhoneRow | null>(null);
  const [target, setTarget] = useState("");

  const current = numbers.filter((number) => number.businessId === tenantId && number.status === "active");
  const unused = numbers.filter((number) => number.status === "unassigned");
  const display = (value: string) => formatPhoneNumberDisplay(value, i18n.language);
  const typed = e164.replace(/[\s().-]/g, "");

  async function send(method: "POST" | "PUT" | "PATCH" | "DELETE", body: unknown, done?: string) {
    setPending(true);
    try {
      await requestJson(`/api/internal/superadmin/clients/${tenantId}/phones`, { method, body: JSON.stringify(body) });
      if (done) toast.success(done);
      router.refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : t("common.failed")); throw error; }
    finally { setPending(false); }
  }
  async function assign() {
    await send("PUT", { e164: typed, providerPhoneId: sid, voiceEnabled: voice, smsEnabled: sms, replace: current.length > 0 }, t("phone.assigned", { number: display(typed) }));
    setE164(""); setSid("");
  }

  async function move() {
    if (!moving) return;
    const client = clients.find((item) => item.id === target)!;
    await send("POST", { phoneNumberId: moving.id, toTenantId: client.id }, t("phone.moved", { number: display(moving.e164), client: client.name }));
    setMoving(null);
    // Whether it answers now depends on the other client, so show that one.
    router.push(`/internal/clients/${client.id}?tab=phone`);
  }

  return (
    <section className="flex flex-col gap-3">
      <div><h2 className="type-section-title">{t("phone.title")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("phone.description")}</p></div>
      <Surface className="divide-y">
        {current.length === 0 ? <p className="px-5 py-4 text-sm text-muted-foreground">{t("phone.none")}</p> : current.map((number) => {
          const blocked = !clientActive ? "reasonInactive" : !voiceEnabled ? "reasonVoice" : !number.voiceEnabled ? "reasonNumber" : null;
          return (
            <div className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between" key={number.id}>
              <div className="min-w-0 text-sm">
                <p className="type-item-title tabular-nums">{display(number.e164)}</p>
                <p className="mt-0.5 flex items-center gap-2 text-muted-foreground"><span aria-hidden="true" className={`size-2 rounded-full ${blocked ? "bg-warning-bright" : "bg-success"}`} />{blocked ? <>{t("phone.notReady")}: {t(`phone.${blocked}`)}</> : t("phone.ready")}</p>
                <p className="mt-0.5 break-all text-muted-foreground">{t("phone.twilioId", { id: number.providerPhoneId ?? t("common.unknown") })}</p>
              </div>
              <div className="flex flex-wrap items-center gap-5 text-sm">
                {(["voiceEnabled", "smsEnabled"] as const).map((key) => (
                  <label className="flex items-center gap-2" key={key}><Switch checked={number[key]} disabled={pending} onCheckedChange={(value) => void send("PATCH", { phoneNumberId: number.id, voiceEnabled: number.voiceEnabled, smsEnabled: number.smsEnabled, [key]: value }).catch(() => undefined)} />{t(key === "voiceEnabled" ? "phone.calls" : "phone.texts")}</label>
                ))}
                {clients.length ? <Button disabled={pending} onClick={() => { setTarget(""); setMoving(number); }} size="sm" type="button" variant="outline">{t("phone.move")}</Button> : null}
                <Button disabled={pending} onClick={() => setRemoving(number)} size="sm" type="button" variant="outline">{t("phone.remove")}</Button>
              </div>
            </div>
          );
        })}
        {unused.length ? (
          <div className="px-5 py-4 text-sm">
            <p className="font-medium">{t("phone.unused")}</p><p className="mt-0.5 text-muted-foreground">{t("phone.unusedHint")}</p>
            <div className="mt-3 flex flex-wrap gap-2">{unused.map((number) => <Button className="tabular-nums" key={number.id} onClick={() => { setE164(number.e164); setSid(number.providerPhoneId ?? ""); }} size="sm" type="button" variant="outline">{display(number.e164)}</Button>)}</div>
          </div>
        ) : null}
        <form className="flex flex-col gap-4 px-5 py-5" onSubmit={(event) => { event.preventDefault(); if (current.length) setReplacing(true); else void assign().catch(() => undefined); }}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-2 text-sm font-medium">{t("phone.number")}<Input autoComplete="off" inputMode="tel" onChange={(event) => setE164(event.target.value)} placeholder="+1 415 555 0123" required value={e164} /></label>
            <label className="flex flex-col gap-2 text-sm font-medium">{t("phone.sid")}<Input autoComplete="off" onChange={(event) => setSid(event.target.value.trim())} pattern="[Pp][Nn][0-9a-fA-F]{32}" placeholder="PN…" required title={t("phone.sidHint")} value={sid} /><span className="font-normal text-muted-foreground">{t("phone.sidHint")}</span></label>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <label className="flex min-h-9 items-center gap-2"><Checkbox checked={voice} onCheckedChange={(value) => setVoice(value === true)} />{t("phone.answerCalls")}</label>
            <label className="flex min-h-9 items-center gap-2"><Checkbox checked={sms} onCheckedChange={(value) => setSms(value === true)} />{t("phone.useTexts")}</label>
          </div>
          <Button className="w-fit" disabled={pending} type="submit" variant={current.length ? "outline" : "default"}>{t(current.length ? "phone.replace" : "phone.assign")}</Button>
        </form>
      </Surface>
      <Dialog onOpenChange={(open) => { if (!open) setMoving(null); }} open={moving !== null}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("phone.moveTitle", { number: moving ? display(moving.e164) : "" })}</DialogTitle>
            <DialogDescription>{t("phone.moveBody")}</DialogDescription>
          </DialogHeader>
          <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void move().catch(() => undefined); }}>
            <label className="flex flex-col gap-2 text-sm font-medium">
              {t("phone.moveTo")}
              <NativeSelect className="w-full" onChange={(event) => setTarget(event.target.value)} required value={target}>
                <NativeSelectOption disabled value="">{t("phone.moveChoose")}</NativeSelectOption>
                {clients.map((client) => <NativeSelectOption disabled={client.phone !== null} key={client.id} value={client.id}>{client.phone ? t("phone.moveTaken", { client: client.name, number: display(client.phone) }) : client.name}</NativeSelectOption>)}
              </NativeSelect>
            </label>
            <Button className="self-end" disabled={pending || !target} type="submit">{t("phone.moveConfirm")}</Button>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmActionDialog cancelLabel={t("common.cancel")} confirmLabel={t("phone.remove")} confirmVariant="destructive" description={t("phone.removeBody")} onConfirm={() => removing ? send("DELETE", { phoneNumberId: removing.id }, t("phone.removed", { number: display(removing.e164) })) : undefined} onOpenChange={(open) => { if (!open) setRemoving(null); }} open={removing !== null} pending={pending} title={t("phone.removeTitle", { number: removing ? display(removing.e164) : "" })} />
      <ConfirmActionDialog cancelLabel={t("common.cancel")} confirmLabel={t("phone.replace")} description={t("phone.replaceBody")} onConfirm={assign} onOpenChange={setReplacing} open={replacing} pending={pending} title={t("phone.replaceTitle", { current: current[0] ? display(current[0].e164) : "", next: display(typed) })} />
    </section>
  );
}
