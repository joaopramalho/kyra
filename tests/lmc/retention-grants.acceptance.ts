import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { openLmcTestDatabase } from "./support/database";

const OLD = "now() - interval '31 days'";

it("lets only the dispatcher clear finished operational history older than 30 days", async () => {
  const db = openLmcTestDatabase();
  const client = await db.admin.pool.connect();
  const context = async (role: string, actor: string) => {
    await client.query(`set local role ${role}`);
    await client.query("select set_config('app.actor_type', $1, true)", [actor]);
  };
  try {
    await client.query("begin");
    const incident = async (status: string, resolvedAt: string) => {
      const id = randomUUID();
      await client.query(`insert into operational_incidents (id, service, severity, category, description, fingerprint, first_seen_at, last_seen_at, status, resolved_at)
        values ($1, 'retention-test', 'warning', 'test', 'test', $2, ${OLD}, ${OLD}, $3, ${resolvedAt})`, [id, id.replaceAll("-", ""), status]);
      return id;
    };
    const delivery = async (incidentId: string, status: string, attempts: number, createdAt: string) => {
      const id = randomUUID();
      await client.query(`insert into operational_alert_deliveries (id, incident_id, event_type, dedupe_key, recipient, subject, body, status, attempt_count, created_at)
        values ($1, $2, 'opened', 'retention-test-' || gen_random_uuid(), 'ops@example.invalid', 's', 'b', $3, $4, ${createdAt})`, [id, incidentId, status, attempts]);
      return id;
    };
    const open = await incident("open", "null");
    const recent = await incident("resolved", "now() - interval '29 days'");
    const finished = await incident("resolved", OLD);
    const sent = await delivery(open, "sent", 1, OLD);
    const gaveUp = await delivery(open, "failed", 8, OLD);
    const retrying = await delivery(open, "failed", 2, OLD);
    const pending = await delivery(open, "pending", 0, OLD);
    const recentlySent = await delivery(open, "sent", 1, "now()");
    const remove = async (table: string, ids: string[]) =>
      (await client.query<{ id: string }>(`delete from ${table} where id = any($1) returning id`, [ids])).rows.map((row) => row.id).sort();

    for (const [role, actor] of [["lobbystack_app", "operator"], ["lobbystack_worker", "worker"], ["lobbystack_system", "system"]] as const) {
      for (const table of ["operational_incidents", "operational_alert_deliveries"]) {
        await client.query("savepoint denied");
        await context(role, actor);
        await expect(client.query(`delete from ${table}`)).rejects.toMatchObject({ code: "42501" });
        await client.query("rollback to savepoint denied");
      }
    }
    await context("lobbystack_dispatcher", "dispatcher");
    expect(await remove("operational_alert_deliveries", [sent, gaveUp, retrying, pending, recentlySent])).toEqual([sent, gaveUp].sort());
    expect(await remove("operational_incidents", [open, recent, finished])).toEqual([finished]);
    // The two queues whose cleanup needs no new grant.
    const grants = await client.query("select has_table_privilege('lobbystack_dispatcher', 'outbox_messages', 'DELETE') as outbox, has_table_privilege('lobbystack_worker', 'product_events', 'DELETE') as events");
    expect(grants.rows).toEqual([{ outbox: true, events: true }]);
  } finally {
    await client.query("rollback");
    client.release();
    await db.close();
  }
});
