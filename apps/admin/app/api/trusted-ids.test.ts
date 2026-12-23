import { beforeEach, describe, expect, it, vi } from "vitest";

const domain = vi.hoisted(() => ({
  updateBusiness: vi.fn(), updateService: vi.fn(), updateKnowledgeSnippet: vi.fn(), assignStaffToService: vi.fn(), unassignStaffFromService: vi.fn(),
}));
vi.mock("@lobbystack/domain", () => domain);
vi.mock("@/lib/domain-context", () => ({ createDomainContext: () => ({}) }));
vi.mock("@/lib/api-helpers", () => ({
  asApiResponse: (error: unknown) => { throw error; },
  readJson: (request: Request) => request.json(),
  requireOperatorBusiness: async () => ({ session: { user: { id: "session-user" } }, businessId: "session-business" }),
}));

import { PATCH as patchBusiness } from "./businesses/route";
import { PATCH as patchService } from "./catalog/[serviceId]/route";
import { PATCH as patchSnippet } from "./knowledge/snippets/[snippetId]/route";

const request = (body: unknown) => new Request("http://localhost/api", { method: "PATCH", body: JSON.stringify(body) });
const staffId = "22222222-2222-4222-8222-222222222222";
const trusted = { userId: "session-user", businessId: "session-business" };
const routes = [
  { name: "business", send: (body: unknown) => patchBusiness(request(body)), write: domain.updateBusiness, body: { name: "New name", websiteUrl: null }, target: trusted },
  { name: "service", send: (body: unknown) => patchService(request(body), { params: Promise.resolve({ serviceId: "path-service" }) }), write: domain.updateService, body: { active: false }, target: { ...trusted, serviceId: "path-service" } },
  { name: "snippet", send: (body: unknown) => patchSnippet(request(body), { params: Promise.resolve({ snippetId: "path-snippet" }) }), write: domain.updateKnowledgeSnippet, body: { title: "New title", active: true }, target: { ...trusted, snippetId: "path-snippet" } },
];

beforeEach(() => vi.clearAllMocks());

describe.each(routes)("$name update", ({ send, write, body, target }) => {
  it("acts as the signed-in user on the resolved record", async () => {
    expect((await send(body)).status).toBe(200);
    expect(write).toHaveBeenCalledWith({}, { ...body, ...target });
  });

  it.each(["userId", "businessId", "serviceId", "snippetId", "id"])("refuses a %s in the body", async (key) => {
    expect((await send({ ...body, [key]: "33333333-3333-4333-8333-333333333333" })).status).toBe(400);
    expect(write).not.toHaveBeenCalled();
  });
});

it("still assigns and removes staff on a service", async () => {
  const send = routes[1]!.send;
  expect((await send({ staffId, assigned: true })).status).toBe(200);
  expect(domain.assignStaffToService).toHaveBeenCalledWith({}, { ...trusted, serviceId: "path-service", staffId });
  expect((await send({ staffId, assigned: false })).status).toBe(200);
  expect(domain.unassignStaffFromService).toHaveBeenCalledOnce();
});
