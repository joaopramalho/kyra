"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTelemetry } from "@/components/product-analytics";
import { extractFollowUpContactName, isUrgentFollowUpValue, parseFollowUpTaskBody } from "@/lib/follow-up-task";
import { formatRelativeTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { PhoneLink } from "@/components/phone-link";
import { requestJson } from "@/lib/request-json";
import { cn } from "@/lib/utils";

export type FollowUp = {
  id: string;
  kind: string;
  title: string;
  body: string;
  urgent?: boolean;
  createdAt: string;
  callId?: string | null;
};

/** Something the owner has to do: who, what they said, call back, done. */
export function FollowUpCard({ item, businessId, linkToCall = true }: { item: FollowUp; businessId: string; linkToCall?: boolean }) {
  const { t, i18n } = useTranslation("common");
  const queryClient = useQueryClient();
  const telemetry = useTelemetry();
  const [failed, setFailed] = useState(false);
  const details = parseFollowUpTaskBody(item.body);
  const urgent = item.urgent === true || isUrgentFollowUpValue(details.urgency);
  const phone = details.callbackPhone;
  const shownPhone = phone ? formatPhoneNumberDisplay(phone, i18n.language) : null;
  const titleName = extractFollowUpContactName(item.title, item.kind === "human_handoff" ? item.kind : "voice_message");
  const name = titleName && titleName !== phone && titleName !== "unknown caller" ? titleName : shownPhone ?? t("followUp.unknownCaller");
  const done = useMutation({
    mutationFn: () => requestJson(`/api/calls/${encodeURIComponent(item.callId!)}?businessId=${encodeURIComponent(businessId)}`, { method: "PATCH", body: JSON.stringify({ action: "complete_follow_up" }) }),
    onMutate: () => setFailed(false),
    onError: () => setFailed(true),
    onSuccess: async () => {
      telemetry.track("web.voice.follow_up_completed", { businessId, callId: item.callId!, inboxItemId: item.id });
      toast.success(t("followUp.done", { name }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
        queryClient.invalidateQueries({ queryKey: ["call", businessId, item.callId] }),
      ]);
    },
  });
  return (
    <article className={cn("relative flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:gap-6 sm:ps-6")}>
      <span aria-hidden="true" className={cn("absolute inset-y-4 start-0 w-[3px] rounded-e-sm", urgent ? "bg-destructive" : "bg-signal")} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="ph-mask text-base font-semibold">
            {linkToCall && item.callId ? <Link className="relative before:absolute before:-inset-x-1 before:-inset-y-3 underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" href={`/calls/${encodeURIComponent(item.callId)}`}>{name}</Link> : name}
          </h3>
          {urgent ? <Badge variant="destructive">{t("followUp.urgent")}</Badge> : null}
          <time className="text-sm text-muted-foreground" dateTime={item.createdAt}>{formatRelativeTime(item.createdAt, i18n.language)}</time>
        </div>
        <p className="ph-mask mt-1 max-w-prose text-[15px] leading-6 break-words">{details.message || t("followUp.noMessage")}</p>
        {details.callbackWindow ? <p className="mt-1 text-sm text-muted-foreground">{t("followUp.bestTime", { time: details.callbackWindow })}</p> : null}
        {shownPhone && name !== shownPhone ? <p className="ph-mask mt-1 text-sm text-muted-foreground tabular-nums">{shownPhone}</p> : null}
        {failed ? <p className="mt-2 text-sm text-destructive" role="alert">{t("followUp.failed")}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {phone ? <PhoneLink className="max-sm:h-11 max-sm:flex-1" phone={phone}>{t("followUp.callBack")}</PhoneLink> : null}
        {item.callId ? <Button className="max-sm:h-11 max-sm:flex-1" loading={done.isPending} loadingLabel={t("followUp.markDone")} onClick={() => done.mutate()} variant="outline"><Check />{t("followUp.markDone")}</Button> : null}
      </div>
    </article>
  );
}
