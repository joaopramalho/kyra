import { after, NextResponse } from "next/server";
import { reportServerError } from "./error-reporting";
import { eq } from "drizzle-orm";

import { users, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";
import { accountSuspendedError, isLmcPilotSetupRequired, isTenantSuspended, requireBusinessMembership, resolveLmcPilotPageAccess } from "@lobbystack/domain";
import {
  hasPilotDashboardCapability,
  isPilotMode,
  isUuid,
  type PilotDashboardCapability,
} from "@lobbystack/shared";

import { getSession, type Session } from "./auth";
import { getDatabase } from "./databases";

export type ApiErrorPayload = {
  error: string;
  code?: string;
};

export type ApiPagination = {
  limit: number;
  offset: number;
  total?: number;
  hasNext: boolean;
};

export type ApiMutationPayload<T extends Record<string, unknown> = Record<string, never>> = {
  ok: true;
} & T;

export function getAppDatabase() {
  return getDatabase("lobbystack_app");
}

export function getWorkerDatabase() {
  return getDatabase("lobbystack_worker");
}

export function getDispatcherDatabase() {
  return getDatabase("lobbystack_dispatcher");
}

/** The finance endpoint may only use its separately provisioned read role. */
export function getFinanceExportDatabase() {
  if (!process.env.LOBBYSTACK_FINANCE_EXPORT_DATABASE_URL) {
    throw new Error("Finance export database role is not configured.");
  }
  return getDatabase("lobbystack_finance_export");
}

export function jsonError(message: string, status = 400, code?: string): NextResponse {
  return NextResponse.json({ error: message, ...(code ? { code } : {}) }, { status });
}

export function parsePagination(request: Request, defaults: { limit?: number; maxLimit?: number } = {}): { limit: number; offset: number } {
  const url = new URL(request.url);
  const maxLimit = defaults.maxLimit ?? 100;
  const requestedLimit = Number(url.searchParams.get("limit") ?? defaults.limit ?? 50);
  const requestedOffset = Number(url.searchParams.get("offset") ?? 0);
  return {
    limit: Number.isFinite(requestedLimit) ? Math.min(Math.max(Math.trunc(requestedLimit), 1), maxLimit) : defaults.limit ?? 50,
    offset: Number.isFinite(requestedOffset) ? Math.max(Math.trunc(requestedOffset), 0) : 0,
  };
}

export function mutationResponse<T extends Record<string, unknown> = Record<string, never>>(data?: T, status = 200): NextResponse<ApiMutationPayload<T>> {
  return NextResponse.json({ ok: true, ...(data ?? {}) } as ApiMutationPayload<T>, { status });
}

// Far above any form or pasted document, far below what would strain the server.
const MAX_JSON_BYTES = 1_048_576;

export async function readJson(request: Request): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (const reader = request.body?.getReader(); reader;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > MAX_JSON_BYTES) {
      await reader.cancel();
      throw jsonError("The request is too large.", 413, "request_too_large");
    }
    chunks.push(part.value);
  }
  try {
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as unknown;
  } catch {
    throw jsonError("Invalid JSON body.", 400, "invalid_json");
  }
}

/** What someone whose account is suspended can still use: paying, their own login, and their other businesses. */
const SUSPENDED_API = /^\/api\/(?:billing(?:\/.*)?|account|preferences\/[a-z]+|businesses(?:\/switch)?|team\/accept)$/;

/** True when the business this person is working in, or the one the request names, is suspended. */
export async function suspendedBusinessForUser(userId: string, requested?: string | null): Promise<boolean> {
  const active = await activeBusinessIdForUser(userId);
  for (const businessId of new Set([active, requested])) {
    // Read as the person, so someone else's business reveals nothing.
    if (businessId && await withBusinessTransaction(getAppDatabase().db, { userId, businessId, actorType: "operator" }, async (tx) => await isTenantSuspended(tx, businessId))) return true;
  }
  return false;
}

export async function requireApiSession(request: Request): Promise<NonNullable<Session>> {
  try {
    const session = await getSession(request.headers);
    if (!session) {
      throw jsonError("Authentication required.", 401, "unauthorized");
    }
    if (!SUSPENDED_API.test(new URL(request.url).pathname) && await suspendedBusinessForUser(session.user.id, businessIdFromRequest(request))) {
      const error = accountSuspendedError();
      throw jsonError(error.message, error.status, error.code);
    }
    return session;
  } catch (error) {
    if (error instanceof Response) {
      throw error;
    }
    throw jsonError("Authentication service unavailable.", 503, "auth_unavailable");
  }
}

export async function requireProspectDemoOperator(request: Request): Promise<NonNullable<Session>> {
  const session = await requireApiSession(request);
  const operatorEmail = process.env.PROSPECT_DEMO_OPERATOR_EMAIL?.trim().toLowerCase();
  if (!operatorEmail) throw jsonError("Prospect demo operations are not configured.", 503, "demo_operator_unconfigured");
  if (session.user.email?.trim().toLowerCase() !== operatorEmail) throw jsonError("Prospect demo operator access is required.", 403, "forbidden");
  return session;
}

export function businessIdFromRequest(request: Request): string | null {
  const businessId = new URL(request.url).searchParams.get("businessId") ?? request.headers.get("x-business-id");
  if (businessId && !isUuid(businessId)) throw jsonError("businessId must be a UUID.", 400, "invalid_request");
  return businessId;
}

export async function activeBusinessIdForUser(userId: string): Promise<string | null> {
  return await withBusinessTransaction(getAppDatabase().db, { userId, actorType: "operator" }, async (tx) => {
    const [user] = await tx
      .select({ activeBusinessId: users.activeBusinessId })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return user?.activeBusinessId ?? null;
  });
}

/**
 * "calendar_connect" is "integrations" plus the owner of a client that was never
 * activated: activation needs their calendar, and capabilities start with activation.
 */
type PilotCapabilityRequirement = PilotDashboardCapability | "home" | "calendar_connect";

async function requirePilotDashboardCapability(
  session: NonNullable<Session>,
  businessId: string,
  requested?: PilotCapabilityRequirement,
): Promise<void> {
  if (!requested || !isPilotMode(process.env)) return;
  const context = { database: getAppDatabase().db, authDatabase: getDatabase("lobbystack_auth").db };
  if (requested === "calendar_connect" && await activeBusinessIdForUser(session.user.id) === businessId && await isLmcPilotSetupRequired(context, session.user.id)) return;
  const capability = requested === "calendar_connect" ? "integrations" : requested;
  const access = await resolveLmcPilotPageAccess(context, session.user.id);
  if (
    !access ||
    access.tenantId !== businessId ||
    (capability !== "home" && !hasPilotDashboardCapability(access.capabilities, capability))
  ) {
    // Match the outer pilot boundary: unavailable capabilities are not
    // discoverable and forged tenant selectors never become authorization.
    throw jsonError("Not found.", 404, "not_found");
  }
}

/** The signed-in user and the business the request targets, for domain calls that open their own transaction. */
export async function requireOperatorBusiness(
  request: Request,
  options: { pilotCapability?: PilotDashboardCapability } = {},
): Promise<{ session: NonNullable<Session>; businessId: string }> {
  const session = await requireApiSession(request);
  const businessId = businessIdFromRequest(request) ?? await activeBusinessIdForUser(session.user.id);
  if (!businessId) {
    throw jsonError("A businessId is required.", 400, "business_required");
  }
  await requirePilotDashboardCapability(session, businessId, options.pilotCapability);
  return { session, businessId };
}

export async function withOperatorTransaction<T>(
  request: Request,
  callback: (input: { session: NonNullable<Session>; businessId: string; tx: DatabaseTransaction }) => Promise<T>,
  options: {
    minimumRole?: "viewer" | "scheduler" | "business_admin" | "business_owner";
    pilotCapability?: PilotCapabilityRequirement;
  } = {},
): Promise<T> {
  const session = await requireApiSession(request);
  const businessId = businessIdFromRequest(request) ?? await activeBusinessIdForUser(session.user.id);
  if (!businessId) {
    throw jsonError("A businessId is required.", 400, "business_required");
  }
  await requirePilotDashboardCapability(session, businessId, options.pilotCapability);
  return await withBusinessTransaction(getAppDatabase().db, { userId: session.user.id, businessId, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, { userId: session.user.id, businessId, ...(options.minimumRole ? { minimumRole: options.minimumRole } : {}) });
    return await callback({ session, businessId, tx });
  });
}

/** Bad input that surfaces as a validation or database error rather than one with a status. */
function invalidInputResponse(error: unknown): NextResponse | undefined {
  if (!(error instanceof Error) || "status" in error) return undefined;
  if (error.name === "ZodError") return jsonError("Check the submitted details and try again.", 400, "invalid_request");
  // Drizzle wraps the PostgreSQL error in `cause`.
  for (const candidate of [error, error.cause] as Array<{ code?: unknown; routine?: unknown } | null | undefined>) {
    if (candidate?.code === "23505") return jsonError("That already exists.", 409, "conflict");
    if (candidate?.code === "22P02" && candidate.routine === "string_to_uuid") return jsonError("One of the ids isn't valid.", 400, "invalid_request");
  }
  return undefined;
}

export function asApiResponse(error: unknown): NextResponse {
  if (error instanceof NextResponse) {
    return error;
  }
  if (error instanceof Response) {
    return NextResponse.json({ error: "Request failed." }, { status: error.status });
  }
  const invalidInput = invalidInputResponse(error);
  if (invalidInput) return invalidInput;
  const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : 500;
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
  const message = status >= 500 ? "Request failed." : error instanceof Error ? error.message : "Request failed.";
  if (status >= 500) {
    const errorId = crypto.randomUUID();
    const report = () => reportServerError(error, { operation: "api_response", errorId });
    try { after(report); } catch { void report(); }
    return NextResponse.json({ error: message, errorId }, { status, headers: { "x-error-id": errorId } });
  }
  return jsonError(message, status, code);
}
