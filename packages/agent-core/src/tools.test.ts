import { demoSnapshot, type BookingMode, type BusinessContextSnapshot } from "@lobbystack/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const domainMocks = vi.hoisted(() => ({ bookForCaller: vi.fn(), findOpenings: vi.fn(), lookupCallerAppointments: vi.fn(), rescheduleForCaller: vi.fn(), cancelForCaller: vi.fn(), verifyCallerForChange: vi.fn() }));
vi.mock("@lobbystack/domain", () => ({ verifyCallerForChange: domainMocks.verifyCallerForChange, rescheduleForCaller: domainMocks.rescheduleForCaller, cancelForCaller: domainMocks.cancelForCaller, bookForCaller: domainMocks.bookForCaller, findOpenings: domainMocks.findOpenings, lookupCallerAppointments: domainMocks.lookupCallerAppointments, sharedSmsSender: () => null }));

import { ActionLedger } from "./actions";
import { createReceptionistTools, type AgentToolContext } from "./tools";

function toolNames(overrides: Partial<AgentToolContext> & { bookingMode?: BookingMode; snapshot?: Partial<BusinessContextSnapshot> } = {}): string[] {
  const { bookingMode, snapshot, ...context } = overrides;
  return Object.keys(createReceptionistTools({
    domain: { db: {} as never },
    channel: "web_chat",
    ...context,
    snapshot: { ...demoSnapshot, ...snapshot, ...(bookingMode ? { bookingMode } : {}) },
  })).sort();
}

const callControl = { transfer: vi.fn(async () => "submitted" as const), hangup: vi.fn(async () => undefined) };

const offeredStartsAt = "2030-01-01T15:00:00.000Z";
beforeEach(() => {
  vi.clearAllMocks();
  domainMocks.findOpenings.mockResolvedValue({ ok: true, serviceName: "HVAC maintenance", date: "2030-01-01", timezone: "America/Toronto", openings: [{ startsAt: offeredStartsAt, displayTime: "Tuesday Jan 1, 10:00 AM" }] });
});

async function offerSlot(tools: ReturnType<typeof createReceptionistTools>) {
  const execute = tools.findAvailability!.execute! as (input: object, options: object) => Promise<unknown>;
  await execute({ serviceName: "HVAC maintenance", date: "2030-01-01" }, { toolCallId: "offer", messages: [] });
}

describe("createReceptionistTools", () => {
  it("uses trusted Caller ID by default and keeps SMS consent independent", async () => {
    domainMocks.bookForCaller.mockResolvedValue({ ok: true, appointmentId: "apt_1", serviceName: "HVAC maintenance", startsAt: "2030-01-01T15:00:00.000Z" });
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot });
    await offerSlot(tools);
    const execute = tools.bookAppointment!.execute! as (input: object, options: object) => Promise<unknown>;
    await expect(execute({ serviceName: "HVAC maintenance", startsAt: "2030-01-01T15:00:00.000Z", smsConsentGranted: false }, { toolCallId: "1", messages: [] })).resolves.toMatchObject({ ok: true });
    expect(domainMocks.bookForCaller).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ contactPhone: "+14165550100", smsConsentGranted: false }));
  });

  it("offers texts only when the runtime and the business can really send them", async () => {
    domainMocks.bookForCaller.mockResolvedValue({ ok: true, appointmentId: "apt_1" });
    const smsConsent = async (context: Partial<AgentToolContext>) => {
      const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot, ...context });
      await offerSlot(tools);
      const execute = tools.bookAppointment!.execute! as (input: object, options: object) => Promise<unknown>;
      await execute({ serviceName: "HVAC maintenance", startsAt: offeredStartsAt, smsConsentGranted: true }, { toolCallId: "sms", messages: [] });
      return { granted: domainMocks.bookForCaller.mock.lastCall![1].smsConsentGranted, codes: "sendAppointmentChangeOtp" in tools };
    };
    await expect(smsConsent({ textingReady: true })).resolves.toEqual({ granted: true, codes: true });
    await expect(smsConsent({})).resolves.toEqual({ granted: false, codes: false });
    await expect(smsConsent({ textingReady: true, snapshot: { ...demoSnapshot, contactChannels: { phoneNumber: "+14165550000" } } })).resolves.toEqual({ granted: false, codes: false });
  });

  it("sends a caller who needs a code to the team when codes can't be texted", async () => {
    domainMocks.verifyCallerForChange.mockResolvedValue({ ok: true, verified: false, requiresOtp: true, verificationId: "v1", status: "otp_required" });
    const verify = async (textingReady: boolean) => await (createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot, textingReady }).verifyAppointmentForChange!.execute! as (input: object, options: object) => Promise<unknown>)({ action: "cancel" }, { toolCallId: "verify", messages: [] });
    await expect(verify(true)).resolves.toMatchObject({ requiresOtp: true });
    await expect(verify(false)).resolves.toMatchObject({ ok: false, verified: false, reasonCode: "team_must_verify" });
  });

  it("records a committed booking once, and nothing for a refused one", async () => {
    domainMocks.bookForCaller.mockResolvedValueOnce({ ok: false, reason: "The booking could not be completed." }).mockResolvedValue({ ok: true, appointmentId: "apt_1" });
    const actions = new ActionLedger("America/New_York");
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot, actions });
    await offerSlot(tools);
    const execute = tools.bookAppointment!.execute! as (input: object, options: object) => Promise<unknown>;
    const input = { serviceName: "HVAC maintenance", startsAt: offeredStartsAt, smsConsentGranted: false };
    await execute(input, { toolCallId: "refused", messages: [] });
    expect(actions.all()).toEqual([]);
    await offerSlot(tools);
    await execute(input, { toolCallId: "booked", messages: [] });
    await execute(input, { toolCallId: "repeated", messages: [] });
    expect(actions.all()).toEqual([{ kind: "booked", serviceName: "HVAC maintenance", startsAt: offeredStartsAt }]);
  });

  it("retains address fields across corrected attempts and suppresses an unchanged failed booking", async () => {
    domainMocks.bookForCaller.mockResolvedValueOnce({ ok: false, reasonCode: "invalid_service_address", validationIssues: [{ field: "postalCode", code: "invalid_postal_code" }] }).mockResolvedValueOnce({ ok: true, appointmentId: "apt_fixed" });
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot });
    await offerSlot(tools);
    const execute = tools.bookAppointment!.execute! as (input: object, options: object) => Promise<unknown>;
    const booking = { serviceName: "HVAC maintenance", startsAt: offeredStartsAt, smsConsentGranted: false };
    const address = { line1: "123 Main Street", city: "Miami", country: "United States", postalCode: "bad" };
    await expect(execute({ ...booking, serviceLocation: address }, { toolCallId: "first", messages: [] })).resolves.toMatchObject({ ok: false });
    await execute({ ...booking, serviceLocation: address }, { toolCallId: "retry", messages: [] });
    expect(domainMocks.bookForCaller).toHaveBeenCalledTimes(1);
    await expect(execute({ ...booking, serviceLocation: { postalCode: "33101" } }, { toolCallId: "corrected", messages: [] })).resolves.toMatchObject({ ok: true });
    expect(domainMocks.bookForCaller).toHaveBeenCalledTimes(2);
    expect(domainMocks.bookForCaller).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ intake: { serviceLocation: { ...address, postalCode: "33101" } } }));
  });

  it("asks for the rest of an address given with a refused attempt instead of booking without it", async () => {
    domainMocks.bookForCaller.mockResolvedValue({ ok: true, appointmentId: "apt_address" });
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "web_voice", callerPhone: "+14165550100", snapshot: demoSnapshot });
    const execute = tools.bookAppointment!.execute! as (input: object, options: object) => Promise<unknown>;
    const booking = { serviceName: "HVAC maintenance", startsAt: offeredStartsAt };
    await expect(execute({ ...booking, serviceLocation: { line1: "123 Main Street" } }, { toolCallId: "early", messages: [] })).resolves.toMatchObject({ ok: false });
    await offerSlot(tools);
    domainMocks.bookForCaller.mockClear();
    await expect(execute(booking, { toolCallId: "retry", messages: [] })).resolves.toMatchObject({ ok: false, missingFields: ["city", "country"] });
    expect(domainMocks.bookForCaller).not.toHaveBeenCalled();
    await execute({ ...booking, serviceLocation: { city: "Miami", country: "US" } }, { toolCallId: "complete", messages: [] });
    expect(domainMocks.bookForCaller).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ intake: { serviceLocation: { line1: "123 Main Street", city: "Miami", country: "US" } } }));
  });

  it("normalizes an explicitly selected alternate phone but rejects the business DID", async () => {
    domainMocks.bookForCaller.mockResolvedValue({ ok: true, appointmentId: "apt_2", serviceName: "HVAC maintenance", startsAt: offeredStartsAt });
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: { ...demoSnapshot, contactChannels: { ...demoSnapshot.contactChannels, phoneNumber: "+17542191002" } } });
    await offerSlot(tools);
    const execute = tools.bookAppointment!.execute! as (input: object, options: object) => Promise<unknown>;
    const input = { serviceName: "HVAC maintenance", startsAt: offeredStartsAt, smsConsentGranted: false };
    await expect(execute({ ...input, contactPhone: "754 219 1003" }, { toolCallId: "2", messages: [] })).resolves.toMatchObject({ ok: true });
    expect(domainMocks.bookForCaller).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ contactPhone: "+17542191003" }));
    await expect(execute({ ...input, contactPhone: "7542191002" }, { toolCallId: "3", messages: [] })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining("business line") });
    expect(domainMocks.bookForCaller).toHaveBeenCalledTimes(1);
  });

  it("asks for a number only when both valid Caller ID and an approved alternate are absent", async () => {
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", snapshot: demoSnapshot });
    await offerSlot(tools);
    const execute = tools.bookAppointment!.execute! as (input: object, options: object) => Promise<unknown>;
    await expect(execute({ serviceName: "HVAC maintenance", startsAt: "2030-01-01T15:00:00.000Z", smsConsentGranted: false }, { toolCallId: "4", messages: [] })).resolves.toMatchObject({ ok: false, reason: expect.stringContaining("callback number") });
    expect(domainMocks.bookForCaller).not.toHaveBeenCalled();
  });

  it("does not repeat an unchanged availability lookup within the same call", async () => {
    domainMocks.findOpenings.mockResolvedValue({ ok: true, serviceName: "HVAC maintenance", openings: [{ startsAt: "2030-01-01T15:00:00.000Z" }] });
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", snapshot: demoSnapshot });
    const execute = tools.findAvailability!.execute! as (input: object, options: object) => Promise<unknown>;
    const input = { serviceName: "HVAC maintenance", date: "2030-01-01" };
    await execute(input, { toolCallId: "5", messages: [] });
    await execute(input, { toolCallId: "6", messages: [] });
    expect(domainMocks.findOpenings).toHaveBeenCalledTimes(1);
  });

  type Execute = (input: object, options: object) => Promise<Record<string, unknown>>;
  const run = async (tools: ReturnType<typeof createReceptionistTools>, name: string, input: object) => await (tools[name]!.execute! as Execute)(input, { toolCallId: name, messages: [] });
  const voiceTools = () => createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot });
  const lookup = { serviceName: "HVAC maintenance", date: "2030-01-01" };
  const booking = { serviceName: "HVAC maintenance", startsAt: offeredStartsAt, smsConsentGranted: false };
  const move = { appointmentId: "apt_1", verificationId: "ver_1", startsAt: offeredStartsAt, finalConfirmation: true };

  it("tries a failed booking again and checks availability again after losing a slot", async () => {
    domainMocks.bookForCaller.mockResolvedValueOnce({ ok: false, reason: "The booking could not be completed." }).mockResolvedValueOnce({ ok: false, reasonCode: "slot_unavailable", reason: "That time is no longer available." });
    const tools = voiceTools();
    await run(tools, "findAvailability", lookup);
    await expect(run(tools, "bookAppointment", booking)).resolves.toMatchObject({ ok: false });
    await expect(run(tools, "bookAppointment", booking)).resolves.toMatchObject({ reasonCode: "slot_unavailable" });
    expect(domainMocks.bookForCaller).toHaveBeenCalledTimes(2);
    // The lost time has to be offered again before it can be booked.
    await expect(run(tools, "bookAppointment", booking)).resolves.toMatchObject({ reason: expect.stringContaining("findAvailability") });
    await run(tools, "findAvailability", lookup);
    expect(domainMocks.findOpenings).toHaveBeenCalledTimes(2);
  });

  it("reuses an availability answer only briefly", async () => {
    vi.useFakeTimers();
    try {
      const tools = voiceTools();
      await run(tools, "findAvailability", lookup);
      vi.advanceTimersByTime(59_000);
      await run(tools, "findAvailability", lookup);
      expect(domainMocks.findOpenings).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(2_000);
      await run(tools, "findAvailability", lookup);
      expect(domainMocks.findOpenings).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("answers a repeated booking once, and books the time again after a cancellation", async () => {
    domainMocks.bookForCaller.mockResolvedValue({ ok: true, appointmentId: "apt_1" });
    domainMocks.cancelForCaller.mockResolvedValue({ ok: true });
    const tools = voiceTools();
    await run(tools, "findAvailability", lookup);
    await run(tools, "bookAppointment", booking);
    await run(tools, "bookAppointment", booking);
    expect(domainMocks.bookForCaller).toHaveBeenCalledTimes(1);
    await run(tools, "cancelAppointment", { appointmentId: "apt_1", verificationId: "ver_1", finalConfirmation: true });
    await run(tools, "findAvailability", lookup);
    expect(domainMocks.findOpenings).toHaveBeenCalledTimes(2);
    await run(tools, "bookAppointment", booking);
    expect(domainMocks.bookForCaller).toHaveBeenCalledTimes(2);
  });

  it("moves an appointment only to a time findAvailability returned", async () => {
    domainMocks.rescheduleForCaller.mockResolvedValue({ ok: true });
    const tools = voiceTools();
    await expect(run(tools, "rescheduleAppointment", move)).resolves.toMatchObject({ ok: false, reason: expect.stringContaining("findAvailability") });
    expect(domainMocks.rescheduleForCaller).not.toHaveBeenCalled();
    await run(tools, "findAvailability", { ...lookup, reschedulingAppointmentId: "apt_1" });
    expect(domainMocks.findOpenings).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ reschedulingAppointmentId: "apt_1" }));
    // A time that is only free because it moves the caller's own appointment can't be booked separately.
    await expect(run(tools, "bookAppointment", booking)).resolves.toMatchObject({ ok: false });
    expect(domainMocks.bookForCaller).not.toHaveBeenCalled();
    await expect(run(tools, "rescheduleAppointment", move)).resolves.toMatchObject({ ok: true });
  });

  it("accepts the canonical service name returned for an offered service alias", async () => {
    domainMocks.bookForCaller.mockResolvedValue({ ok: true, appointmentId: "apt_alias" });
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot });
    const find = tools.findAvailability!.execute! as (input: object, options: object) => Promise<unknown>;
    await find({ serviceName: "hvac-maintenance", date: "2030-01-01" }, { toolCallId: "alias", messages: [] });
    const book = tools.bookAppointment!.execute! as (input: object, options: object) => Promise<unknown>;
    await expect(book({ serviceName: "HVAC maintenance", startsAt: offeredStartsAt, smsConsentGranted: false }, { toolCallId: "book-alias", messages: [] })).resolves.toMatchObject({ ok: true });
    expect(domainMocks.bookForCaller).toHaveBeenCalledTimes(1);
  });

  it("checks the revised preferred time instead of reusing a mismatched availability result", async () => {
    domainMocks.findOpenings.mockResolvedValue({ ok: true, serviceName: "HVAC maintenance", openings: [
      { startsAt: "2030-01-01T14:00:00.000Z", displayTime: "9 AM" },
      { startsAt: "2030-01-01T17:00:00.000Z", displayTime: "12 PM" },
      { startsAt: "2030-01-01T20:00:00.000Z", displayTime: "3 PM" },
    ] });
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", snapshot: demoSnapshot });
    const execute = tools.findAvailability!.execute! as (input: object, options: object) => Promise<{ openings: Array<{ startsAt: string }> }>;
    await execute({ serviceName: "HVAC maintenance", date: "2030-01-01", preferredTime: "09:00" }, { toolCallId: "7", messages: [] });
    const revised = await execute({ serviceName: "HVAC maintenance", date: "2030-01-01", preferredTime: "15:00" }, { toolCallId: "8", messages: [] });
    expect(domainMocks.findOpenings).toHaveBeenCalledTimes(2);
    expect(domainMocks.findOpenings).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({ preferredHour24: 15 }));
    expect(revised.openings[0]?.startsAt).toBe("2030-01-01T14:00:00.000Z");
  });

  it("books directly by default", () => {
    expect(toolNames()).toEqual(["bookAppointment", "findAvailability", "getBusinessHours", "getBusinessServices", "searchKnowledge", "takeMessage"]);
  });

  it("takes requests instead of booking in request mode", () => {
    const names = toolNames({ bookingMode: "request" });
    expect(names).toContain("requestAppointment");
    expect(names).not.toContain("bookAppointment");
    expect(names).not.toContain("findAvailability");
  });

  it("offers no booking actions when booking is off", () => {
    const names = toolNames({ bookingMode: "off", channel: "voice", callerPhone: "+14165550100" });
    expect(names).toEqual(["getBusinessHours", "searchKnowledge", "takeMessage"]);
  });

  it("exposes only read-only business intelligence to email reasoning", () => {
    expect(toolNames({ channel: "email", toolPolicy: "information" })).toEqual([
      "getBusinessHours",
      "getBusinessServices",
      "searchKnowledge",
    ]);
  });

  it("offers appointment changes only when the call carries the caller's number", () => {
    expect(toolNames({ channel: "web_voice" })).not.toContain("cancelAppointment");
    expect(toolNames({ channel: "voice", callerPhone: "+14165550100" })).toEqual(expect.arrayContaining(["lookupAppointmentForChange", "verifyAppointmentForChange", "cancelAppointment", "rescheduleAppointment"]));
  });

  it("suppresses an unchanged failed appointment lookup and retries when a fact changes", async () => {
    domainMocks.lookupCallerAppointments.mockResolvedValue({ ok: true, reason: "no_match", matchingAppointmentCount: 0, matchingStrategy: "appointment_facts" });
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot });
    const execute = tools.lookupAppointmentForChange!.execute! as (input: object, options: object) => Promise<Record<string, unknown>>;
    const base = { callerName: "João", appointmentStartsAt: "November 18, 2026", serviceName: "AC Repair" };
    await execute(base, { toolCallId: "lookup-1", messages: [] });
    await expect(execute(base, { toolCallId: "lookup-2", messages: [] })).resolves.toMatchObject({ repeatSuppressed: true, reasonCode: "unchanged_query" });
    expect(domainMocks.lookupCallerAppointments).toHaveBeenCalledTimes(1);
    await execute({ ...base, serviceName: "HVAC Repair" }, { toolCallId: "lookup-3", messages: [] });
    expect(domainMocks.lookupCallerAppointments).toHaveBeenCalledTimes(2);
  });

  it("reports lookup system errors separately from a no-match result", async () => {
    domainMocks.lookupCallerAppointments.mockRejectedValue(new Error("database unavailable"));
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callerPhone: "+14165550100", snapshot: demoSnapshot });
    const execute = tools.lookupAppointmentForChange!.execute! as (input: object, options: object) => Promise<Record<string, unknown>>;
    await expect(execute({ callerName: "João", serviceName: "AC Repair" }, { toolCallId: "lookup-error", messages: [] })).resolves.toMatchObject({ ok: false, reasonCode: "system_error" });
  });

  it("offers transfer and hang-up only on calls it can control", () => {
    expect(toolNames({ channel: "web_voice" })).not.toContain("transferCall");
    expect(toolNames({ channel: "voice", callControl })).toEqual(expect.arrayContaining(["transferCall", "endCall"]));
  });

  it("limits prospect demos to answering questions and taking messages", () => {
    expect(toolNames({ channel: "web_voice", intakeOnly: true, callControl })).toEqual(["endCall", "getBusinessHours", "searchKnowledge", "takeMessage"]);
  });

  it("uses the voice snapshot rather than a repeated service-discovery delegation", () => {
    expect(toolNames({ channel: "voice" })).not.toContain("getBusinessServices");
    expect(toolNames({ channel: "web_chat" })).toContain("getBusinessServices");
  });

  it("offers hang-up but not transfer on browser calls", () => {
    const names = toolNames({ channel: "web_voice", callControl: { hangup: vi.fn() } });
    expect(names).toContain("endCall");
    expect(names).not.toContain("transferCall");
  });

  it("logs the reason and identifiers when the agent invokes endCall", async () => {
    const hangup = vi.fn(async () => undefined);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const tools = createReceptionistTools({ domain: { db: {} as never }, channel: "voice", callId: "call_1", sessionId: "live_1", callControl: { hangup }, snapshot: demoSnapshot });
    const execute = tools.endCall!.execute! as (input: object, options: object) => Promise<unknown>;

    await expect(execute({ reason: "caller_finished" }, { toolCallId: "end_1", messages: [] })).resolves.toEqual({ ok: true });

    expect(hangup).toHaveBeenCalledWith("caller_finished");
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"live.end_call_tool.invoked","operation":"end_call"'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"reason":"caller_finished","callId":"call_1","sessionId":"live_1"'));
    log.mockRestore();
  });

  it("sends urgency evidence to the worker without choosing a destination or claiming connection", async () => {
    const tools = createReceptionistTools({
      domain: { db: {} as never },
      channel: "voice",
      callControl,
      snapshot: { ...demoSnapshot, transferPolicy: { mode: "on_request", transferNumber: "+14165550199" } },
    });
    const execute = tools.transferCall!.execute! as (input: object, options: object) => Promise<unknown>;
    await expect(execute({ urgent: true }, { toolCallId: "1", messages: [] })).resolves.toMatchObject({ ok: true, status: "submitted" });
    expect(callControl.transfer).toHaveBeenCalledWith({ urgent: true });
  });
});
