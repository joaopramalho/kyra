import { stripeCommercialConfig } from "@/lib/stripe-commercial";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { z } from "zod";
import { listManagedOperationalIncidents, listManagedPhoneNumbers, listManagedWorkerHealth, MANAGED_ONBOARDING_ITEMS, readManagedClientReadiness, readManagedClientUnitEconomics, readManagedLmcDraft, readManagedOnboardingChecklist, readManagedOperationalDiagnostics, readManagedOperationalLimits, readManagedOperationalUsage, readManagedTenantCapabilities } from "@lobbystack/domain";
import { ManagedClientActivation } from "@/components/managed-client-activation";
import { ManagedClientForm } from "@/components/managed-client-form";
import { ManagedClientChecklist } from "@/components/managed-client-checklist";
import { ManagedClientPhones } from "@/components/managed-client-phones";
import { ManagedClientOperationalLimits } from "@/components/managed-client-operational-limits";
import { ManagedClientCapabilities } from "@/components/managed-client-capabilities";
import { ManagedClientDiagnostics } from "@/components/managed-client-diagnostics";
import { ManagedClientUnitEconomics } from "@/components/managed-client-unit-economics";
import { getAppDatabase } from "@/lib/api-helpers";
import { getManagedActivationEnvironment } from "@/lib/superadmin-activation";
import { requireSuperAdminSession } from "@/lib/superadmin";

export default async function ManagedClientPage({ params }: { params: Promise<{ tenantId: string }> }) {
  const parsed = z.string().uuid().safeParse((await params).tenantId);
  if (!parsed.success) notFound();
  const session = await requireSuperAdminSession(new Headers(await headers()));
  let record;
  let readiness;
  let checklist!: Awaited<ReturnType<typeof readManagedOnboardingChecklist>>;
  let phoneNumbers!: Awaited<ReturnType<typeof listManagedPhoneNumbers>>;
  let operationalLimits!: Awaited<ReturnType<typeof readManagedOperationalLimits>>;
  let usage!: Awaited<ReturnType<typeof readManagedOperationalUsage>>;
  let capabilities!: Awaited<ReturnType<typeof readManagedTenantCapabilities>>;
  let diagnostics!: Awaited<ReturnType<typeof readManagedOperationalDiagnostics>>;
  let workerHealth!: Awaited<ReturnType<typeof listManagedWorkerHealth>>;
  let incidents!: Awaited<ReturnType<typeof listManagedOperationalIncidents>>;
  let unitEconomics!: Awaited<ReturnType<typeof readManagedClientUnitEconomics>>;
  try {
    [record, readiness, checklist, phoneNumbers, operationalLimits, usage, capabilities, diagnostics, workerHealth, incidents, unitEconomics] = await Promise.all([
      readManagedLmcDraft({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data }),
      readManagedClientReadiness({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data, environment: getManagedActivationEnvironment() }),
      readManagedOnboardingChecklist({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data }),
      listManagedPhoneNumbers({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data }),
      readManagedOperationalLimits({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data }),
      readManagedOperationalUsage({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data }),
      readManagedTenantCapabilities({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data }),
      readManagedOperationalDiagnostics({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data }),
      listManagedWorkerHealth({ db: getAppDatabase().db }, { actorUserId: session.user.id }),
      listManagedOperationalIncidents({ db: getAppDatabase().db }, { actorUserId: session.user.id, businessId: parsed.data, limit: 10 }),
      readManagedClientUnitEconomics({ db: getAppDatabase().db }, { actorUserId: session.user.id, tenantId: parsed.data }),
    ]);
  } catch (error) {
    if (typeof error === "object" && error !== null && "status" in error && error.status === 404) notFound();
    throw error;
  }
  const checklistItems = Object.fromEntries(MANAGED_ONBOARDING_ITEMS.map((key) => [key, checklist.items[key] === true])) as Record<typeof MANAGED_ONBOARDING_ITEMS[number], boolean>;
  const groups = [
    { id: "go-live", title: "Going live", content: <><ManagedClientActivation initial={readiness} /><ManagedClientChecklist initial={checklistItems} tenantId={record.tenantId} /></> },
    { id: "details", title: "Business details", content: <ManagedClientForm initial={record.draft} revision={record.revision} tenantId={record.tenantId} /> },
    { id: "phone", title: "Phone and limits", content: <><ManagedClientPhones initial={phoneNumbers} tenantId={record.tenantId} tenantActive={readiness.status === "active"} voiceEnabled={readiness.voiceEnabled} /><ManagedClientOperationalLimits initial={operationalLimits} usage={usage} /><ManagedClientCapabilities initial={capabilities} tenantId={record.tenantId} /></> },
    { id: "health", title: "Health", content: <ManagedClientDiagnostics initial={diagnostics} readiness={readiness} workerHealth={workerHealth} incidents={incidents.data} phoneNumbers={phoneNumbers} unitEconomics={unitEconomics} providerConfig={{ twilio: Boolean(process.env.TWILIO_ACCOUNT_SID?.trim() && process.env.TWILIO_AUTH_TOKEN?.trim()), openai: Boolean(process.env.OPENAI_API_KEY?.trim()), email: Boolean(process.env.RESEND_API_KEY?.trim() || process.env.SMTP_HOST?.trim()), billing: diagnostics.billing.source === "stripe" ? Boolean(stripeCommercialConfig()) : Boolean(process.env.POLAR_ACCESS_TOKEN?.trim() && process.env.POLAR_ORGANIZATION_ID?.trim()) }} /> },
    { id: "money", title: "Revenue and costs", content: <ManagedClientUnitEconomics data={unitEconomics} /> },
  ];
  return <div className="flex flex-col gap-8">
    <div><h1 className="type-page-title">{record.draft.name}</h1><p className="mt-1 text-sm text-muted-foreground">Version {record.revision}. Saving changes doesn’t turn anything on.</p></div>
    <nav aria-label="Client sections" className="sticky top-[66px] z-10 -mx-2 flex gap-1 overflow-x-auto bg-background px-2 py-2">
      {groups.map((group) => <a className="shrink-0 rounded-xl px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={`#${group.id}`} key={group.id}>{group.title}</a>)}
    </nav>
    {groups.map((group) => <section aria-label={group.title} className="flex scroll-mt-32 flex-col gap-4" id={group.id} key={group.id}>{group.content}</section>)}
  </div>;
}
