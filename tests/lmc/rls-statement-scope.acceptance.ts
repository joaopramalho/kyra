import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { openLmcTestDatabase } from "./support/database";
import { seedIsolationFixtures } from "./support/isolation-fixtures";
import { readIsolationCatalog } from "./support/isolation-inventory";
import { applyPolicies, buildProbes, perRowExpression, readPolicies, runMatrix, type RlsActor } from "./support/rls-matrix";

const LOOKUP = /app\.(current_\w+|has_business_membership|can_access_business)\(/;

it("looks up tenant, actor and membership once per statement in every policy", async () => {
  const db = openLmcTestDatabase();
  const client = await db.admin.pool.connect();
  try {
    const perRow = (await readPolicies(client)).filter((policy) => [policy.using, policy.check].some((expression) =>
      expression && LOOKUP.test(expression.replace(/\(\s*SELECT app\.\w+\((app\.current_business_id\(\))?\)( AS \w+)?\)/g, ""))));
    expect(perRow.map((policy) => `${policy.table}.${policy.name}`)).toEqual([]);
  } finally {
    client.release();
    await db.close();
  }
});

it("allows exactly the rows a per-row check allows, for every table, command, role and actor", async () => {
  const db = openLmcTestDatabase();
  let fixtures: Awaited<ReturnType<typeof seedIsolationFixtures>> | undefined;
  const client = await db.admin.pool.connect();
  try {
    const catalog = await readIsolationCatalog(db);
    fixtures = await seedIsolationFixtures(db, catalog.tables);
    expect(fixtures.failures).toEqual([]);
    const { a, b } = fixtures;
    const probes = await buildProbes(client, catalog.tables, [a, b]);
    await client.query("begin");
    const [viewer, suspended, both] = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of [viewer, suspended, both]) {
      await client.query("insert into users (id, email, normalized_email) values ($1, $2, $2)", [id, `${id}@example.invalid`]);
    }
    await client.query(`insert into business_memberships (business_id, user_id, role, status) values
      ($1, $3, 'viewer', 'active'), ($1, $4, 'business_owner', 'suspended'), ($1, $5, 'business_owner', 'active'), ($2, $5, 'business_owner', 'active')`,
    [a.tenantId, b.tenantId, viewer, suspended, both]);

    const people = { ownerA: a.userId, viewerA: viewer, suspendedA: suspended, memberOfBoth: both, nobody: "" };
    const tenants = { A: a.tenantId, B: b.tenantId, none: "" };
    const actors: RlsActor[] = [];
    const add = (role: string, actorType: string, tenant: keyof typeof tenants, person: keyof typeof people) =>
      actors.push({ role, actorType, businessId: tenants[tenant], userId: people[person], label: `${role}/${actorType || "unset"}/tenant ${tenant}/${person}` });
    const roles = { lobbystack_app: "operator", lobbystack_worker: "worker", lobbystack_dispatcher: "dispatcher", lobbystack_system: "system", lobbystack_readonly: "operator" };
    for (const [role, own] of Object.entries(roles)) {
      for (const tenant of ["A", "B", "none"] as const) {
        for (const person of Object.keys(people) as (keyof typeof people)[]) add(role, own, tenant, person);
        // Claiming another runtime's actor type must not change the answer either.
        for (const actorType of ["operator", "worker", "dispatcher", "system", ""]) if (actorType !== own) add(role, actorType, tenant, "ownerA");
      }
    }
    const current = await runMatrix(client, probes, actors, b.tenantId);
    // Controls: the matrix reaches real rows and real denials.
    const visible = (label: string) => current.get(`${label} contacts.select`);
    expect(visible("lobbystack_app/operator/tenant A/ownerA")).toMatch(/^rows:\(/);
    expect(visible("lobbystack_app/operator/tenant B/ownerA")).toBe("rows:");
    expect(visible("lobbystack_app/operator/tenant A/suspendedA")).toBe("rows:");
    expect(visible("lobbystack_app/worker/tenant B/ownerA")).toBe("rows:");
    expect(visible("lobbystack_app/operator/tenant A/memberOfBoth")).toMatch(/^rows:\([^,]*,[^,]*\)$/);
    expect(current.get("lobbystack_app/operator/tenant A/ownerA contacts.insert2")).toBe("42501:policy");
    expect(current.get("lobbystack_app/operator/tenant A/ownerA contacts.move")).toBe("42501:policy");

    const policies = await readPolicies(client);
    await applyPolicies(client, policies.map((policy) => ({ ...policy, using: policy.using && perRowExpression(policy.using), check: policy.check && perRowExpression(policy.check) })));
    expect((await readPolicies(client)).some((policy) => /SELECT app\./.test(`${policy.using}${policy.check}`))).toBe(false);
    const perRow = await runMatrix(client, probes, actors, b.tenantId);
    expect([...current].filter(([probe, outcome]) => perRow.get(probe) !== outcome)).toEqual([]);
    expect(perRow.size).toBe(current.size);
  } finally {
    await client.query("rollback");
    client.release();
    await fixtures?.cleanup();
    await db.close();
  }
}, 300_000);
