"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

/** The owner's only setup step, with the account number support may ask for. */
export function OwnerSetupIntro({ accountId, linked, children }: { accountId: string; linked: boolean; children: ReactNode }) {
  const { t } = useTranslation("onboarding");
  return <>
    <h1 className="type-page-title">{t(linked ? "ownerSetup.title" : "ownerSetup.waitingTitle")}</h1>
    <p className="mt-3 leading-7 text-muted-foreground">{t(linked ? "ownerSetup.intro" : "ownerSetup.waitingIntro")}</p>
    {children}
    <details className="mt-4 text-sm text-muted-foreground" open={!linked}>
      <summary className="cursor-pointer">{t("ownerSetup.accountId")}</summary>
      <code className="mt-2 block break-all">{accountId}</code>
    </details>
  </>;
}
