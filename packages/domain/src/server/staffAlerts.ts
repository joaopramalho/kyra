import { and, eq } from "drizzle-orm";
import { DateTime } from "luxon";

import { appointments, contacts, services, type DatabaseTransaction } from "@lobbystack/db";
import { formatServiceAddress, serviceAddressMapUrl, type IntakeField, type ServiceAddress } from "@lobbystack/shared";

import { dashboardLink, queueOperatorAlertInTransaction } from "./notifications";

const MAX_MESSAGE_CHARS = 500;

/** Everything the owner needs to call back without opening the dashboard. */
export function staffMessageAlert(input: { message: string; callerName?: string | undefined; callbackPhone?: string | undefined; urgency?: string | undefined; callbackWindow?: string | undefined; callId?: string | undefined }): { subject: string; body: string } {
  const caller = input.callerName?.trim() || input.callbackPhone?.trim() || "a caller";
  const link = input.callId ? dashboardLink(`/calls/${input.callId}`) : undefined;
  const message = input.message.trim();
  return {
    subject: `${input.urgency === "urgent" ? "URGENT: message" : "New message"} from ${caller}`.replace(/\s+/g, " ").slice(0, 200),
    body: [
      input.callerName?.trim() ? `Name: ${input.callerName.trim()}` : "",
      `Call back: ${input.callbackPhone?.trim() || "no number given"}`,
      input.callbackWindow?.trim() ? `Best time: ${input.callbackWindow.trim()}` : "",
      `Message: ${message.length > MAX_MESSAGE_CHARS ? `${message.slice(0, MAX_MESSAGE_CHARS)}...` : message}`,
      link ? `Call details: ${link}` : "",
    ].filter(Boolean).join("\n"),
  };
}

const APPOINTMENT_HEADLINES = { booked: "New appointment", rescheduled: "Appointment moved", canceled: "Appointment canceled" } as const;

const ANSWER_LABELS: Partial<Record<IntakeField, string>> = { issueDescription: "Problem", urgency: "Urgency", equipmentDetails: "Equipment", propertyType: "Property type", workScope: "Work needed" };

/** What the technician needs before driving over: where to go and what is wrong. */
export function visitDetailLines(input: { serviceLocation?: Partial<ServiceAddress> | null; intakeAnswers?: Record<string, unknown> | null }): string[] {
  const address = formatServiceAddress(input.serviceLocation);
  const map = serviceAddressMapUrl(input.serviceLocation);
  const instructions = input.serviceLocation?.instructions?.trim();
  return [
    address ? `Address: ${address}` : "",
    instructions ? `Access: ${instructions}` : "",
    map ? `Map: ${map}` : "",
    ...Object.entries(ANSWER_LABELS).map(([field, label]) => {
      const raw = input.intakeAnswers?.[field];
      const answer = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
      return answer ? `${label}: ${answer.length > MAX_MESSAGE_CHARS ? `${answer.slice(0, MAX_MESSAGE_CHARS)}...` : answer}` : "";
    }),
  ].filter(Boolean);
}

/** Tells the owner about a change a customer made. Skipped for the team's own changes. */
export async function queueAppointmentAlertInTransaction(tx: DatabaseTransaction, input: { businessId: string; appointmentId: string; change: keyof typeof APPOINTMENT_HEADLINES }): Promise<void> {
  const [row] = await tx.select({ startsAt: appointments.startsAt, timezone: appointments.timezone, revision: appointments.revision, serviceLocation: appointments.serviceLocation, intakeAnswers: appointments.intakeAnswers, serviceName: services.name, contactName: contacts.name, contactPhone: contacts.phone, contactEmail: contacts.email })
    .from(appointments)
    .innerJoin(services, and(eq(services.id, appointments.serviceId), eq(services.businessId, input.businessId)))
    .innerJoin(contacts, and(eq(contacts.id, appointments.contactId), eq(contacts.businessId, input.businessId)))
    .where(and(eq(appointments.id, input.appointmentId), eq(appointments.businessId, input.businessId))).limit(1);
  if (!row) return;
  const when = DateTime.fromJSDate(row.startsAt).setZone(row.timezone).toFormat("ccc, LLL d 'at' h:mm a");
  const link = dashboardLink("/appointments");
  await queueOperatorAlertInTransaction(tx, {
    businessId: input.businessId,
    eventKind: "appointment",
    eventKey: `appointment:${input.appointmentId}:${input.change}:${row.revision}`,
    subject: `${APPOINTMENT_HEADLINES[input.change]}: ${row.serviceName}, ${when}`.slice(0, 200),
    body: [
      `${APPOINTMENT_HEADLINES[input.change]}: ${row.serviceName}`,
      `When: ${when}`,
      `Customer: ${[row.contactName, row.contactPhone ?? row.contactEmail].filter(Boolean).join(", ") || "unknown"}`,
      // A canceled visit needs no directions.
      ...(input.change === "canceled" ? [] : visitDetailLines(row)),
      link ? `Appointments: ${link}` : "",
    ].filter(Boolean).join("\n"),
  });
}
