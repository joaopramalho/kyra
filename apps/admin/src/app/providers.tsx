"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { I18nextProvider } from "react-i18next";

import { ProductAnalytics } from "@/components/product-analytics";
import { AppearanceProvider } from "@/components/appearance-provider";
import { ThemeProvider } from "@/components/theme-provider";
import { LocaleProvider } from "@/components/replacement-locale-provider";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { createI18nInstance, loadRouteNamespaces, missingNamespaces, setWaitingForCopy, type I18nNamespaceResources } from "@/i18n";
import { captureBrowserError } from "@/lib/browser-error-reporting";
import type { SupportedLocale } from "@/lib/locale";
import type { LocaleSource } from "@/lib/locale-request";
import { routeNamespaces } from "@/lib/route-namespaces";

type ProvidersProps = {
  pilotMode?: boolean;
  children: React.ReactNode;
  initialLocale: SupportedLocale;
  initialLocaleSource: LocaleSource;
  initialResources: I18nNamespaceResources;
  affiliatePortal?: boolean;
};

export function Providers({ children, initialLocale, initialLocaleSource, initialResources, affiliatePortal = false, pilotMode = false }: ProvidersProps) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, refetchOnWindowFocus: false } } }));
  const [i18n] = useState(() => createI18nInstance({ locale: initialLocale, resources: initialResources }));
  const pathname = usePathname() ?? "/";
  // A rewrite can leave usePathname() at "/" while the affiliate root owns the page.
  const namespaceKey = routeNamespaces(pathname, { affiliatePortal }).join(",");
  const [language, setLanguage] = useState(() => i18n.resolvedLanguage ?? initialLocale);
  const requestKey = `${language}:${namespaceKey}`;
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [retry, setRetry] = useState<{ key: string } | null>(null);

  useEffect(() => {
    const handleLanguageChanged = (nextLanguage: string) => {
      // The page below renders in the new language before this component does.
      setWaitingForCopy(i18n, missingNamespaces(i18n, nextLanguage, namespaceKey.split(",")).length > 0);
      setLanguage(nextLanguage);
    };
    i18n.on("languageChanged", handleLanguageChanged);
    // A saved choice inside the page can switch language before this listener exists.
    if (i18n.resolvedLanguage) handleLanguageChanged(i18n.resolvedLanguage);
    return () => { i18n.off("languageChanged", handleLanguageChanged); };
  }, [i18n, namespaceKey]);

  useEffect(() => {
    const namespaces = namespaceKey.split(",");
    if (missingNamespaces(i18n, language, namespaces).length === 0) {
      setLoadingKey(null);
      setFailedKey(null);
      return;
    }

    let cancelled = false;
    setLoadingKey(requestKey);
    setFailedKey(null);
    void loadRouteNamespaces(i18n, language, namespaces, {
      revalidate: retry?.key === requestKey,
      ...(affiliatePortal ? { allowLanguageFallback: false } : {}),
    }).then(() => {
      if (cancelled) return;
      setLoadingKey(null);
      setFailedKey(null);
    }).catch((error: unknown) => {
      if (cancelled) return;
      // Name the namespace and status so a production failure is diagnosable.
      captureBrowserError(error);
      setLoadingKey(null);
      setFailedKey(requestKey);
    });
    return () => { cancelled = true; };
  }, [affiliatePortal, i18n, language, namespaceKey, requestKey, retry]);

  const failed = failedKey === requestKey;
  // Set before the page below renders. Loading the copy renders it again.
  setWaitingForCopy(i18n, !failed && missingNamespaces(i18n, language, namespaceKey.split(",")).length > 0);

  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AppearanceProvider>
            <LocaleProvider persistAccountPreferences={!pilotMode && !affiliatePortal} initialLocale={initialLocale} initialLocaleSource={initialLocaleSource}>
              <ProductAnalytics disabled={pilotMode}>
              {/* Mount before children so toasts fired from their mount effects reach a subscribed Toaster. */}
              <Toaster richColors />
              {loadingKey === requestKey ? (
                <div aria-busy="true" className="fixed inset-x-0 top-0 z-50 h-1 overflow-hidden bg-primary/15" role="status">
                  <div className="h-full w-1/2 animate-pulse rounded-full bg-primary" />
                  <span className="sr-only">{i18n.t("common:loading.title")}</span>
                </div>
              ) : null}
              {failed ? (
                <div className="fixed inset-x-0 top-0 z-50 flex flex-wrap items-center justify-center gap-3 border-b border-border bg-background/95 px-4 py-2 text-sm text-muted-foreground" role="alert">
                  <span>{i18n.t("common:loading.failed")}</span>
                  <Button onClick={() => setRetry({ key: requestKey })} size="sm" variant="outline">
                    {i18n.t("common:loading.retry")}
                  </Button>
                </div>
              ) : null}
              {children}
              </ProductAnalytics>
            </LocaleProvider>
          </AppearanceProvider>
        </ThemeProvider>
      </I18nextProvider>
    </QueryClientProvider>
  );
}
