import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  list: vi.fn(),
  reply: vi.fn(),
  capability: vi.fn(),
}));
vi.mock("@/lib/api-helpers", () => ({
  requireOperatorBusiness: mocks.auth,
  getAppDatabase: () => ({ db: {} }),
  asApiResponse: () =>
    Response.json({ error: "Request failed" }, { status: 500 }),
}));
vi.mock("@lobbystack/db", () => ({
  withBusinessTransaction: (_db: unknown, _context: unknown, run: (tx: unknown) => Promise<unknown>) => run({}),
}));
vi.mock("@lobbystack/domain", () => ({
  requireTenantCapability: mocks.capability,
}));
vi.mock("@/lib/lmc-runtime", () => ({
  getLmcServices: () => ({
    workspace: { list: mocks.list },
    human: { reply: mocks.reply },
  }),
}));
import { GET } from "../../app/api/leads/route";
import { POST } from "../../app/api/leads/[leadId]/reply/route";
describe("LMC operator HTTP boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_LMC_EMAIL_LEADS_ENABLED", "true");
    mocks.auth.mockResolvedValue({
      session: { user: { id: "authenticated-user" } },
      businessId: "selected-business",
    });
    mocks.list.mockResolvedValue({ items: [] });
    mocks.reply.mockResolvedValue({ id: "message" });
    mocks.capability.mockResolvedValue(undefined);
  });
  it("uses the authenticated principal and selected workspace", async () => {
    expect(
      (await GET(new Request("http://localhost/api/leads?limit=25&offset=0")))
        .status,
    ).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(
      { tenantId: "selected-business", userId: "authenticated-user" },
      { limit: 25, offset: 0 },
    );
    expect(mocks.capability).toHaveBeenCalledWith(
      expect.anything(),
      "selected-business",
      "email_automation",
    );
    const body = {
      requestId: "22be1c6f-b8cb-4c28-9296-df31acc21462",
      text: "I will help personally.",
    };
    expect(
      (
        await POST(
          new Request("http://localhost", {
            method: "POST",
            body: JSON.stringify(body),
          }),
          { params: Promise.resolve({ leadId: "lead" }) },
        )
      ).status,
    ).toBe(200);
    expect(mocks.reply).toHaveBeenCalledWith(
      {
        tenantId: "selected-business",
        userId: "authenticated-user",
        leadId: "lead",
      },
      body,
    );
  });
  it("passes only supported lead filters to the tenant scoped workspace query", async () => {
    await GET(new Request("http://localhost/api/leads?limit=25&offset=25&search=ana&status=qualifying&view=ai_active"));
    expect(mocks.list).toHaveBeenCalledWith(
      { tenantId: "selected-business", userId: "authenticated-user" },
      { limit: 25, offset: 25, status: "qualifying", view: "ai_active", search: "ana" },
    );
  });
  it("rejects forged actor fields and oversized input before the domain command", async () => {
    for (const [body, status] of [
      [
        JSON.stringify({
          requestId: "22be1c6f-b8cb-4c28-9296-df31acc21462",
          text: "Hi",
          userId: "another-user",
        }),
        400,
      ],
      ["x".repeat(40_000), 413],
    ] as const) {
      expect(
        (
          await POST(
            new Request("http://localhost", { method: "POST", body }),
            { params: Promise.resolve({ leadId: "lead" }) },
          )
        ).status,
      ).toBe(status);
    }
    expect(mocks.reply).not.toHaveBeenCalled();
  });
  it("does not execute a domain query without a session", async () => {
    mocks.auth.mockRejectedValue(
      Response.json({ error: "Unauthorized" }, { status: 401 }),
    );
    expect((await GET(new Request("http://localhost/api/leads"))).status).toBe(
      401,
    );
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it("checks Email capability before accessing tenant lead data", async () => {
    mocks.capability.mockRejectedValue(new Error("tenant capability disabled"));
    await GET(new Request("http://localhost/api/leads"));
    expect(mocks.capability).toHaveBeenCalledWith(
      expect.anything(),
      "selected-business",
      "email_automation",
    );
    expect(mocks.list).not.toHaveBeenCalled();
  });
});
