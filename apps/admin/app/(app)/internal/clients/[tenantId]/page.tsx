import type { ReactNode } from "react";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { z } from "zod";
import { listManagedClientBoard, listManagedPhoneNumbers, listManagedWorkerHealth, readManagedClientUnitEconomics, readManagedClientWorkspace, readManagedTenantBilling } from "@lobbystack/domain";

import { ManagedClientCapabilities } from "@/components/managed-client-capabilities";
import { ManagedClientForm } from "@/components/managed-client-form";
import { ManagedClientOperationalLimits } from "@/components/managed-client-operational-limits";
import { ManagedClientPhones } from "@/components/managed-client-phones";
import { ManagedClientSetup } from "@/components/managed-client-setup";
import { ManagedClientUnitEconomics } from "@/components/managed-client-unit-economics";
import { ClientActivity } from "@/components/operator/client-activity";
import { ClientBilling } from "@/components/operator/client-billing";
import { ClientHeader } from "@/components/operator/client-header";
import { ClientTabs } from "@/components/operator/client-tabs";
import { getAppDatabase } from "@/lib/api-helpers";
import { CLIENT_TABS } from "@/lib/client-board";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { requireSuperAdminPageSession } from "@/lib/superadmin-page";
import { getManagedActivationEnvironment } from "@/lib/superadmin-activation";

type Props = { params: Promise<{ tenantId: string }>; searchParams: Promise<{ tab?: string | string[] }> };

export default async function ManagedClientPage({ params, searchParams }: Props) {
  const parsed = z.string().uuid().safeParse((await params).tenantId);
  if (!parsed.success) notFound();
  const requestHeaders = await headers();
  const { locale } = localeFromRequestHeaders(requestHeaders);
  const session = await requireSuperAdminPageSession();
  const tenantId = parsed.data;
  const chosen = (await searchParams).tab;
  const context = { db: getAppDatabase().db }, input = { actorUserId: session.user.id, tenantId };
  const environment = getManagedActivationEnvironment();
  const [workspace, numbers] = await Promise.all([
    readManagedClientWorkspace(context, { ...input, environment }),
    listManagedPhoneNumbers(context, input),
  ]).catch((error: unknown) => {
    if (typeof error === "object" && error !== null && "status" in error && error.status === 404) notFound();
    throw error;
  });
  const { record, readiness, limits, usage, capabilities, diagnostics, checklist, incidents } = workspace;
  // A client who is already live is opened to see how it's going, not to set it up.
  const tab = CLIENT_TABS.find((name) => name === chosen) ?? (readiness.status === "active" ? "activity" : "setup");
  const phone = numbers.find((number) => number.businessId === tenantId && number.status === "active") ?? null;

  let content: ReactNode;
  if (tab === "setup") {
    const billing = await readManagedTenantBilling(context, input);
    content = <div className="flex flex-col gap-8"><ClientBilling billing={billing} defaults={{ name: record.draft.name, email: record.draft.ownerEmail }} tenantId={tenantId} /><ManagedClientSetup billed={billing !== null} checklist={checklist.items} invitation={{ status: diagnostics.ownerInvitation.status, expiresAt: diagnostics.ownerInvitation.expiresAt, sentAt: diagnostics.ownerInvitation.sentAt }} limitsConfigured={limits.configured} ownerEmail={record.draft.ownerEmail} phoneAssigned={phone !== null} readiness={readiness} senderEmail={environment.senderEmail} /></div>;
  } else if (tab === "details") {
    content = <ManagedClientForm approvedSender={environment.senderEmail} editable={record.editable} initial={record.draft} live={record.live} ownerVerified={readiness.checks.verifiedOwner} revision={record.revision} savedSender={record.savedSender} tenantId={tenantId} version={record.version} />;
  } else if (tab === "phone") {
    const others = (await listManagedClientBoard(context, { actorUserId: session.user.id })).filter((client) => client.managed && client.id !== tenantId);
    content = <div className="flex flex-col gap-8"><ManagedClientPhones clients={others.map(({ id, name, phone: current }) => ({ id, name, phone: current }))} clientActive={readiness.status === "active"} numbers={numbers} tenantId={tenantId} voiceEnabled={readiness.voiceEnabled} /><ManagedClientOperationalLimits initial={limits} usage={usage} /><ManagedClientCapabilities initial={capabilities} tenantId={tenantId} /></div>;
  } else if (tab === "activity") {
    const workers = await listManagedWorkerHealth(context, { actorUserId: session.user.id });
    content = <ClientActivity locale={locale} phoneAssigned={phone !== null} serviceStatus={workers.serviceStatus} workspace={workspace} />;
  } else {
    content = <ManagedClientUnitEconomics data={await readManagedClientUnitEconomics(context, input)} locale={locale} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <ClientHeader client={{ id: tenantId, name: record.draft.name, status: readiness.status, ownerEmail: record.draft.ownerEmail, phone: phone?.e164 ?? null, timezone: record.draft.timezone, canActivate: readiness.canActivate }} />
      <ClientTabs attention={{ activity: incidents.length }} current={tab} tenantId={tenantId} />
      {content}
    </div>
  );
}
