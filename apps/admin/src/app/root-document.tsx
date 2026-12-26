import { isPilotMode } from "@lobbystack/shared";
import { brand } from "@lobbystack/shared/brand";
import { Providers } from "@/app/providers";
import { resourcesForRoute } from "@/lib/i18n-resources";
import type { SupportedLocale } from "@/lib/locale";
import type { LocaleSource } from "@/lib/locale-request";
import { themeScript } from "@/lib/theme-script";

export const appMetadata = {
  title: brand.name,
  description: brand.tagline,
  icons: { icon: [{ url: "/brand/lmc-logo.svg", type: "image/svg+xml" }], apple: [{ url: "/brand/apple-touch-icon.png", sizes: "180x180" }] },
  // Lets an owner keep the dashboard on their phone's home screen and open it like an app.
  manifest: "/manifest.webmanifest",
  appleWebApp: { title: brand.name },
};

export function RootDocument({
  children,
  locale,
  localeSource,
  namespaces,
  affiliatePortal = false,
}: {
  children: React.ReactNode;
  locale: SupportedLocale;
  localeSource: LocaleSource;
  namespaces: readonly string[];
  affiliatePortal?: boolean;
}) {
  return (
    <html lang={locale} suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body>
        <Providers
          pilotMode={isPilotMode(process.env)}
          initialLocale={locale}
          initialLocaleSource={localeSource}
          initialResources={resourcesForRoute(locale, namespaces)}
          affiliatePortal={affiliatePortal}
        >
          {children}
        </Providers>
      </body>
    </html>
  );
}
