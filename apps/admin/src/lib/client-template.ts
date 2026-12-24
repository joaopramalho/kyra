import type { SuperAdminClientDraft } from "@lobbystack/contracts";

export const emptyDraft: SuperAdminClientDraft = {
  name: "", slug: "", timezone: "America/New_York", businessType: "HVAC", ownerEmail: "", hours: [],
  settings: { ownerEmail: "", fromEmail: "", physicalAddress: "", serviceAreaZips: [], serviceAreaCities: [], services: [], emergencyKeywords: [], emergencyText: "", priceInformation: "", tone: "professional", confidenceThreshold: 0.8, tools: ["availability", "book", "handoff"], followups: { enabled: false, maxTouches: 0, delaysHours: [], dailyCap: 0 } },
};

/** What a new client can borrow from another one of the same trade. Nothing that identifies the other business. */
export function clientTemplate(source: SuperAdminClientDraft): SuperAdminClientDraft {
  const { services, emergencyKeywords, emergencyText, escalation } = source.settings;
  return {
    ...emptyDraft, timezone: source.timezone, businessType: source.businessType, hours: source.hours,
    settings: { ...emptyDraft.settings, services, emergencyKeywords, emergencyText, ...(escalation ? { escalation } : {}) },
  };
}
