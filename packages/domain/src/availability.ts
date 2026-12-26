import type {
  AppointmentRequest,
  AvailabilitySlot,
  ClosureWindow,
  HoursWindow,
} from "@lobbystack/shared";
import { DateTime } from "luxon";

type ExistingAppointment = {
  startsAt: string;
  endsAt: string;
  staffId: string;
};

type AvailabilityInput = {
  request: AppointmentRequest;
  serviceDurationMinutes: number;
  staffIds: Array<string>;
  hours: Array<HoursWindow>;
  closures: Array<ClosureWindow>;
  existingAppointments: Array<ExistingAppointment>;
};

function isoToDate(value: string): Date {
  return new Date(value);
}

function isoToDateTime(value: string) {
  return DateTime.fromISO(value, { setZone: true });
}

function weekdayToSnapshotDay(weekday: number): number {
  return weekday % 7;
}

function overlaps(
  candidateStart: Date,
  candidateEnd: Date,
  existingStart: Date,
  existingEnd: Date,
): boolean {
  return candidateStart < existingEnd && existingStart < candidateEnd;
}

export function computeAvailability(input: AvailabilityInput): Array<AvailabilitySlot> {
  const requestedStartUtc = isoToDateTime(input.request.startsAt);
  const requestedEndUtc = requestedStartUtc.plus({
    minutes: input.serviceDurationMinutes,
  });
  const requestedStartLocal = requestedStartUtc.setZone(input.request.timezone);
  const requestedEndLocal = requestedEndUtc.setZone(input.request.timezone);
  const weekday = weekdayToSnapshotDay(requestedStartLocal.weekday);
  const startMinutes = requestedStartLocal.hour * 60 + requestedStartLocal.minute;
  // Hours can close at 24:00, which is the first moment of the next local day.
  const endsAtMidnight = requestedEndLocal.toMillis() === requestedStartLocal.startOf("day").plus({ days: 1 }).toMillis();
  const endMinutes = endsAtMidnight ? 24 * 60 : requestedEndLocal.hour * 60 + requestedEndLocal.minute;
  const endsSameLocalDay = endsAtMidnight || requestedEndLocal.hasSame(requestedStartLocal, "day");

  const openWindow = input.hours.find(
    (window) =>
      window.dayOfWeek === weekday &&
      startMinutes >= window.openMinutes &&
      endsSameLocalDay &&
      endMinutes <= window.closeMinutes,
  );

  if (!openWindow) {
    return [];
  }

  const blockedByClosure = input.closures.some((closure) =>
    overlaps(
      requestedStartUtc.toJSDate(),
      requestedEndUtc.toJSDate(),
      isoToDate(closure.startsAt),
      isoToDate(closure.endsAt),
    ),
  );

  if (blockedByClosure) {
    return [];
  }

  const staffIds =
    input.request.preferredStaffId === undefined
      ? input.staffIds
      : input.staffIds.filter((staffId) => staffId === input.request.preferredStaffId);

  return staffIds
    .filter((staffId) => {
      return !input.existingAppointments.some((appointment) =>
        appointment.staffId === staffId &&
        overlaps(
          requestedStartUtc.toJSDate(),
          requestedEndUtc.toJSDate(),
          isoToDate(appointment.startsAt),
          isoToDate(appointment.endsAt),
        ),
      );
    })
    .map((staffId) => ({
      staffId,
      serviceId: input.request.serviceId,
      startsAt: requestedStartUtc.toUTC().toISO() ?? input.request.startsAt,
      endsAt:
        requestedEndUtc.toUTC().toISO() ??
        requestedEndUtc.toJSDate().toISOString(),
    }));
}

const OPENING_STEP_MINUTES = 30;

// Start times to try on a local date, inside business hours, nearest to the
// caller's preferred time first.
export function candidateStartTimes(input: { date: string; timezone: string; hours: HoursWindow[]; durationMinutes: number; preferredMinutes?: number; now?: Date }): string[] {
  const day = DateTime.fromISO(`${input.date}T00:00:00`, { zone: input.timezone });
  if (!day.isValid) return [];
  const weekday = day.weekday % 7;
  const now = input.now ?? new Date();
  const minutes: number[] = [];
  for (const window of input.hours.filter((item) => item.dayOfWeek === weekday)) {
    for (let start = window.openMinutes; start + input.durationMinutes <= window.closeMinutes; start += OPENING_STEP_MINUTES) minutes.push(start);
  }
  const preferred = input.preferredMinutes;
  return minutes
    .sort((left, right) => preferred === undefined ? left - right : Math.abs(left - preferred) - Math.abs(right - preferred) || left - right)
    // Set the wall-clock time; adding minutes to midnight drifts an hour on DST days.
    .map((value) => day.set({ hour: Math.floor(value / 60), minute: value % 60 }))
    .filter((start) => start.toJSDate() > now)
    .map((start) => start.toUTC().toISO()!);
}
