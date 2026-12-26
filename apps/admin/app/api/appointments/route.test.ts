import type * as DomainModule from "@lobbystack/domain";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const mocks = vi.hoisted(() => ({ book: vi.fn(), services: vi.fn(), times: vi.fn(), business: vi.fn() }));
vi.mock("@/lib/domain-context", () => ({ createDomainContext: () => ({}) }));
vi.mock("@lobbystack/domain", async (original) => ({ ...(await original<typeof DomainModule>()), bookAppointment: mocks.book, listBookableServices: mocks.services, listOpenTimes: mocks.times }));
vi.mock("@/lib/api-helpers", () => ({
  readJson: async (request: Request) => await request.json(),
  jsonError: (message: string, status = 400, code?: string) => Object.assign(new Error(message), { status, code }),
  asApiResponse: (error: unknown) => Response.json({ code: (error as { code?: string }).code }, { status: error instanceof ZodError ? 400 : (error as { status?: number }).status ?? 500 }),
  requireOperatorBusiness: mocks.business,
  withOperatorTransaction: vi.fn(),
}));

import { GET as openings } from "./openings/route";
import { POST } from "./route";

const serviceId = "11111111-1111-4111-8111-111111111111";
const visit = { serviceId, startsAt: "2030-07-01T13:00:00.000Z", timezone: "America/New_York", contactName: "Ana Diaz", contactPhone: "(305) 555-0161" };
const post = (body: unknown) => POST(new Request("http://localhost/api/appointments", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.business.mockResolvedValue({ session: { user: { id: "user" } }, businessId: "business" });
  mocks.book.mockResolvedValue({ appointmentId: "appointment" });
});

describe("booking an appointment by hand", () => {
  it("books it for the signed-in team, with the phone number in the form callers have", async () => {
    const response = await post({ ...visit, serviceLocation: { line1: "12 Main Street", city: "Miami", country: "US" }, issueDescription: "AC is dripping" });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ appointmentId: "appointment" });
    expect(mocks.business).toHaveBeenCalledWith(expect.anything(), { pilotCapability: "voice" });
    expect(mocks.book).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      businessId: "business", userId: "user", contactPhone: "+13055550161", sourceChannel: "dashboard",
      intake: { serviceLocation: expect.objectContaining({ line1: "12 Main Street" }), answers: { issueDescription: "AC is dripping" } },
    }));
  });

  it.each([
    ["That time is no longer available.", undefined, 409, "time_unavailable"],
    ["No staff member is available.", undefined, 409, "time_unavailable"],
    ["Service is not available.", undefined, 409, "service_unavailable"],
    ["Outside the area.", "outside_service_area", 400, "outside_service_area"],
    ["Address needed.", "missing_required_fields", 400, "missing_required_fields"],
  ])("explains %s", async (message, code, status, reported) => {
    mocks.book.mockRejectedValue(Object.assign(new Error(message), { code }));
    const response = await post(visit);
    expect([response.status, await response.json()]).toEqual([status, { code: reported }]);
  });

  it("refuses a phone number it can't call and fields it doesn't know", async () => {
    expect(await (await post({ ...visit, contactPhone: "12" })).json()).toEqual({ code: "invalid_phone" });
    expect((await post({ ...visit, businessId: "another" })).status).toBe(400);
    expect(mocks.book).not.toHaveBeenCalled();
  });
});

describe("open times", () => {
  const get = (query: string) => openings(new Request(`http://localhost/api/appointments/openings${query}`));

  it("lists the services, or one day's times for a service or an appointment", async () => {
    mocks.services.mockResolvedValue({ services: [] });
    mocks.times.mockResolvedValue({ openings: [] });
    const operator = { userId: "user", businessId: "business" };
    expect((await get("?businessId=business")).status).toBe(200);
    expect(mocks.services).toHaveBeenCalledWith(expect.anything(), operator);
    await get(`?date=2030-07-01&serviceId=${serviceId}`);
    await get(`?date=2030-07-01&appointmentId=${serviceId}`);
    expect(mocks.times.mock.calls.map(([, input]) => input)).toEqual([{ ...operator, date: "2030-07-01", serviceId }, { ...operator, date: "2030-07-01", appointmentId: serviceId }]);
  });

  it("answers not found for a service that isn't theirs", async () => {
    mocks.times.mockRejectedValue(new Error("Service is not available."));
    const response = await get(`?date=2030-07-01&serviceId=${serviceId}`);
    expect([response.status, await response.json()]).toEqual([404, { code: "service_unavailable" }]);
  });

  it.each(["?date=2030-07-01", `?date=tomorrow&serviceId=${serviceId}`, `?date=2030-07-01&serviceId=${serviceId}&appointmentId=${serviceId}`])("refuses %s", async (query) => {
    expect((await get(query)).status).toBe(400);
    expect(mocks.times).not.toHaveBeenCalled();
  });
});
