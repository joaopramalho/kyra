import { headers } from "next/headers";
import { z } from "zod";
import { listManagedClientBoard, readManagedLmcDraft } from "@lobbystack/domain";

import { ManagedClientForm } from "@/components/managed-client-form";
import { QuickCheckout } from "@/components/operator/client-billing";
import { TemplatePicker } from "@/components/operator/template-picker";
import { PageHeader } from "@/components/page-header";
import { getAppDatabase } from "@/lib/api-helpers";
import { clientTemplate, isTrade, tradeTemplate } from "@/lib/client-template";
import { translateInternal } from "@/lib/internal-translations";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { requireSuperAdminPageSession } from "@/lib/superadmin-page";
import { getManagedActivationEnvironment } from "@/lib/superadmin-activation";

export default async function NewManagedClientPage({ searchParams }: { searchParams: Promise<{ from?: string | string[] }> }) {
  const requestHeaders = await headers();
  const { locale } = localeFromRequestHeaders(requestHeaders);
  const session = await requireSuperAdminPageSession();
  const context = { db: getAppDatabase().db }, actor = { actorUserId: session.user.id };
  const chosen = (await searchParams).from;
  const trade = isTrade(chosen) ? chosen : null;
  const from = z.string().uuid().safeParse(chosen).data;
  const [clients, source] = await Promise.all([
    listManagedClientBoard(context, actor),
    // A client that is gone just means starting blank.
    from ? readManagedLmcDraft(context, { ...actor, tenantId: from }).catch(() => null) : null,
  ]);
  const options = clients.filter((client) => client.managed).map(({ id, name }) => ({ id, name }));
  const initial = source ? clientTemplate(source.draft) : trade ? tradeTemplate(trade) : null;
  const value = source?.tenantId ?? trade ?? "";
  return (
    <div className="flex flex-col gap-8">
      <PageHeader description={translateInternal(locale, "form.newDescription")} title={translateInternal(locale, "form.newTitle")} />
      <QuickCheckout />
      <h2 className="type-section-title">{translateInternal(locale, "billing.fullTitle")}</h2>
      <TemplatePicker clients={options} value={value} />
      <ManagedClientForm approvedSender={getManagedActivationEnvironment().senderEmail} key={value || "blank"} {...(initial ? { initial } : {})} />
    </div>
  );
}
