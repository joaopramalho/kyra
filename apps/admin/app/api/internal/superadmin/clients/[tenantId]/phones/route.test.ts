import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ assign: vi.fn(), list: vi.fn(), move: vi.fn(), unassign: vi.fn(), update: vi.fn(), session: vi.fn() }));
vi.mock("@lobbystack/domain", () => ({ assignManagedPhoneNumber: mocks.assign, listManagedPhoneNumbers: mocks.list, moveManagedPhoneNumber: mocks.move, unassignManagedPhoneNumber: mocks.unassign, updateManagedPhoneCapabilities: mocks.update }));
vi.mock("@/lib/superadmin", () => ({ requireSuperAdminSession: mocks.session }));
vi.mock("@/lib/api-helpers", () => ({ getAppDatabase: () => ({ db: {} }), readJson: (request: Request) => request.json(), asApiResponse: (error: unknown) => NextResponse.json({ error: error instanceof Error ? error.message : "failed" }, { status: typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 500 }) }));

import { DELETE, GET, PATCH, POST, PUT } from "./route";

const tenantId = "11111111-1111-4111-8111-111111111111";
const numberId = "22222222-2222-4222-8222-222222222222";
const context = { params: Promise.resolve({ tenantId }) };
const sid = "PN0123456789abcdef0123456789abcdef";

function request(method: string, body?: unknown) {
  return new Request(`http://localhost/api/internal/superadmin/clients/${tenantId}/phones`, {
    method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("superadmin managed phone API", () => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.session.mockResolvedValue({ user: { id: "platform-admin" } });
    mocks.list.mockResolvedValue([]); mocks.assign.mockImplementation(async (_ctx, input) => ({ id: numberId, businessId: input.tenantId, e164: input.e164, providerPhoneId: input.providerPhoneId, voiceEnabled: input.voiceEnabled, smsEnabled: input.smsEnabled, status: "active" }));
    mocks.update.mockResolvedValue({ tenantId, phoneNumberId: numberId, voiceEnabled: true, smsEnabled: false });
    mocks.unassign.mockResolvedValue({ tenantId, phoneNumberId: numberId, unassigned: true });
  });

  it("requires the MFA-gated superadmin session for every operation", async () => {
    mocks.session.mockRejectedValue(Object.assign(new Error("MFA required"), { status: 403 }));
    for (const response of [await GET(request("GET"), context), await PUT(request("PUT", {}), context), await PATCH(request("PATCH", {}), context), await DELETE(request("DELETE", {}), context), await POST(request("POST", {}), context)]) expect(response.status).toBe(403);
    expect(mocks.list).not.toHaveBeenCalled(); expect(mocks.assign).not.toHaveBeenCalled(); expect(mocks.update).not.toHaveBeenCalled(); expect(mocks.unassign).not.toHaveBeenCalled(); expect(mocks.move).not.toHaveBeenCalled();
  });

  it("moves a number to the chosen client, from the client in the address", async () => {
    const toTenantId = "33333333-3333-4333-8333-333333333333";
    mocks.move.mockResolvedValue({ tenantId: toTenantId, phoneNumberId: numberId, e164: "+14155550123" });
    expect((await POST(request("POST", { phoneNumberId: numberId, toTenantId }), context)).status).toBe(200);
    expect(mocks.move).toHaveBeenCalledWith({ db: {} }, expect.objectContaining({ actorUserId: "platform-admin", tenantId, toTenantId, phoneNumberId: numberId }));
    expect((await POST(request("POST", { phoneNumberId: numberId, toTenantId, tenantId: "foreign" }), context)).status).toBe(400);
    expect(mocks.move).toHaveBeenCalledTimes(1);
  });

  it("assigns an existing voice-only Twilio number to only the route tenant", async () => {
    const response = await PUT(request("PUT", { e164: "+14155550123", providerPhoneId: sid, voiceEnabled: true, smsEnabled: false }), context);
    expect(response.status).toBe(200);
    expect(mocks.assign).toHaveBeenCalledWith({ db: {} }, expect.objectContaining({ actorUserId: "platform-admin", tenantId, e164: "+14155550123", providerPhoneId: sid, voiceEnabled: true, smsEnabled: false, replace: false }));
  });

  it("validates input and rejects tenant identifiers supplied in the body", async () => {
    const invalid = await PUT(request("PUT", { tenantId: "foreign", e164: "+14155550123", providerPhoneId: sid, voiceEnabled: true, smsEnabled: false }), context);
    expect(invalid.status).toBe(400); expect(mocks.assign).not.toHaveBeenCalled();
  });

  it("routes replacement, capability changes, unassignment, and inventory reads through their domain operations", async () => {
    await PUT(request("PUT", { e164: "+14155550123", providerPhoneId: sid, voiceEnabled: true, smsEnabled: false, replace: true }), context);
    await PATCH(request("PATCH", { phoneNumberId: numberId, voiceEnabled: true, smsEnabled: true }), context);
    await DELETE(request("DELETE", { phoneNumberId: numberId }), context);
    await GET(request("GET"), context);
    expect(mocks.assign).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ tenantId, replace: true }));
    expect(mocks.update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actorUserId: "platform-admin", tenantId, phoneNumberId: numberId, smsEnabled: true }));
    expect(mocks.unassign).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actorUserId: "platform-admin", tenantId, phoneNumberId: numberId }));
    expect(mocks.list).toHaveBeenCalledWith(expect.anything(), { actorUserId: "platform-admin", tenantId });
  });
});
