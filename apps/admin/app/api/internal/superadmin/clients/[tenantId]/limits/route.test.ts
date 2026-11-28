import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn(), update: vi.fn(), session: vi.fn() }));
vi.mock("@lobbystack/domain", () => ({ readManagedOperationalLimits: mocks.read, updateManagedOperationalLimits: mocks.update }));
vi.mock("@/lib/superadmin", () => ({ requireSuperAdminSession: mocks.session }));
vi.mock("@/lib/api-helpers", () => ({ getAppDatabase: () => ({ db: {} }), readJson: (request: Request) => request.json(), asApiResponse: (error: unknown) => NextResponse.json({ error: error instanceof Error ? error.message : "failed" }, { status: typeof error === "object" && error !== null && "status" in error ? Number(error.status) : 500 }) }));

import { GET, PUT } from "./route";

const tenantId = "11111111-1111-4111-8111-111111111111";
const context = { params: Promise.resolve({ tenantId }) };

describe("managed operational limits API", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.session.mockResolvedValue({ user: { id: "admin" } }); mocks.read.mockResolvedValue({ tenantId, configured: false }); mocks.update.mockResolvedValue({ tenantId, configured: true }); });

  it("requires a superadmin session before reading or changing limits", async () => {
    mocks.session.mockRejectedValue(Object.assign(new Error("MFA required"), { status: 403 }));
    expect((await GET(new Request("http://localhost"), context)).status).toBe(403);
    expect((await PUT(new Request("http://localhost", { method: "PUT", body: "{}" }), context)).status).toBe(403);
    expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.update).not.toHaveBeenCalled();
  });

  it("uses only the validated route tenant for updates", async () => {
    const settings = { voiceMinutesLimit: 500, voiceCallCountLimit: 300, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: false, warningThresholdPercent: 75, limitBehavior: "block_new_calls" };
    const valid = await PUT(new Request("http://localhost", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) }), context);
    expect(valid.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith({ db: {} }, expect.objectContaining({ actorUserId: "admin", tenantId, settings }));
  });
});
