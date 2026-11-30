"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { useLocalePreference } from "@/components/replacement-locale-provider";
import { Button } from "@/components/ui/button";
import { localizePublicPath } from "@/lib/locale-path";
import { normalizeLocale } from "@/lib/locale";

export function AffiliatePortalControls() {
  const router = useRouter();
  const { t } = useTranslation(["nav", "common"]);
  const { locale, setLocale, isSaving } = useLocalePreference();
  const [pending, setPending] = useState(false);
  async function signOut() {
    if (pending) return;
    setPending(true);
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!response.ok) return;
      router.replace(localizePublicPath("/login", locale));
      router.refresh();
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="flex items-center gap-2">
      <select aria-label={t("common:language.label")} className="h-8 rounded-md border bg-background px-2 text-sm"
        disabled={isSaving} value={locale} onChange={(event) => {
          const nextLocale = normalizeLocale(event.target.value);
          if (nextLocale) void setLocale(nextLocale);
        }}>
        <option value="en">{t("common:language.english")}</option>
        <option value="fr">{t("common:language.french")}</option>
      </select>
      <Button aria-busy={pending} disabled={pending} onClick={() => void signOut()} size="sm" variant="outline">{t("sidebar.signOut")}</Button>
    </div>
  );
}
