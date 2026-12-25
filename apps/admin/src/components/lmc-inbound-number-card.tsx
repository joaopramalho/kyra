"use client";

import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, PhoneCall } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { LoadError } from "@/components/load-error";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { VoiceRing } from "@/components/voice/voice-ring";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson } from "@/lib/request-json";
import { getTestCallStarter, startTestCall, subscribeTestCallStarter } from "@/lib/test-call-launcher";

type InboundNumberResponse = { phoneNumber: { e164: string; status: string; voiceEnabled: boolean; voiceWebhookStatus: string | null } | null };

/** The number customers reach, and how to send the owner's existing number to it. */
export function LmcInboundNumberCard() {
  const { i18n, t } = useTranslation("agent");
  const canTest = useSyncExternalStore(subscribeTestCallStarter, () => getTestCallStarter() !== null, () => false);
  const query = useQuery({ queryKey: ["lmc-inbound-number"], queryFn: () => requestJson<InboundNumberResponse>("/api/lmc/voice/number") });
  if (query.isPending) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} retrying={query.isFetching} title={t("number.loadFailed")} />;
  const number = query.data.phoneNumber;
  if (!number) return <Surface className="p-5"><h2 className="type-section-title">{t("number.title")}</h2><p className="mt-1 max-w-prose text-sm leading-6 text-muted-foreground">{t("number.none")}</p></Surface>;
  const display = formatPhoneNumberDisplay(number.e164, i18n.language) || number.e164;
  const on = number.status === "active" && number.voiceEnabled;
  return (
    <Surface className="grid md:grid-cols-2">
      <div className="voice-stage flex flex-col p-5 sm:p-6">
        <h2 className="text-[15px] leading-6 text-stage-muted">{t("number.title")}</h2>
        <p className="mt-1 flex items-center gap-2"><span className="font-heading text-3xl font-semibold tracking-[-0.04em] tabular-nums">{display}</span>
          <Button aria-label={t("number.copy")} onClick={() => void navigator.clipboard.writeText(display).then(() => toast.success(t("number.copied")), () => toast.error(t("number.copyFailed")))} className="text-stage-muted hover:bg-white/10 hover:text-white" size="icon-sm" type="button" variant="ghost"><Copy /></Button></p>
        <p className="mt-1 flex items-center gap-2 text-sm">{on ? null : <span aria-hidden="true" className="size-2 rounded-full bg-warning-bright" />}{t(on ? "number.on" : "number.off")}</p>
        <VoiceRing className="mt-4 h-44 w-full" state={on ? "idle" : "off"} />
        {canTest ? <Button className="mt-4 self-start border-white/40 bg-transparent text-white hover:bg-white/10 hover:text-white max-sm:h-11" onClick={() => startTestCall()} variant="outline"><PhoneCall aria-hidden="true" />{t("number.testCall")}</Button> : null}
      </div>
      <div className="p-5 sm:p-6">
        <h3 className="type-item-title">{t("number.forwardTitle")}</h3>
        <p className="mt-1 max-w-prose text-sm leading-6 text-muted-foreground">{t("number.forwardBody", { number: display })}</p>
        <p className="mt-2 max-w-prose text-sm leading-6 text-muted-foreground">{t("number.forwardTest")}</p>
      </div>
    </Surface>
  );
}
