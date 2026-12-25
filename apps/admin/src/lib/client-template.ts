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

const weekdays = [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, openMinutes: 8 * 60, closeMinutes: 17 * 60 }));
type Trade = { businessType: string; services: Array<[slug: string, name: string, minutes: number, aliases: string[]]>; emergencyKeywords: string[]; emergencyText: string };

/** A typical shop of each trade, in the words the receptionist uses with callers. Prices and promises are left for the business. */
const trades = {
  hvac: {
    businessType: "HVAC",
    services: [
      ["ac-repair", "AC repair", 90, ["air conditioner repair", "AC not cooling"]],
      ["heating-repair", "Heating repair", 90, ["furnace repair", "heat pump repair", "no heat"]],
      ["maintenance-visit", "Maintenance visit", 60, ["tune-up", "seasonal checkup"]],
      ["thermostat-installation", "Thermostat installation", 60, ["new thermostat"]],
      ["replacement-estimate", "New system estimate", 60, ["AC replacement", "furnace replacement"]],
    ],
    emergencyKeywords: ["gas leak", "smell gas", "gas smell", "carbon monoxide", "burning smell", "caught fire"],
    emergencyText: "If you smell gas, see smoke or flames, or your carbon monoxide alarm is going off, leave the building now and call 911 from outside. We've flagged your message for our team.",
  },
  plumbing: {
    businessType: "Plumbing",
    services: [
      ["drain-cleaning", "Drain cleaning", 60, ["clogged drain", "blocked drain"]],
      ["leak-repair", "Leak repair", 90, ["leaking pipe", "pipe repair"]],
      ["toilet-repair", "Toilet repair", 60, ["clogged toilet", "running toilet"]],
      ["water-heater-service", "Water heater service", 90, ["no hot water", "water heater repair"]],
      ["fixture-installation", "Fixture installation", 90, ["faucet installation", "new faucet"]],
    ],
    emergencyKeywords: ["gas leak", "smell gas", "gas smell", "burst pipe", "flooding", "sewage"],
    emergencyText: "If water is coming in, turn off the main water valve if you can reach it safely. If you smell gas, or water is close to outlets or the electrical panel, leave the building and call 911 from outside. We've flagged your message for our team.",
  },
  electrical: {
    businessType: "Electrical",
    services: [
      ["electrical-troubleshooting", "Electrical troubleshooting", 90, ["breaker keeps tripping", "partial power outage"]],
      ["outlet-switch-repair", "Outlet or switch repair", 60, ["outlet not working", "light switch repair"]],
      ["light-fixture-installation", "Light fixture installation", 60, ["ceiling fan installation"]],
      ["panel-upgrade-estimate", "Panel upgrade estimate", 60, ["breaker panel", "electrical panel"]],
      ["ev-charger-estimate", "EV charger estimate", 60, ["EV charger installation", "car charger"]],
    ],
    emergencyKeywords: ["sparks", "sparking", "burning smell", "caught fire", "got shocked", "downed power line"],
    emergencyText: "If you see sparks, smoke or flames, or someone has been shocked, stay clear of it and call 911 now. If there's a fire, leave the building first. We've flagged your message for our team.",
  },
} satisfies Record<string, Trade>;

export const TRADES = Object.keys(trades) as Array<keyof typeof trades>;
export const isTrade = (value: unknown): value is keyof typeof trades => TRADES.some((trade) => trade === value);

export function tradeTemplate(trade: keyof typeof trades): SuperAdminClientDraft {
  const { businessType, services, emergencyKeywords, emergencyText }: Trade = trades[trade];
  return {
    ...emptyDraft, businessType, hours: weekdays,
    settings: { ...emptyDraft.settings, services: services.map(([slug, name, durationMinutes, aliases]) => ({ slug, name, durationMinutes, aliases })), emergencyKeywords, emergencyText },
  };
}
