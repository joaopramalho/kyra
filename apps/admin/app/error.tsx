"use client";

import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { captureBrowserError } from "@/lib/browser-error-reporting";
import { getFallbackI18n } from "@/i18n";

export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const { t } = useTranslation("common", { i18n: getFallbackI18n() });
  useEffect(() => { captureBrowserError(error); }, [error]);
  return (
    <main className="flex flex-1 flex-col items-start gap-4 p-6 md:p-8" role="alert">
      <h1 className="type-section-title">{t("errors.unexpected")}</h1>
      <Button onClick={retry} variant="outline">{t("loadError.retry")}</Button>
    </main>
  );
}
