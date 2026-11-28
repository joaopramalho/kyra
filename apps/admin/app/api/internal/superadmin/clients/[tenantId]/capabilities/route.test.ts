import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn(), session: vi.fn() }));
vi.mock("@lobbystack/domain", () => ({ readManagedTenantCapabilities: mocks.read, updateManagedTenantCapabilities: mocks.update }));
vi.mock("@/lib/superadmin", () => ({ requireSuperAdminSession: mocks.session }));
vi.mock("@/lib/api-helpers", () => ({ getAppDatabase: () => ({ db: {} }), readJson: (request: Request) => request.json(), asApiResponse: (error: unknown) => NextResponse.json({ error: error instanceof Error ? error.message : "failed" }, { status: typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 500 }) }));
import { GET, PATCH } from "./route";

const tenantId = "11111111-1111-4111-8111-111111111111";
const context = { params: Promise.resolve({ tenantId }) };
const request = (method: string, body?: unknown) => new Request("http://localhost", { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

describe("superadmin tenant capabilities API", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.session.mockResolvedValue({ user: { id: "admin" } }); mocks.read.mockResolvedValue({ tenantId }); mocks.update.mockResolvedValue({ tenantId }); });
  it("requires the MFA-gated superadmin session", async () => {
    mocks.session.mockRejectedValue(Object.assign(new Error("MFA required"), { status: 403 }));
    expect((await GET(request("GET"), context)).status).toBe(403);
    expect((await PATCH(request("PATCH", { sms: false }), context)).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("scopes changes to the URL tenant and delegates server-side enforcement policy", async () => {
    const response = await PATCH(request("PATCH", { sms: false, appointment_booking: false }), context);
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith({ db: {} }, expect.objectContaining({ actorUserId: "admin", tenantId, capabilities: { sms: false, appointment_booking: false } }));
    await GET(request("GET"), context);
    expect(mocks.read).toHaveBeenCalledWith({ db: {} }, { actorUserId: "admin", tenantId });
  });
});
