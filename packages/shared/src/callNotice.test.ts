import { describe, expect, it } from "vitest";

import { detectEmergency, voiceSafetyNotice, withCallNotice } from "./assistant";
import { transferPolicyRejection } from "./transferPolicy";

describe("call notice", () => {
  it("adds the AI and recording notice before a closing question", () => {
    expect(withCallNotice("Thanks for calling Northside HVAC. How can I help?")).toBe("Thanks for calling Northside HVAC. I'm an AI assistant, and this call is recorded. How can I help?");
    expect(withCallNotice("Thanks for calling.")).toBe("Thanks for calling. I'm an AI assistant, and this call is recorded.");
  });

  it("follows the greeting's language and is never added twice", () => {
    expect(withCallNotice("Hola, gracias por llamar.")).toContain("esta llamada se graba");
    expect(withCallNotice("Olá, obrigado por ligar.")).toContain("esta ligação é gravada");
    const once = withCallNotice("Thanks for calling.");
    expect(withCallNotice(once)).toBe(once);
  });
});

describe("emergencies on calls", () => {
  it.each(["I smell gas", "I think I can smell natural gas", "There's a strong gas smell"])("recognizes %s", (text) => {
    expect(detectEmergency(text)).toBe("gas");
  });

  it("names 911 for dangers but not for sewage", () => {
    expect(voiceSafetyNotice("carbon_monoxide", "en")).toContain("911");
    expect(voiceSafetyNotice("sewage", "en")).toBeUndefined();
  });

  it("lets an urgent call through the default transfer policy but not a disabled one", () => {
    const snapshot = { transferPolicy: { mode: "on_request" as const, transferNumber: "+15550001111" }, timezone: "UTC", hours: [], closures: [] };
    expect(transferPolicyRejection(snapshot, { urgent: true })).toBeUndefined();
    expect(transferPolicyRejection(snapshot)).toBe("caller_request_required");
    expect(transferPolicyRejection({ ...snapshot, transferPolicy: { ...snapshot.transferPolicy, mode: "never" } }, { urgent: true })).toBe("policy_disabled");
  });
});
