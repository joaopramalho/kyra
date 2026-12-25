"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { useTranslation } from "react-i18next";

import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { TRADES } from "@/lib/client-template";

export function TemplatePicker({ clients, value }: { clients: Array<{ id: string; name: string }>; value: string }) {
  const { t } = useTranslation("internal");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <label className="flex max-w-prose flex-col gap-2 text-sm font-medium">
      {t("form.startFrom")}
      <NativeSelect className="w-full max-w-sm" disabled={pending} onChange={(event) => { const from = event.target.value; startTransition(() => router.replace(`/internal/clients/new${from ? `?from=${from}` : ""}`)); }} value={value}>
        <NativeSelectOption value="">{t("form.blank")}</NativeSelectOption>
        <NativeSelectOptGroup label={t("form.trades")}>
          {TRADES.map((trade) => <NativeSelectOption key={trade} value={trade}>{t(`form.trade.${trade}`)}</NativeSelectOption>)}
        </NativeSelectOptGroup>
        {clients.length ? (
          <NativeSelectOptGroup label={t("form.yourClients")}>
            {clients.map((client) => <NativeSelectOption key={client.id} value={client.id}>{client.name}</NativeSelectOption>)}
          </NativeSelectOptGroup>
        ) : null}
      </NativeSelect>
      <span className="font-normal text-muted-foreground">{t("form.startFromHint")}</span>
    </label>
  );
}
