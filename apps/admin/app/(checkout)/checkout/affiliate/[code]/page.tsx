import { PublicAffiliateCheckout } from "@/components/public-affiliate-checkout";

export const dynamic = "force-dynamic";

export default async function AffiliateCheckoutPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ canceled?: string }> }) {
  const { code } = await params;
  return <PublicAffiliateCheckout code={code} canceled={(await searchParams).canceled === "1"} />;
}
