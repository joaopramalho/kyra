import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const numberResource = { remove: vi.fn(), update: vi.fn(), fetch: vi.fn() };
  const incomingPhoneNumbers = Object.assign(vi.fn(() => numberResource), { create: vi.fn(), list: vi.fn() });
  const localList = vi.fn();
  const tollFreeList = vi.fn();
  const verificationCreate = vi.fn();
  const verificationCheckCreate = vi.fn();
  const lookupFetch = vi.fn();
  const callFetch = vi.fn();
  const callList = vi.fn();
  const client = {
    incomingPhoneNumbers,
    availablePhoneNumbers: vi.fn(() => ({ local: { list: localList }, tollFree: { list: tollFreeList } })),
    verify: { v2: { services: vi.fn(() => ({ verifications: { create: verificationCreate }, verificationChecks: { create: verificationCheckCreate } })) } },
    lookups: { v2: { phoneNumbers: vi.fn(() => ({ fetch: lookupFetch })) } },
    messages: Object.assign(vi.fn(), { create: vi.fn() }),
    calls: Object.assign(vi.fn(() => ({ fetch: callFetch })), { list: callList }),
  };
  return { client, incomingPhoneNumbers, numberResource, localList, tollFreeList, verificationCreate, verificationCheckCreate, lookupFetch, callFetch, callList };
});

vi.mock("twilio", () => ({ default: vi.fn(() => mocks.client) }));

import { getTwilioProviderErrorCode, TwilioProvider } from "./twilioProvider";
import twilio from "twilio";

describe("TwilioProvider phone provisioning", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it("blocks unapproved sends and inventory mutations during certification", async () => {
    vi.stubEnv("LOBBYSTACK_CERTIFICATION_MODE", "true");
    vi.stubEnv("LOBBYSTACK_CERTIFICATION_PHONES", "+14165550123");
    const client = provider();
    await expect(client.sendSms({ to: "+14165550999", from: "+14165550100", body: "fixture" })).rejects.toThrow("CERTIFICATION_RECIPIENT_BLOCKED");
    await expect(client.verifyPhone({ to: "+14165550999", serviceSid: "fixture" })).rejects.toThrow("CERTIFICATION_RECIPIENT_BLOCKED");
    await expect(client.releasePhoneNumber({ providerPhoneId: "fixture" })).rejects.toThrow("CERTIFICATION_OPERATION_BLOCKED");
    await expect(client.configureIncomingPhoneNumber({ providerPhoneId: "fixture", voiceUrl: "https://example.invalid" })).rejects.toThrow("CERTIFICATION_OPERATION_BLOCKED");
    expect(mocks.client.messages.create).not.toHaveBeenCalled();
    expect(mocks.verificationCreate).not.toHaveBeenCalled();
    expect(mocks.incomingPhoneNumbers).not.toHaveBeenCalled();
  });

  it("authenticates a restricted REST key with the owning account and never uses it for webhook validation", async () => {
    const restricted = new TwilioProvider({ accountSid: "ACowner", apiKeySid: "SKrestricted", apiKeySecret: "restricted-secret" });
    expect(twilio).toHaveBeenCalledWith("SKrestricted", "restricted-secret", { accountSid: "ACowner" });
    expect(await restricted.validateWebhook({ signature: "anything", url: "https://app.test/status", params: {} })).toBe(false);
  });

  it("finds a transfer only among the children of the caller's own trunk call", async () => {
    const near = new Date("2026-12-24T10:00:00Z");
    const parent = { sid: "CAparent", direction: "trunking-originating", trunkSid: "TK1", startTime: near };
    const child = { sid: "CAchild", parentCallSid: "CAparent", direction: "trunking-originating", trunkSid: "TK1", startTime: near, dateCreated: near, to: "+14155550123", status: "no-answer", duration: "0" };
    mocks.callList.mockImplementation(async (filter: { parentCallSid?: string }) => filter.parentCallSid === "CAparent" ? [{ ...child, to: "+19995550000", status: "completed", duration: "60" }, child] : [child, parent]);
    const find = (destination: string) => provider().findTransferLeg({ trunkSid: "TK1", from: "+13055550117", near, destination });
    await expect(find("+14155550123")).resolves.toEqual({ status: "no-answer", durationSeconds: 0 });
    await expect(find("+14155550199")).resolves.toBeUndefined();
    mocks.callList.mockResolvedValue([]);
    await expect(find("+14155550123")).resolves.toBeUndefined();
  });

  it("normalizes Lookup line type results", async () => {
    mocks.lookupFetch.mockResolvedValue({ phoneNumber: "+14165550100", countryCode: "CA", valid: true, validationErrors: [], lineTypeIntelligence: { type: "mobile", errorCode: null } });
    const result = await provider().lookupPhoneNumber({ phoneNumber: "4165550100" });
    expect(result).toEqual({ phoneE164: "+14165550100", countryCode: "CA", valid: true, lineType: "mobile" });
    expect(mocks.lookupFetch).toHaveBeenCalledWith({ fields: "line_type_intelligence" });
  });

  it("requests voice-and-SMS inventory and normalizes Twilio's uppercase capability keys", async () => {
    mocks.localList.mockResolvedValue([{ phoneNumber: "+14165550100", locality: "Toronto", region: "ON", capabilities: { SMS: true, voice: true } }, { phoneNumber: "+14165550101", capabilities: { SMS: false, voice: true } }]);
    const result = await provider().listAvailablePhoneNumbers({ countryCode: "ca", kind: "local", areaCode: "416", limit: 50 });
    expect(mocks.localList).toHaveBeenCalledWith(expect.objectContaining({ areaCode: 416, smsEnabled: true, voiceEnabled: true, limit: 20 }));
    expect(result).toEqual([{ phoneE164: "+14165550100", locality: "Toronto", region: "ON", countryCode: "CA", capabilities: { sms: true, voice: true } }]);
  });

  it("purchases and can reconcile an already-owned number", async () => {
    mocks.incomingPhoneNumbers.create.mockResolvedValue({ sid: "PN123", phoneNumber: "+14165550100", smsUrl: "https://app.test/sms", voiceUrl: "https://app.test/voice" });
    mocks.incomingPhoneNumbers.list.mockResolvedValue([{ sid: "PN123", phoneNumber: "+14165550100", friendlyName: "Test number" }]);
    const twilio = provider();
    expect(await twilio.purchasePhoneNumber({ e164: "+14165550100", friendlyName: "Test number", smsUrl: "https://app.test/sms", statusCallbackUrl: "https://app.test/status" })).toEqual({ providerPhoneId: "PN123", e164: "+14165550100", smsUrl: "https://app.test/sms" });
    expect(await twilio.findOwnedPhoneNumber({ e164: "+14165550100" })).toEqual({ providerPhoneId: "PN123", e164: "+14165550100", friendlyName: "Test number" });
  });

  it("checks Verify using the durable verification SID", async () => {
    mocks.verificationCreate.mockResolvedValue({ sid: "VE123", status: "pending" });
    mocks.verificationCheckCreate.mockResolvedValue({ status: "approved" });
    const twilio = provider();
    expect(await twilio.verifyPhone({ to: "+14165550100", serviceSid: "VA123" })).toEqual({ verificationSid: "VE123", status: "pending" });
    expect(await twilio.checkPhone({ serviceSid: "VA123", verificationSid: "VE123", code: "123456" })).toEqual({ status: "approved", approved: true });
    expect(mocks.verificationCheckCreate).toHaveBeenCalledWith({ verificationSid: "VE123", code: "123456" });
  });

  it("reads call state without changing provider state", async () => {
    mocks.callFetch.mockResolvedValue({ status: "completed", duration: "37", dateUpdated: new Date("2026-11-01T00:00:00Z") });
    await expect(provider().getCallState({ providerCallId: "CA123" })).resolves.toMatchObject({ status: "completed", durationSeconds: 37 });
    expect(mocks.client.calls).toHaveBeenCalledWith("CA123");
    expect(mocks.callFetch).toHaveBeenCalledTimes(1);
  });

  it("removes emergency configuration before retrying release", async () => {
    mocks.numberResource.remove.mockRejectedValueOnce(new Error("Remove the emergency address before release.")).mockResolvedValueOnce(undefined);
    mocks.numberResource.fetch.mockResolvedValue({ emergencyStatus: "Inactive", emergencyAddressSid: null, emergencyAddressStatus: "unregistered" });
    await provider().releasePhoneNumber({ providerPhoneId: "PN123" });
    expect(mocks.numberResource.update).toHaveBeenNthCalledWith(1, { emergencyStatus: "Inactive" });
    expect(mocks.numberResource.update).toHaveBeenNthCalledWith(2, { emergencyAddressSid: "" });
    expect(mocks.numberResource.remove).toHaveBeenCalledTimes(2);
  });

  it("preserves actionable purchase error codes", () => {
    expect(getTwilioProviderErrorCode({ code: 21422 })).toBe(21422);
    expect(getTwilioProviderErrorCode({ code: 21404 })).toBe(21404);
    expect(getTwilioProviderErrorCode({ code: 500 })).toBeUndefined();
  });
});

function provider(): TwilioProvider {
  return new TwilioProvider({ accountSid: "AC_test", authToken: "secret" });
}
