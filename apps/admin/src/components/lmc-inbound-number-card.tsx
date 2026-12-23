"use client";

import { useQuery } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { LoadError } from "@/components/load-error";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson } from "@/lib/request-json";

type InboundNumberResponse = { phoneNumber: { e164: string; status: string; voiceEnabled: boolean; voiceWebhookStatus: string | null } | null };

/** The number customers reach, and how to send the owner's existing number to it. */
export function LmcInboundNumberCard() {
  const { i18n, t } = useTranslation("agent");
  const query = useQuery({ queryKey: ["lmc-inbound-number"], queryFn: () => requestJson<InboundNumberResponse>("/api/lmc/voice/number") });
  if (query.isPending) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} retrying={query.isFetching} title={t("number.loadFailed")} />;
  const number = query.data.phoneNumber;
  if (!number) return <Surface className="p-5"><h2 className="type-section-title">{t("number.title")}</h2><p className="mt-1 max-w-prose text-sm leading-6 text-muted-foreground">{t("number.none")}</p></Surface>;
  const display = formatPhoneNumberDisplay(number.e164, i18n.language) || number.e164;
  const on = number.status === "active" && number.voiceEnabled;
  return (
    <Surface className="grid gap-6 p-5 md:grid-cols-[auto_minmax(0,1fr)] md:gap-10">
      <div>
        <h2 className="type-item-title">{t("number.title")}</h2>
        <p className="mt-1 flex items-center gap-2"><span className="font-heading text-3xl font-semibold tabular-nums">{display}</span>
          <Button aria-label={t("number.copy")} onClick={() => void navigator.clipboard.writeText(display).then(() => toast.success(t("number.copied")), () => toast.error(t("number.copyFailed")))} size="icon-sm" type="button" variant="ghost"><Copy /></Button></p>
        <p className="mt-1 flex items-center gap-2 text-sm"><span aria-hidden="true" className={`size-2 rounded-full ${on ? "bg-success" : "bg-destructive"}`} />{t(on ? "number.on" : "number.off")}</p>
      </div>
      <div className="md:border-l md:border-border md:pl-10">
        <h3 className="type-item-title">{t("number.forwardTitle")}</h3>
        <p className="mt-1 max-w-prose text-sm leading-6 text-muted-foreground">{t("number.forwardBody", { number: display })}</p>
        <p className="mt-2 max-w-prose text-sm leading-6 text-muted-foreground">{t("number.forwardTest")}</p>
      </div>
    </Surface>
  );
}
