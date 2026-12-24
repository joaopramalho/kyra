import { expect, it } from "vitest";
import { openLmcTestDatabase } from "./support/database";

it("has no invalid index and no plain index that another one already covers", async () => {
  const db = openLmcTestDatabase();
  try {
    const invalid = await db.admin.pool.query("select indexrelid::regclass::text as name from pg_index where not indisvalid");
    expect(invalid.rows).toEqual([]);
    const covered = await db.admin.pool.query(`
      select narrow.indexrelid::regclass::text as index, wide.indexrelid::regclass::text as covered_by
      from pg_index narrow join pg_class narrow_class on narrow_class.oid = narrow.indexrelid
      join pg_index wide on wide.indrelid = narrow.indrelid and wide.indexrelid <> narrow.indexrelid
      join pg_class wide_class on wide_class.oid = wide.indexrelid and wide_class.relam = narrow_class.relam
      where narrow_class.relnamespace = 'public'::regnamespace and not narrow.indisunique
        and num_nulls(narrow.indpred, narrow.indexprs, wide.indpred, wide.indexprs) = 4
        and (narrow.indkey::int2[])[0:narrow.indnkeyatts - 1] = (wide.indkey::int2[])[0:narrow.indnkeyatts - 1]
        and (narrow.indoption::int2[])[0:narrow.indnkeyatts - 1] = (wide.indoption::int2[])[0:narrow.indnkeyatts - 1]
        and (narrow.indclass::oid[])[0:narrow.indnkeyatts - 1] = (wide.indclass::oid[])[0:narrow.indnkeyatts - 1]
      order by 1`);
    expect(covered.rows).toEqual([]);
  } finally { await db.close(); }
});

it("can answer the hourly outbox cleanup from its partial index", async () => {
  const db = openLmcTestDatabase();
  const client = await db.admin.pool.connect();
  try {
    await client.query("begin");
    // Without a general index on published_at, only a match with the partial index's condition avoids a full scan.
    await client.query("drop index outbox_available_idx");
    await client.query("set local enable_seqscan = off");
    const plan = await client.query(
      "explain (format json) select id from outbox_messages where topic in ($1, $2, $3) and published_at <= now() and payload <> $4::jsonb limit 1000",
      ["email.send", "sms.send", "appointment.sendChangeOtp", '{"scrubbed":true}'],
    );
    expect(JSON.stringify(plan.rows)).toContain('"Index Name":"outbox_content_scrub_idx"');
  } finally {
    await client.query("rollback");
    client.release();
    await db.close();
  }
});
