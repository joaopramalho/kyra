import { headers } from "next/headers";

import { CommercialSalesConsole } from "@/components/commercial-sales-console";
import { PageHeader } from "@/components/page-header";
import { requireSuperAdminSession } from "@/lib/superadmin";

export const dynamic = "force-dynamic";

export default async function CommercialPage() {
  await requireSuperAdminSession(new Headers(await headers()));
  return <div className="flex flex-col gap-8"><PageHeader description="Send payment links, follow subscriptions and link each paying customer to their client." title="Billing" /><CommercialSalesConsole /></div>;
}
