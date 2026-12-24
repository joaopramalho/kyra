import { headers } from "next/headers";
import Link from "next/link";
import { Plus } from "lucide-react";
import { listManagedClientBoard } from "@lobbystack/domain";

import { ClientBoard } from "@/components/operator/client-board";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { getAppDatabase } from "@/lib/api-helpers";
import { translateInternal } from "@/lib/internal-translations";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { requireSuperAdminSession } from "@/lib/superadmin";

export default async function SuperAdminClientsPage() {
  const requestHeaders = await headers();
  const { locale } = localeFromRequestHeaders(requestHeaders);
  const t = (key: string) => translateInternal(locale, key);
  const session = await requireSuperAdminSession(new Headers(requestHeaders));
  const clients = await listManagedClientBoard({ db: getAppDatabase().db }, { actorUserId: session.user.id });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader actions={<Link className={buttonVariants()} href="/internal/clients/new"><Plus data-icon="inline-start" />{t("board.create")}</Link>} description={t("board.description")} title={t("board.title")} />
      <ClientBoard clients={clients} />
    </div>
  );
}
