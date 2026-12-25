import { headers } from "next/headers";
import { listManagedClientBoard } from "@lobbystack/domain";

import { AgentEvaluations } from "@/components/operator/agent-evaluations";
import { PageHeader } from "@/components/page-header";
import { getAppDatabase } from "@/lib/api-helpers";
import { translateInternal } from "@/lib/internal-translations";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { requireSuperAdminPageSession } from "@/lib/superadmin-page";

export default async function EvaluationsPage() {
  const { locale } = localeFromRequestHeaders(await headers());
  const session = await requireSuperAdminPageSession();
  const clients = await listManagedClientBoard({ db: getAppDatabase().db }, { actorUserId: session.user.id });
  return (
    <div className="flex flex-col gap-8">
      <PageHeader description={translateInternal(locale, "evaluation.description")} title={translateInternal(locale, "evaluation.title")} />
      <AgentEvaluations clients={clients.map(({ id, name, phone, phoneVoiceEnabled, voiceEnabled }) => ({ id, name, phone, callable: Boolean(phone) && phoneVoiceEnabled && voiceEnabled }))} />
    </div>
  );
}
