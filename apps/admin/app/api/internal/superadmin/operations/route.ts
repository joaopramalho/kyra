import { randomUUID } from "node:crypto";
import { acknowledgeManagedOperationalIncident, listManagedOperationalAlertDeliveries, listManagedOperationalIncidents, listManagedWorkerHealth, resolveManagedOperationalIncident } from "@lobbystack/domain";
import { NextResponse } from "next/server";
import { getAppDatabase } from "@/lib/api-helpers";
import { requireSuperAdminSession, SuperAdminAccessError } from "@/lib/superadmin";

export async function GET(request: Request) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const [workers, incidents, deliveries] = await Promise.all([
      listManagedWorkerHealth({ db: getAppDatabase().db }, { actorUserId: session.user.id }),
      listManagedOperationalIncidents({ db: getAppDatabase().db }, { actorUserId: session.user.id, status: "open", limit: 50 }),
      listManagedOperationalAlertDeliveries({ db: getAppDatabase().db }, { actorUserId: session.user.id }),
    ]);
    return NextResponse.json({ workers, incidents, deliveries });
  } catch (error) {
    if (error instanceof SuperAdminAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Could not load operations status." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || !("incidentId" in body) || typeof body.incidentId !== "string" || !("action" in body) || (body.action !== "acknowledge" && body.action !== "resolve")) {
      return NextResponse.json({ error: "Invalid incident action." }, { status: 400 });
    }
    const incidentId = body.incidentId;
    if (!/^[0-9a-f-]{36}$/i.test(incidentId)) return NextResponse.json({ error: "Invalid incident ID." }, { status: 400 });
    const input = { db: getAppDatabase().db };
    const auditInput = { actorUserId: session.user.id, incidentId, requestId: request.headers.get("x-request-id") ?? randomUUID() };
    const result = body.action === "acknowledge"
      ? await acknowledgeManagedOperationalIncident(input, auditInput)
      : await resolveManagedOperationalIncident(input, auditInput);
    return NextResponse.json({ incident: result });
  } catch (error) {
    if (error instanceof SuperAdminAccessError) return NextResponse.json({ error: error.message }, { status: error.status });
    const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : 500;
    return NextResponse.json({ error: status === 404 ? "Incident not found." : "Could not update incident." }, { status });
  }
}
