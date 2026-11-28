import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn(), session: vi.fn() }));
vi.mock("@lobbystack/domain", () => ({ readManagedOnboardingChecklist: mocks.read, updateManagedOnboardingChecklist: mocks.update }));
vi.mock("@/lib/superadmin", () => ({ requireSuperAdminSession: mocks.session }));
vi.mock("@/lib/api-helpers", () => ({ getAppDatabase: () => ({ db: {} }), readJson: (request: Request) => request.json(), asApiResponse: (error: unknown) => NextResponse.json({ error: error instanceof Error ? error.message : "failed" }, { status: typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 500 }) }));

import { GET, PATCH } from "./route";

const tenantId = "11111111-1111-4111-8111-111111111111";
const context = { params: Promise.resolve({ tenantId }) };

describe("managed client onboarding checklist API", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.session.mockResolvedValue({ user: { id: "admin" } }); mocks.read.mockResolvedValue({ tenantId, items: {} }); mocks.update.mockResolvedValue({ tenantId, items: {} }); });

  it("requires superadmin authorization for reads and writes", async () => {
    mocks.session.mockRejectedValue(Object.assign(new Error("forbidden"), { status: 403 }));
    expect((await GET(new Request("http://localhost"), context)).status).toBe(403);
    expect((await PATCH(new Request("http://localhost", { method: "PATCH", body: JSON.stringify({ items: {} }) }), context)).status).toBe(403);
    expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.update).not.toHaveBeenCalled();
  });

  it("uses only the route tenant and authenticated actor, rejecting extra input", async () => {
    const invalid = await PATCH(new Request("http://localhost", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenantId: "other", items: {} }) }), context);
    expect(invalid.status).toBe(400); expect(mocks.update).not.toHaveBeenCalled();
    const result = await PATCH(new Request("http://localhost", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: { paymentConfirmed: true } }) }), context);
    expect(result.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith({ db: {} }, expect.objectContaining({ actorUserId: "admin", tenantId, items: { paymentConfirmed: true } }));
  });
});
