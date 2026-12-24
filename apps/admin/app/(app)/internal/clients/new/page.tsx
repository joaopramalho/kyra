import { headers } from "next/headers";
import { z } from "zod";
import { listManagedClientBoard, readManagedLmcDraft } from "@lobbystack/domain";

import { ManagedClientForm } from "@/components/managed-client-form";
import { TemplatePicker } from "@/components/operator/template-picker";
import { PageHeader } from "@/components/page-header";
import { getAppDatabase } from "@/lib/api-helpers";
import { clientTemplate } from "@/lib/client-template";
import { translateInternal } from "@/lib/internal-translations";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { requireSuperAdminSession } from "@/lib/superadmin";
import { getManagedActivationEnvironment } from "@/lib/superadmin-activation";

export default async function NewManagedClientPage({ searchParams }: { searchParams: Promise<{ from?: string | string[] }> }) {
  const requestHeaders = await headers();
  const { locale } = localeFromRequestHeaders(requestHeaders);
  const session = await requireSuperAdminSession(new Headers(requestHeaders));
  const context = { db: getAppDatabase().db }, actor = { actorUserId: session.user.id };
  const from = z.string().uuid().safeParse((await searchParams).from).data;
  const [clients, source] = await Promise.all([
    listManagedClientBoard(context, actor),
    // A client that is gone just means starting blank.
    from ? readManagedLmcDraft(context, { ...actor, tenantId: from }).catch(() => null) : null,
  ]);
  const options = clients.filter((client) => client.managed).map(({ id, name }) => ({ id, name }));
  return (
    <div className="flex flex-col gap-8">
      <PageHeader description={translateInternal(locale, "form.newDescription")} title={translateInternal(locale, "form.newTitle")} />
      {options.length ? <TemplatePicker clients={options} value={source?.tenantId ?? ""} /> : null}
      <ManagedClientForm approvedSender={getManagedActivationEnvironment().senderEmail} key={source?.tenantId ?? "blank"} {...(source ? { initial: clientTemplate(source.draft) } : {})} />
    </div>
  );
}
