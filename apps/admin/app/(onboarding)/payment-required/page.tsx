import { readOwnTenantBilling } from "@lobbystack/domain";
import { brand } from "@lobbystack/shared/brand";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { BrandMark } from "@/components/brand-mark";
import { PaymentRequired } from "@/components/payment-required";
import { activeBusinessIdForUser, getAppDatabase } from "@/lib/api-helpers";
import { getSession } from "@/lib/auth";
import { localizePublicPath } from "@/lib/locale-path";
import { localeFromRequestHeaders } from "@/lib/locale-request";

export const dynamic = "force-dynamic";

/** The only page a suspended client can open. It reads the status and never changes it. */
export default async function PaymentRequiredPage() {
  const requestHeaders = await headers();
  const { locale } = localeFromRequestHeaders(requestHeaders);
  const session = await getSession(new Headers(requestHeaders));
  if (!session) redirect(localizePublicPath("/login", locale));
  const businessId = await activeBusinessIdForUser(session.user.id);
  const billing = businessId ? await readOwnTenantBilling({ db: getAppDatabase().db }, { userId: session.user.id, businessId }) : null;
  if (billing?.status !== "suspended") redirect("/");

  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-4 py-12 sm:px-6">
      <div className="w-full max-w-xl">
        <p className="flex items-center gap-2.5 font-heading text-lg font-semibold"><BrandMark />{brand.name}</p>
        <div className="mt-6 rounded-xl border border-border bg-card p-6 sm:p-8">
          <PaymentRequired businessName={billing.businessName} checkoutUrl={billing.paymentLinkUrl} reason={billing.reason === "canceled" ? "canceled" : "payment_failed"} />
        </div>
      </div>
    </main>
  );
}
