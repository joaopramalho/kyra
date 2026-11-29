import { CommercialCheckoutSuccess } from "@/components/commercial-checkout-success";

export const dynamic = "force-dynamic";

export default async function CheckoutSuccessPage({ searchParams }: { searchParams: Promise<{ offer?: string; confirmation?: string }> }) {
  const { offer, confirmation } = await searchParams;
  const token = confirmation ?? offer;
  return <CommercialCheckoutSuccess token={typeof token === "string" ? token : undefined} legacy={!confirmation} />;
}
