import { CommercialSalesConsole } from "@/components/commercial-sales-console";
import { PageHeader } from "@/components/page-header";
import { requireSuperAdminPageSession } from "@/lib/superadmin-page";

export const dynamic = "force-dynamic";

export default async function CommercialPage() {
  await requireSuperAdminPageSession();
  return <div className="flex flex-col gap-8"><PageHeader description="Send payment links, follow subscriptions and link each paying customer to their client." title="Billing" /><CommercialSalesConsole /></div>;
}
