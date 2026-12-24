"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LogOut, SunMoon } from "lucide-react";

import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { resolveLocale } from "@/lib/locale";
import { localizePublicPath } from "@/lib/locale-path";

export function OperatorMenu() {
  const { t, i18n } = useTranslation("internal");
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [pending, setPending] = useState(false);
  async function signOut() {
    setPending(true);
    try {
      const response = await fetch("/api/auth/sign-out", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" });
      if (!response.ok) return;
      router.replace(localizePublicPath("/login", resolveLocale(i18n.resolvedLanguage, i18n.language)));
      router.refresh();
    } finally { setPending(false); }
  }
  return <>
    <Button aria-label={t("menu.theme")} onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")} size="icon" title={t("menu.theme")} type="button" variant="ghost"><SunMoon /></Button>
    <Button aria-label={t("menu.signOut")} disabled={pending} onClick={() => void signOut()} size="icon" title={t("menu.signOut")} type="button" variant="ghost"><LogOut /></Button>
  </>;
}
