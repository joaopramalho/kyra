import type { openLmcTestDatabase } from "./database";
import type { AuditTable } from "./isolation-inventory";
import { quote, type FixtureTenant } from "./isolation-fixtures";

type Client = Awaited<ReturnType<ReturnType<typeof openLmcTestDatabase>["admin"]["pool"]["connect"]>>;
export type PolicyDefinition = { name: string; table: string; using: string | null; check: string | null };
export type RlsActor = { role: string; actorType: string; businessId: string; userId: string; label: string };

export async function readPolicies(client: Client): Promise<PolicyDefinition[]> {
  return (await client.query<PolicyDefinition>(`
    select polname as name, c.relname as table, pg_get_expr(polqual, polrelid) as using, pg_get_expr(polwithcheck, polrelid) as check
    from pg_policy p join pg_class c on c.oid = p.polrelid
    where c.relnamespace = 'public'::regnamespace order by 2, 1`)).rows;
}

/** Turns the once-per-statement lookups back into calls that run for every row, on the row's own tenant column. */
export function perRowExpression(expression: string): string {
  let result = expression;
  const membership = /\(\s*SELECT app\.has_business_membership\(app\.current_business_id\(\)\)( AS \w+)?\)/;
  for (let match = membership.exec(result); match; match = membership.exec(result)) {
    // The membership test always follows the tenant column it is about.
    const column = [...result.slice(0, match.index).matchAll(/(\w+) = \(\s*SELECT app\.current_business_id\(\)/g)].at(-1)?.[1];
    if (!column) throw new Error(`MEMBERSHIP_WITHOUT_TENANT_CHECK:${expression}`);
    result = `${result.slice(0, match.index)}app.has_business_membership(${column})${result.slice(match.index + match[0].length)}`;
  }
  return result.replace(/\(\s*SELECT (app\.current_\w+\(\))( AS \w+)?\)/g, "$1");
}

export async function applyPolicies(client: Client, policies: PolicyDefinition[]): Promise<void> {
  for (const policy of policies) {
    await client.query(`alter policy ${quote(policy.name)} on public.${quote(policy.table)}`
      + (policy.using ? ` using (${policy.using})` : "") + (policy.check ? ` with check (${policy.check})` : ""));
  }
}

type Probe = { table: string; column: string | null; tenantColumn: string | null; inserts: string[] };

export async function buildProbes(client: Client, tables: AuditTable[], tenants: FixtureTenant[]): Promise<Probe[]> {
  const probes: Probe[] = [];
  for (const table of tables) {
    const columns = table.columns.filter((column) => !column.generated && !column.identity).map((column) => column.name);
    const list = columns.map(quote).join(",");
    const inserts: string[] = [];
    for (const tenant of tenants) {
      const row = tenant.rows.get(table.name);
      if (!row) throw new Error(`UNSEEDED_PROBE:${table.name}`);
      const { rows } = await client.query<{ statement: string }>(
        `select format('insert into public.${quote(table.name)} (${list}) select ${list} from jsonb_populate_record(null::public.${quote(table.name)}, %L)', to_jsonb(t)) as statement
         from public.${quote(table.name)} t where ${table.primaryKey.map((column, index) => `${quote(column)}=$${index + 1}`).join(" and ")}`,
        table.primaryKey.map((column) => row[column]),
      );
      inserts.push(rows[0]!.statement);
    }
    probes.push({
      table: table.name, column: columns[0] ?? null,
      tenantColumn: columns.find((column) => ["business_id", "tenant_id", "referred_business_id"].includes(column)) ?? null, inserts,
    });
  }
  return probes;
}

// One block per actor keeps the matrix to one round trip. Each probe raises on
// purpose, so its writes roll back and later probes see the same rows.
const PROBE_BLOCK = `do $probe$
declare p record; s text; kind text; outcome text; writable text; found text; results jsonb := '{}';
begin
  for p in select * from jsonb_to_recordset(current_setting('probe.tables')::jsonb) as x("table" text, "tenantColumn" text, inserts jsonb) loop
    select a.attname into writable from pg_attribute a where a.attrelid = ('public.' || quote_ident(p."table"))::regclass
      and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attidentity = ''
      and has_column_privilege(current_user, a.attrelid, a.attnum, 'UPDATE') order by a.attnum limit 1;
    for kind, s in
      select 'select', format('with x as (select ctid as id from public.%I)', p."table")
      union all select 'update', format('with x as (update public.%1$I set %2$I = %2$I returning ctid as id)', p."table", writable) where writable is not null
      union all select 'move', format('with x as (update public.%1$I set %2$I = %3$L::uuid returning ctid as id)', p."table", p."tenantColumn", current_setting('probe.other_tenant')) where p."tenantColumn" is not null
      union all select 'delete', format('with x as (delete from public.%I returning ctid as id)', p."table")
      union all select 'insert' || i.ordinality, i.value from jsonb_array_elements_text(p.inserts) with ordinality i
    loop
      begin
        if kind like 'insert%' then execute s; found := 'inserted';
        else execute s || case when kind in ('update', 'move') then ' select count(*)::text from x' else ' select coalesce(string_agg(id::text, '','' order by id::text), '''') from x' end into found;
        end if;
        raise exception using errcode = 'PRB00', message = 'rows:' || found;
      exception when others then
        outcome := case when sqlstate = 'PRB00' then sqlerrm else sqlstate || case when sqlerrm like '%row-level security%' then ':policy' when sqlstate = '42501' then ':grant' else '' end end;
      end;
      results := results || jsonb_build_object(p."table" || '.' || kind, outcome);
    end loop;
  end loop;
  perform set_config('probe.results', results::text, true);
end $probe$`;

export async function runMatrix(client: Client, probes: Probe[], actors: RlsActor[], otherTenant: string): Promise<Map<string, string>> {
  const outcomes = new Map<string, string>();
  await client.query("select set_config('probe.tables', $1, true), set_config('probe.other_tenant', $2, true)", [JSON.stringify(probes), otherTenant]);
  for (const actor of actors) {
    await client.query(`set local role ${quote(actor.role)}`);
    await client.query("select set_config('app.business_id', $1, true), set_config('app.user_id', $2, true), set_config('app.actor_type', $3, true)", [actor.businessId, actor.userId, actor.actorType]);
    await client.query(PROBE_BLOCK);
    const { rows } = await client.query<{ results: Record<string, string> }>("select current_setting('probe.results')::jsonb as results");
    await client.query("reset role");
    for (const [probe, outcome] of Object.entries(rows[0]!.results)) outcomes.set(`${actor.label} ${probe}`, outcome);
  }
  return outcomes;
}
