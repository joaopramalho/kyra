import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseClient, withBusinessTransaction, type DatabaseClient } from "./client";

const testUrl = process.env.LMC_TEST_DATABASE_URL ?? process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
const configured = Boolean(testUrl && process.env.LOBBYSTACK_APP_DATABASE_URL && process.env.LOBBYSTACK_SYSTEM_DATABASE_URL);

describe.skipIf(!configured)("database client connections", () => {
  const open: DatabaseClient[] = [];
  const client = (...args: Parameters<typeof createDatabaseClient>) => {
    const created = createDatabaseClient(...args);
    open.push(created);
    return created;
  };
  const settings = async (database: DatabaseClient) => (await database.pool.query<Record<string, string>>(
    "select current_setting('jit') as jit, current_setting('statement_timeout') as statement, current_setting('idle_in_transaction_session_timeout') as idle, current_setting('work_mem') as work_mem",
  )).rows[0];
  afterEach(async () => { await Promise.all(open.splice(0).map((database) => database.pool.end())); });

  it("limits requests and jobs but not migrations, and never compiles queries", async () => {
    expect(await settings(client("lobbystack_app"))).toMatchObject({ jit: "off", statement: "30s", idle: "1min" });
    expect(await settings(client("lobbystack_worker"))).toMatchObject({ jit: "off", statement: "2min", idle: "1min" });
    expect(await settings(client("lobbystack_migrator", { DATABASE_URL: testUrl }))).toMatchObject({ jit: "off", statement: "0", idle: "0" });
  });

  it("takes limits from the environment and keeps the options already in the URL", async () => {
    const url = new URL(process.env.LOBBYSTACK_APP_DATABASE_URL!);
    url.searchParams.set("options", "-c work_mem=5MB -c idle_in_transaction_session_timeout=7000");
    expect(await settings(client("lobbystack_app", {
      LOBBYSTACK_APP_DATABASE_URL: url.toString(),
      LOBBYSTACK_APP_STATEMENT_TIMEOUT_MS: "9000",
      LOBBYSTACK_APP_IDLE_IN_TRANSACTION_TIMEOUT_MS: "8000",
    }))).toEqual({ jit: "off", statement: "9s", idle: "7s", work_mem: "5MB" });
    expect(await settings(client("lobbystack_app", { ...process.env, LOBBYSTACK_APP_STATEMENT_TIMEOUT_MS: "soon" }))).toMatchObject({ statement: "30s" });
  });

  it("reports a transaction the server ended for being idle, and the next one works", async () => {
    const app = client("lobbystack_app", { ...process.env, LOBBYSTACK_APP_IDLE_IN_TRANSACTION_TIMEOUT_MS: "100" });
    await expect(withBusinessTransaction(app.db, { actorType: "operator" }, async (tx) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await tx.execute(sql`select 1`);
    })).rejects.toThrow();
    await expect(withBusinessTransaction(app.db, { actorType: "operator" }, async (tx) => (await tx.execute(sql`select 1 as one`)).rows)).resolves.toEqual([{ one: 1 }]);
  });

  it("shares a few system connections between internal transactions and closes them with the app", async () => {
    const name = `shared-system-${process.pid}`;
    const url = new URL(process.env.LOBBYSTACK_SYSTEM_DATABASE_URL!);
    url.searchParams.set("application_name", name);
    const app = createDatabaseClient("lobbystack_app", { ...process.env, LOBBYSTACK_SYSTEM_DATABASE_URL: url.toString() });
    const connections = async () => (await client("lobbystack_migrator", { DATABASE_URL: testUrl }).pool.query("select 1 from pg_stat_activity where application_name = $1", [name])).rowCount;
    const pids = await Promise.all(Array.from({ length: 20 }, () => withBusinessTransaction(app.db, { actorType: "system" }, async (tx) => {
      const { rows } = await tx.execute<{ pid: number; role: string }>(sql`select pg_backend_pid() as pid, current_user as role from pg_sleep(0.02)`);
      expect(rows[0]!.role).toBe("lobbystack_system");
      return rows[0]!.pid;
    })));
    expect(new Set(pids).size).toBeLessThanOrEqual(4);
    expect(await connections()).toBeGreaterThan(0);
    await app.pool.end();
    await expect.poll(connections).toBe(0);
  });

  it("refuses internal system work on a login that is not the system role, every time", async () => {
    const app = client("lobbystack_app", { ...process.env, LOBBYSTACK_SYSTEM_DATABASE_URL: testUrl });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(withBusinessTransaction(app.db, { actorType: "system" }, async () => "ran")).rejects.toThrow("Database role assertion failed");
    }
  });
});
