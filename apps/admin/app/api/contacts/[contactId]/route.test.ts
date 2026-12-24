import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ block: vi.fn(), combine: vi.fn(), outcome: vi.fn() }));
vi.mock("@lobbystack/domain", () => ({ combineContacts: m.combine, deleteContact: vi.fn(), getContactDetail: vi.fn(), setContactSmsManualBlock: m.block, setLeadOutcome: m.outcome }));
vi.mock("@/lib/domain-context", () => ({ createDomainContext: () => ({}) }));
vi.mock("@/lib/api-helpers", () => ({
  asApiResponse: (error: Error) => Response.json({ error: error.message }, { status: 500 }),
  readJson: (request: Request) => request.json(),
  requireOperatorBusiness: async () => ({ session: { user: { id: "user" } }, businessId: "business" }),
  withOperatorTransaction: vi.fn(),
}));

import { PATCH } from "./route";

const other = "3d0f7c1e-52a4-4a53-9d0a-0f4f7a3f9b11";
const target = { userId: "user", businessId: "business", contactId: "contact" };
const patch = (body: unknown) => PATCH(new Request("https://lmc.test/api/contacts/contact", { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ contactId: "contact" }) });

describe("changing a lead", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("records or clears the verdict in the caller's own business", async () => {
    m.outcome.mockResolvedValue("won");
    expect(await (await patch({ outcome: "won" })).json()).toEqual({ contactId: "contact", status: "won" });
    expect(m.outcome).toHaveBeenCalledWith({}, { ...target, outcome: "won" });
    m.outcome.mockResolvedValue("open");
    expect((await patch({ outcome: null })).status).toBe(200);
    m.outcome.mockResolvedValue(null);
    expect((await patch({ outcome: "lost" })).status).toBe(404);
  });

  it("answers a merge with the record that stays", async () => {
    m.combine.mockResolvedValue(other);
    expect(await (await patch({ combineWith: other })).json()).toEqual({ contactId: other });
    expect(m.combine).toHaveBeenCalledWith({}, { ...target, otherContactId: other });
  });

  it("refuses unknown or mixed changes without touching anything", async () => {
    for (const body of [{}, { outcome: "booked" }, { combineWith: "nope" }, { outcome: "won", smsBlocked: true }]) expect((await patch(body)).status).toBe(400);
    expect([m.block, m.combine, m.outcome].every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });
});
