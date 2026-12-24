"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Pause, Play } from "lucide-react";
import { toast } from "sonner";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { SecretReveal } from "@/components/secret-reveal";
import { Button, buttonVariants } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson } from "@/lib/request-json";
import { usePageTitle } from "@/lib/use-page-title";
import { ClientStatusBadge } from "./client-status";
import { ClientClock } from "./local-time";

export function ClientHeader({ client }: { client: { id: string; name: string; status: string; ownerEmail: string; phone: string | null; timezone: string; canActivate: boolean } }) {
  const { t, i18n } = useTranslation("internal");
  const router = useRouter();
  usePageTitle(t("board.title"));
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [captureToken, setCaptureToken] = useState<string | null>(null);

  async function act(action: "activate" | "pause") {
    setPending(true);
    try {
      // A fresh key per press: reusing one would make a second pause a silent no-op.
      const result = await requestJson<{ captureToken?: string }>(`/api/internal/superadmin/clients/${client.id}/activation`, { method: "POST", headers: { "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ action }) });
      if (result.captureToken) setCaptureToken(result.captureToken);
      toast.success(t(action === "pause" ? "client.paused" : "client.activated", { name: client.name }));
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.failed"));
      throw error;
    } finally { setPending(false); }
  }

  return (
    <header className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3"><h1 className="type-page-title break-words">{client.name}</h1><ClientStatusBadge status={client.status} /></div>
          <p className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[15px] leading-6 text-muted-foreground">
            <a className="underline-offset-4 hover:text-foreground hover:underline" href={`mailto:${client.ownerEmail}`}>{client.ownerEmail}</a>
            <span>{client.phone ? formatPhoneNumberDisplay(client.phone, i18n.language) : t("board.noPhone")}</span>
            <ClientClock timezone={client.timezone} />
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Link className={buttonVariants({ variant: "outline" })} href={`/internal/clients/new?from=${client.id}`}><Copy data-icon="inline-start" />{t("client.copyToNew")}</Link>
          {client.status === "active"
            ? <Button disabled={pending} onClick={() => setConfirming(true)} type="button" variant="outline"><Pause data-icon="inline-start" />{t("client.pause")}</Button>
            : <Button disabled={!client.canActivate} loading={pending} loadingLabel={t("common.saving")} onClick={() => void act("activate").catch(() => undefined)} title={client.canActivate ? undefined : t("client.notReady")} type="button"><Play data-icon="inline-start" />{t(client.status === "paused" ? "client.resume" : "client.activate")}</Button>}
        </div>
      </div>
      {captureToken ? <Surface className="flex flex-col gap-3 p-5"><h2 className="type-item-title">{t("client.tokenTitle")}</h2><SecretReveal value={captureToken} warning={t("client.tokenWarning")} /></Surface> : null}
      <ConfirmActionDialog cancelLabel={t("common.cancel")} confirmLabel={t("client.pause")} confirmVariant="destructive" description={`${t("client.pauseBody")} ${t(client.canActivate ? "client.pauseReversible" : "client.pauseIncomplete")}`} onConfirm={() => act("pause")} onOpenChange={setConfirming} open={confirming} pending={pending} title={t("client.pauseTitle", { name: client.name })} />
    </header>
  );
}
