import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ enqueue: vi.fn(), appointmentStatus: "confirmed", endsAt: "2030-01-01T00:00:00Z", cancel: vi.fn(), reschedule: vi.fn() }));
vi.mock("@/lib/domain-context", () => ({ createDomainContext: () => ({}) }));
vi.mock("@lobbystack/db", async (original) => ({ ...(await original()), enqueueOutbox: mocks.enqueue }));
vi.mock("@lobbystack/domain", () => ({ cancelAppointment: mocks.cancel, rescheduleAppointment: mocks.reschedule, effectiveServiceIntakePolicy: () => ({ serviceType: "onsite", fields: { serviceAddress: "required" } }), validateServiceIntake: (_policy: unknown, input: { serviceLocation: unknown }) => ({ ok: true, serviceLocation: input.serviceLocation, required: true }) }));
vi.mock("@/lib/api-helpers", () => ({
  readJson: async (request: Request) => await request.json(),
  jsonError: (message: string, status = 400) => Object.assign(new Error(message), { status }),
  asApiResponse: (error: unknown) => new Response("Error", { status: (error as { status?: number }).status ?? 500 }),
  withOperatorTransaction: async (_request: Request, callback: (input: unknown) => unknown) => {
    const batches = [[{ serviceId: "service", status: mocks.appointmentStatus, endsAt: new Date(mocks.endsAt), timezone: "America/New_York", intakeAnswers: null, contactName: null, contactPhone: null }], [{ intakePolicy: null }], [{ intakePolicy: null }]];
    const tx = {
      select: () => ({ from: () => ({ leftJoin: () => ({ where: () => ({ limit: async () => batches.shift() ?? [] }) }), where: () => ({ limit: async () => batches.shift() ?? [] }) }) }),
      update: () => ({ set: () => ({ where: () => ({ returning: async () => [{ revision: 4 }] }) }) }),
    };
    return await callback({ session: { user: { id: "user" } }, businessId: "business", tx });
  },
}));

import { PATCH } from "./route";
const params = { params: Promise.resolve({ appointmentId: "appointment" }) };
const patch = () => PATCH(new Request("http://localhost/api/appointments/appointment", { method: "PATCH", body: JSON.stringify({ serviceLocation: { line1: "123 Main Street", city: "Miami", country: "US" } }) }), params);

beforeEach(() => { vi.clearAllMocks(); mocks.appointmentStatus = "confirmed"; mocks.endsAt = "2030-01-01T00:00:00Z"; });

describe("corrected service-location calendar synchronization", () => {
  it("queues a sync of the existing appointment after a future address correction", async () => {
    expect((await patch()).status).toBe(200);
    expect(mocks.enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ topic: "calendar.syncAppointment", aggregateId: "appointment", payload: { appointmentId: "appointment", action: "location_corrected" } }));
  });

  it("does not sync a canceled appointment after an address correction", async () => {
    mocks.appointmentStatus = "canceled";
    expect((await patch()).status).toBe(200);
    expect(mocks.enqueue).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ topic: "calendar.syncAppointment" }));
  });
});

const change = (body: Record<string, unknown>) => PATCH(new Request("http://localhost/api/appointments/appointment", { method: "PATCH", body: JSON.stringify(body) }), params);
const target = { userId: "user", businessId: "business", appointmentId: "appointment" };

describe("canceling and moving an appointment from the dashboard", () => {
  it("cancels an upcoming appointment", async () => {
    expect((await change({ action: "cancel" })).status).toBe(200);
    expect(mocks.cancel).toHaveBeenCalledWith(expect.anything(), target);
  });

  it("moves an upcoming appointment to the chosen time", async () => {
    expect((await change({ action: "reschedule", startsAt: "2029-07-01T13:00:00.000Z" })).status).toBe(200);
    expect(mocks.reschedule).toHaveBeenCalledWith(expect.anything(), { ...target, startsAt: "2029-07-01T13:00:00.000Z" });
  });

  it("refuses to change an appointment that is over", async () => {
    mocks.endsAt = "2020-01-01T00:00:00Z";
    expect((await change({ action: "cancel" })).status).toBe(409);
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("refuses a past time, a canceled appointment and an unknown action", async () => {
    expect((await change({ action: "reschedule", startsAt: "2020-07-01T13:00:00.000Z" })).status).toBe(400);
    expect((await change({ action: "delete" })).status).toBe(400);
    // Without an offset the time could mean any timezone.
    expect((await change({ action: "reschedule", startsAt: "2029-07-01T09:00" })).status).toBe(400);
    mocks.appointmentStatus = "canceled";
    expect((await change({ action: "reschedule", startsAt: "2029-07-01T13:00:00.000Z" })).status).toBe(409);
    expect(mocks.reschedule).not.toHaveBeenCalled();
  });

  it("reports a taken time as a conflict", async () => {
    mocks.reschedule.mockRejectedValueOnce(new Error("That appointment time is no longer available."));
    expect((await change({ action: "reschedule", startsAt: "2029-07-01T13:00:00.000Z" })).status).toBe(409);
  });
});
