import { headers } from "next/headers";

import { CheckoutLayout } from "@/components/commercial-checkout-layout";
import { RootDocument, appMetadata } from "@/app/root-document";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { PUBLIC_ROUTE_NAMESPACES } from "@/lib/route-namespaces";
import "../globals.css";

export const dynamic = "force-dynamic";
export const metadata = { ...appMetadata, referrer: "no-referrer", robots: { index: false, follow: false } } as const;

export default async function CommercialCheckoutLayout({ children }: { children: React.ReactNode }) {
  const { locale, source } = localeFromRequestHeaders(await headers());
  return <RootDocument locale={locale} localeSource={source} namespaces={[...PUBLIC_ROUTE_NAMESPACES, "affiliate"]}><CheckoutLayout>{children}</CheckoutLayout></RootDocument>;
}
