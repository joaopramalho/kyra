import { sql } from "drizzle-orm";

export type DashboardAggregates = {
  callsCurrent: number;
  callsPrevious: number;
  appointmentsCurrent: number;
  appointmentsPrevious: number;
  messagesCurrent: number;
  messagesPrevious: number;
  averageDurationCurrent: number;
  averageDurationPrevious: number;
  voiceDays: Array<{ day: number; calls: number; booked: number; seconds: number; failed: number }>;
  failures: Array<{ id: string; startedAt: string; transfer: boolean }>;
  monthlyCalls: Array<{ month: string; total: number }>;
};

/**
 * Period counts, duration averages and monthly buckets are computed by
 * PostgreSQL in a single statement so the dashboard never transfers raw call
 * history. The transaction keeps the operator RLS context.
 */
export function dashboardAggregatesQuery(input: { businessId: string; currentStart: Date; previousStart: Date; chartStart: Date; includeMessages?: boolean; includeCalls?: boolean }) {
  const durationExpression = sql`COALESCE(provider_duration_seconds, CASE WHEN ended_at IS NULL THEN 0 ELSE GREATEST(0, ROUND(EXTRACT(EPOCH FROM (ended_at - started_at))))::int END)`;
  const messagesCurrent = input.includeMessages === false
    ? sql`0::int AS "messagesCurrent"`
    : sql`(SELECT count(*)::int FROM messages WHERE business_id = ${input.businessId}::uuid AND created_at >= ${input.currentStart}) AS "messagesCurrent"`;
  const messagesPrevious = input.includeMessages === false
    ? sql`0::int AS "messagesPrevious"`
    : sql`(SELECT count(*)::int FROM messages WHERE business_id = ${input.businessId}::uuid AND created_at >= ${input.previousStart} AND created_at < ${input.currentStart}) AS "messagesPrevious"`;
  const callMetrics = input.includeCalls === false ? sql`
    '[]'::json AS "voiceDays", '[]'::json AS failures,
    0::int AS "callsCurrent", 0::int AS "callsPrevious",
    0::int AS "averageDurationCurrent", 0::int AS "averageDurationPrevious", '[]'::json AS "monthlyCalls"
  ` : sql`
      (SELECT COALESCE(json_agg(d ORDER BY day), '[]'::json) FROM (
        SELECT floor(extract(epoch FROM (c.started_at - ${input.previousStart}::timestamptz)) / 86400)::int AS day,
          count(*)::int AS calls,
          count(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM appointments a WHERE a.business_id = c.business_id
              AND a.origin_call_id = c.id AND a.status <> 'canceled'
          ))::int AS booked,
          sum(${durationExpression}) AS seconds,
          count(*) FILTER (WHERE c.status = 'failed' OR c.transfer_state IN ('failed', 'unanswered'))::int AS failed
        FROM calls c
        WHERE c.business_id = ${input.businessId}::uuid AND c.started_at >= ${input.previousStart}
        GROUP BY 1
      ) d) AS "voiceDays",
      (SELECT COALESCE(json_agg(f ORDER BY f."startedAt" DESC), '[]'::json) FROM (
        SELECT id, started_at AS "startedAt", coalesce(transfer_state IN ('failed', 'unanswered'), false) AS transfer
        FROM calls WHERE business_id = ${input.businessId}::uuid AND started_at >= ${input.currentStart}
          AND (status = 'failed' OR transfer_state IN ('failed', 'unanswered'))
        ORDER BY started_at DESC, id DESC LIMIT 20
      ) f) AS failures,
      (SELECT count(*)::int FROM calls WHERE business_id = ${input.businessId}::uuid AND started_at >= ${input.currentStart}) AS "callsCurrent",
      (SELECT count(*)::int FROM calls WHERE business_id = ${input.businessId}::uuid AND started_at >= ${input.previousStart} AND started_at < ${input.currentStart}) AS "callsPrevious",
      (SELECT COALESCE(ROUND(AVG(duration)::numeric), 0)::int FROM (
        SELECT ${durationExpression} AS duration FROM calls
        WHERE business_id = ${input.businessId}::uuid AND started_at >= ${input.currentStart}
      ) current_durations) AS "averageDurationCurrent",
      (SELECT COALESCE(ROUND(AVG(duration)::numeric), 0)::int FROM (
        SELECT ${durationExpression} AS duration FROM calls
        WHERE business_id = ${input.businessId}::uuid AND started_at >= ${input.previousStart} AND started_at < ${input.currentStart}
      ) previous_durations) AS "averageDurationPrevious",
      (SELECT COALESCE(json_agg(json_build_object('month', month, 'total', total) ORDER BY month), '[]'::json) FROM (
        SELECT to_char(date_trunc('month', started_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS month, count(*)::int AS total
        FROM calls
        WHERE business_id = ${input.businessId}::uuid AND started_at >= ${input.chartStart}
        GROUP BY 1
      ) monthly_call_totals) AS "monthlyCalls"
  `;
  return sql`
    SELECT ${callMetrics},
      (SELECT count(*)::int FROM appointments WHERE business_id = ${input.businessId}::uuid AND created_at >= ${input.currentStart}) AS "appointmentsCurrent",
      (SELECT count(*)::int FROM appointments WHERE business_id = ${input.businessId}::uuid AND created_at >= ${input.previousStart} AND created_at < ${input.currentStart}) AS "appointmentsPrevious",
      ${messagesCurrent},
      ${messagesPrevious}
  `;
}

