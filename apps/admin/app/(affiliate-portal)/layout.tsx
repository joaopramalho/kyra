import { headers } from "next/headers";

import { RootDocument } from "@/app/root-document";
import { localeFromRequestHeaders, PATHNAME_HEADER } from "@/lib/locale-request";
import { resolveLocale } from "@/lib/locale";
import { routeNamespaces } from "@/lib/route-namespaces";
import "../globals.css";

export const dynamic = "force-dynamic";

export default async function AffiliatePortalLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  const requestLocale = localeFromRequestHeaders(requestHeaders);
  const namespaces = routeNamespaces(requestHeaders.get(PATHNAME_HEADER) ?? "/", { affiliatePortal: true });
  return (
    <RootDocument locale={resolveLocale(requestLocale.locale)} localeSource={requestLocale.source}
      namespaces={namespaces} affiliatePortal>
      {children}
    </RootDocument>
  );
}
