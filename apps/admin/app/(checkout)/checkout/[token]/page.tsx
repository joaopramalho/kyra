import { PublicCommercialCheckout } from "@/components/public-commercial-checkout";

export const dynamic = "force-dynamic";

export default async function CheckoutOfferPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ canceled?: string }> }) {
  const { token } = await params;
  return <PublicCommercialCheckout token={token} canceled={(await searchParams).canceled === "1"} />;
}
