import { DateTime } from "luxon";

export type CommittedActionKind = "booked" | "requested" | "message" | "rescheduled" | "canceled";
export type CommittedAction = { kind: CommittedActionKind; startsAt?: string; serviceName?: string };

/**
 * What the tools actually saved during a conversation. It's recorded by the tool
 * itself, so it survives a reply that was interrupted, timed out or came back empty.
 */
export class ActionLedger {
  private readonly committed: CommittedAction[] = [];
  private readonly inFlight = new Set<Promise<unknown>>();
  private announced = 0;

  constructor(readonly timezone: string) {}

  async run<T>(work: Promise<T>, describe: (result: T) => CommittedAction | undefined): Promise<T> {
    const recorded = work.then((result) => {
      const action = describe(result);
      if (action) this.committed.push(action);
      return result;
    });
    this.inFlight.add(recorded);
    try { return await recorded; } finally { this.inFlight.delete(recorded); }
  }

  /** Resolves once no write is still running. */
  async idle(): Promise<void> {
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight]);
  }

  all(): readonly CommittedAction[] { return this.committed; }
  unannounced(): readonly CommittedAction[] { return this.committed.slice(this.announced); }
  markAnnounced(): void { this.announced = this.committed.length; }
}

function when(startsAt: string | undefined, timezone: string, language: "en" | "es"): string {
  if (!startsAt) return "";
  const time = DateTime.fromISO(startsAt).setZone(timezone).setLocale(language === "es" ? "es" : "en-US");
  if (!time.isValid) return "";
  return language === "es" ? ` para el ${time.toFormat("cccc d 'de' LLLL 'a las' h:mm a")}` : ` for ${time.toFormat("cccc, LLLL d 'at' h:mm a")}`;
}

const WORDING: Record<"en" | "es", Record<CommittedActionKind, (time: string) => string>> = {
  en: {
    booked: (time) => `Your appointment is booked${time}.`,
    requested: () => "I've sent your request to the team. They'll confirm the time with you.",
    message: () => "I've saved your message for the team.",
    rescheduled: (time) => `Your appointment has been rescheduled${time}.`,
    canceled: () => "Your appointment has been canceled.",
  },
  es: {
    booked: (time) => `Su cita quedó reservada${time}.`,
    requested: () => "Envié su solicitud al equipo. Ellos le confirmarán el horario.",
    message: () => "Guardé su mensaje para el equipo.",
    rescheduled: (time) => `Su cita quedó reprogramada${time}.`,
    canceled: () => "Su cita quedó cancelada.",
  },
};

/** Fixed wording for what was saved, for when the model has nothing to say about it. */
export function describeActions(actions: readonly CommittedAction[], timezone: string, language: "en" | "es" = "en"): string {
  return actions.map((action) => WORDING[language][action.kind](when(action.startsAt, timezone, language))).join(" ");
}
