import { randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { businesses, contacts, conversationSessions, conversations, createDatabaseClient, messages, outboxMessages, phoneNumbers, withBusinessTransaction } from "@lobbystack/db";

import { loadSmsDeliveryTarget, receiveSharedSms } from "./sms";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) {
    throw new Error("Shared SMS tests require a dedicated local test database.");
  }
}

function roleUrl(role: string): string {
  const url = new URL(testUrl!);
  url.searchParams.set("options", `-c role=${role}`);
  return url.toString();
}

const SHARED = "+18885550100";
const admin = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
const worker = testUrl ? createDatabaseClient("lobbystack_worker", { DATABASE_URL: roleUrl("lobbystack_worker") }) : undefined;
const created: string[] = [];
const phone = () => `+1713${Math.floor(1_000_000 + Math.random() * 8_999_999)}`;

/** A tenant with no texting number of its own, holding this customer and one outbound text. */
async function tenant(name: string, customer: string, sentAt: Date) {
  const id = randomUUID();
  await admin!.db.insert(businesses).values({ id, slug: `sms-${id}`, name, timezone: "UTC", businessType: "service_company" });
  created.push(id);
  const [contact] = await admin!.db.insert(contacts).values({ businessId: id, phone: customer, smsConsentStatus: "subscribed" }).returning({ id: contacts.id });
  const [conversation] = await admin!.db.insert(conversations).values({ businessId: id, contactId: contact!.id, channel: "sms", status: "open", automationState: "human_handoff" }).returning({ id: conversations.id });
  const [session] = await admin!.db.insert(conversationSessions).values({ businessId: id, conversationId: conversation!.id, channel: "sms", status: "open" }).returning({ id: conversationSessions.id });
  const text = { businessId: id, conversationId: conversation!.id, conversationSessionId: session!.id, direction: "outbound", channel: "sms", createdAt: sentAt };
  await admin!.db.insert(messages).values({ ...text, body: "Earlier text", status: "sent", providerMessageId: `SM${randomUUID()}` });
  const [queued] = await admin!.db.insert(messages).values({ ...text, body: "See you at 3", status: "queued" }).returning({ id: messages.id });
  return { id, name, queuedId: queued!.id };
}

const inbound = (from: string, body: string) => ({ providerMessageId: `SM${randomUUID()}`, from, to: SHARED, body, payload: {} });

async function consent(businessId: string) {
  return (await admin!.db.select({ status: contacts.smsConsentStatus }).from(contacts).where(eq(contacts.businessId, businessId)))[0]!.status;
}

async function inboundCount(businessId: string) {
  return (await admin!.db.select({ id: messages.id }).from(messages).where(and(eq(messages.businessId, businessId), eq(messages.direction, "inbound")))).length;
}

describe.skipIf(!testUrl)("one shared texting number against PostgreSQL with RLS", () => {
  beforeEach(() => vi.stubEnv("SHARED_SMS_FROM", SHARED));
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    if (created.length) {
      await admin!.db.delete(outboxMessages).where(inArray(outboxMessages.businessId, created));
      await admin!.db.delete(phoneNumbers).where(inArray(phoneNumbers.businessId, created));
      await admin!.db.delete(businesses).where(inArray(businesses.id, created));
    }
    await Promise.all([admin?.pool.end(), worker?.pool.end()]);
  });

  it("sends every tenant's text from the shared number, naming the business", async () => {
    const acme = await tenant("Acme Plumbing", phone(), new Date());
    const target = await loadSmsDeliveryTarget(worker!.db, { businessId: acme.id, messageId: acme.queuedId });
    expect(target).toMatchObject({ from: SHARED, body: "Acme Plumbing: See you at 3" });
  });

  it("keeps a tenant without its own number silent when nothing is shared", async () => {
    vi.stubEnv("SHARED_SMS_FROM", "");
    const acme = await tenant("Acme Plumbing", phone(), new Date());
    expect(await loadSmsDeliveryTarget(worker!.db, { businessId: acme.id, messageId: acme.queuedId })).toBeNull();
  });

  it("files a reply under the tenant that texted last", async () => {
    const customer = phone();
    const older = await tenant("Older Co", customer, new Date(Date.now() - 86_400_000));
    const newer = await tenant("Newer Co", customer, new Date());
    const result = await receiveSharedSms({ db: worker!.db }, inbound(customer, "Running late"));
    expect(result.businessId).toBe(newer.id);
    expect([await inboundCount(older.id), await inboundCount(newer.id)]).toEqual([0, 1]);
    expect(await consent(older.id)).toBe("subscribed");
  });

  it("applies STOP and START to every tenant holding the phone", async () => {
    const customer = phone();
    const older = await tenant("Older Co", customer, new Date(Date.now() - 86_400_000));
    const newer = await tenant("Newer Co", customer, new Date());
    await receiveSharedSms({ db: worker!.db }, inbound(customer, "STOP"));
    expect([await consent(older.id), await consent(newer.id)]).toEqual(["opted_out", "opted_out"]);
    await receiveSharedSms({ db: worker!.db }, inbound(customer, "START"));
    expect([await consent(older.id), await consent(newer.id)]).toEqual(["subscribed", "subscribed"]);
  });

  it("drops a text from a phone no tenant knows", async () => {
    await expect(receiveSharedSms({ db: worker!.db }, inbound(phone(), "Hello"))).resolves.toEqual({ duplicate: false });
  });

  it("does not let a tenant read another through the worker role", async () => {
    const customer = phone();
    const one = await tenant("One Co", customer, new Date());
    const two = await tenant("Two Co", customer, new Date());
    const seen = await withBusinessTransaction(worker!.db, { businessId: one.id, actorType: "worker" }, async (tx) => await tx.select({ businessId: contacts.businessId }).from(contacts).where(eq(contacts.phone, customer)));
    expect(seen.map((row) => row.businessId)).not.toContain(two.id);
  });
});
