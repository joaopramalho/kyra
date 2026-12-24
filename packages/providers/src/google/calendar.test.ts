import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GoogleCalendarProvider } from "./calendar";

afterEach(() => vi.unstubAllGlobals());

describe("GoogleCalendarProvider", () => {
  it("uses a deterministic client event id for first-time inserts", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: "event-1" }) });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });

    await expect(provider.upsertEvent({ accessToken: "access", calendarId: "primary", clientEventId: "a1234567890abcdef", title: "Appointment", startsAt: "2026-08-12T10:00:00.000Z", endsAt: "2026-08-12T10:30:00.000Z" })).resolves.toEqual({ externalEventId: "event-1" });
    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toMatchObject({ id: "a1234567890abcdef", summary: "Appointment" });
  });

  it("treats a deterministic insert conflict as an already-created event", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 409 }).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: "a1234567890abcdef" }) }).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: "a1234567890abcdef" }) });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });

    await expect(provider.upsertEvent({ accessToken: "access", calendarId: "primary", clientEventId: "a1234567890abcdef", title: "Appointment", startsAt: "2026-08-12T10:00:00.000Z", endsAt: "2026-08-12T10:30:00.000Z" })).resolves.toEqual({ externalEventId: "a1234567890abcdef" });
    expect(fetchMock.mock.calls[1]?.[1]).not.toHaveProperty("method");
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({ method: "PATCH" });
  });

  it("writes a consented address into the native location and patches without removing other event metadata", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ id: "event-1", location: "Old address", reminders: { useDefault: false }, conferenceData: { conferenceId: "existing" }, extendedProperties: { private: { other: "keep" } } })).mockResolvedValueOnce(Response.json({ id: "event-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    await provider.upsertEvent({ accessToken: "access", calendarId: "primary", eventId: "event-1", title: "Appointment", startsAt: "2026-08-12T10:00:00.000Z", endsAt: "2026-08-12T10:30:00.000Z", description: "Automated description", location: "123 Main Street, Miami, FL 33101" });
    const request = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(request.method).toBe("PATCH");
    expect(JSON.parse(String(request.body))).toMatchObject({ location: "123 Main Street, Miami, FL 33101", extendedProperties: { private: { other: "keep", kyraLocationHash: expect.any(String) } } });
    expect(JSON.parse(String(request.body))).not.toHaveProperty("attendees");
    expect(JSON.parse(String(request.body))).not.toHaveProperty("reminders");
    expect(JSON.parse(String(request.body))).not.toHaveProperty("conferenceData");
    expect(JSON.parse(String(request.body))).not.toHaveProperty("description");
  });

  it("creates an address-bearing event as private", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ id: "event-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    await provider.upsertEvent({ accessToken: "access", calendarId: "primary", clientEventId: "a1234567890abcdef", title: "Appointment", startsAt: "2026-08-12T10:00:00.000Z", endsAt: "2026-08-12T10:30:00.000Z", location: "123 Main Street" });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1].body))).toMatchObject({ location: "123 Main Street", visibility: "private", extendedProperties: { private: { kyraLocationHash: expect.any(String) } } });
  });

  it("blocks sharing an address with unexpected event attendees", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ id: "event-1", attendees: [{ email: "outside@example.test" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    await expect(provider.upsertEvent({ accessToken: "access", calendarId: "primary", eventId: "event-1", title: "Appointment", startsAt: "2026-08-12T10:00:00.000Z", endsAt: "2026-08-12T10:30:00.000Z", location: "123 Main Street" })).rejects.toThrow("recipients must be private");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("removes only a location previously written by Kyra when sharing is disabled", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ id: "event-1", location: "123 Main Street", extendedProperties: { private: { kyraLocationHash: createHash("sha256").update("123 Main Street").digest("hex") } } })).mockResolvedValueOnce(Response.json({ id: "event-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    await provider.upsertEvent({ accessToken: "access", calendarId: "primary", eventId: "event-1", title: "Appointment", startsAt: "2026-08-12T10:00:00.000Z", endsAt: "2026-08-12T10:30:00.000Z", location: null });
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1].body))).toMatchObject({ location: null, extendedProperties: { private: { kyraLocationHash: null } } });
  });

  it("preserves a manually changed calendar location when sharing is disabled", async () => {
    const originalHash = createHash("sha256").update("Original address").digest("hex");
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ id: "event-1", location: "Staff changed location", extendedProperties: { private: { kyraLocationHash: originalHash, other: "keep" } } })).mockResolvedValueOnce(Response.json({ id: "event-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    await provider.upsertEvent({ accessToken: "access", calendarId: "primary", eventId: "event-1", title: "Appointment", startsAt: "2026-08-12T10:00:00.000Z", endsAt: "2026-08-12T10:30:00.000Z", location: null });
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1].body));
    expect(body).not.toHaveProperty("location");
    expect(body.extendedProperties.private).toMatchObject({ other: "keep", kyraLocationHash: null });
  });

  it("requests only the submitted identity and Calendar scopes", () => {
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    const scopes = new URL(provider.buildAuthorizationUrl({ state: "fixture" })).searchParams.get("scope")!.split(" ");
    expect(scopes).toEqual(["openid", "email", "https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events"]);
  });

  it("refreshes expired credentials and keeps provider error details private", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ access_token: "new-access", expires_in: 3600 })).mockResolvedValueOnce(Response.json({ error: "invalid_grant", error_description: "private-provider-detail" }, { status: 400 }));
    vi.stubGlobal("fetch", request);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    await expect(provider.refreshAccessToken({ refreshToken: "refresh" })).resolves.toEqual({ accessToken: "new-access", expiresIn: 3600 });
    expect(String(request.mock.calls[0]?.[1].body)).toContain("grant_type=refresh_token");
    await expect(provider.refreshAccessToken({ refreshToken: "refresh" })).rejects.toMatchObject({ reconnectRequired: true, message: "Google Calendar authorization requires reconnection." });
  });

  it("does not turn per-calendar failures into an empty availability window", async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 })).mockResolvedValueOnce(Response.json({ items: [] }));
    vi.stubGlobal("fetch", request);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    const input = { accessToken: "access", calendarId: "selected", startsAt: "2026-09-14T10:00:00Z", endsAt: "2026-09-14T11:00:00Z" };
    await expect(provider.getBusyBlocks(input)).rejects.toThrow("status 403");
    await expect(provider.getBusyBlocks(input)).resolves.toEqual([]);
  });

  it("expands recurring events, follows every page, and excludes free or cancelled events", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ timeZone: "America/Toronto", nextPageToken: "page-2", items: [
        { start: { date: "2026-11-01" }, end: { date: "2026-11-02" } },
        { start: { dateTime: "2026-11-01T09:00:00-05:00" }, end: { dateTime: "2026-11-01T10:00:00-05:00" }, transparency: "transparent" },
      ] }))
      .mockResolvedValueOnce(Response.json({ timeZone: "America/Toronto", items: [
        { start: { dateTime: "2026-11-02T09:00:00-05:00" }, end: { dateTime: "2026-11-02T10:00:00-05:00" } },
        { start: { dateTime: "2026-11-02T10:00:00-05:00" }, end: { dateTime: "2026-11-02T11:00:00-05:00" }, status: "cancelled" },
      ] }));
    vi.stubGlobal("fetch", request);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });

    await expect(provider.getBusyBlocks({ accessToken: "access", calendarId: "selected", startsAt: "2026-10-31T00:00:00Z", endsAt: "2026-11-04T00:00:00Z" })).resolves.toEqual([
      { startsAt: "2026-11-01T04:00:00.000Z", endsAt: "2026-11-02T05:00:00.000Z" },
      { startsAt: "2026-11-02T14:00:00.000Z", endsAt: "2026-11-02T15:00:00.000Z" },
    ]);
    const first = new URL(String(request.mock.calls[0]?.[0]));
    const second = new URL(String(request.mock.calls[1]?.[0]));
    expect(first.pathname).toBe("/calendar/v3/calendars/selected/events");
    expect(first.searchParams.get("singleEvents")).toBe("true");
    expect(first.searchParams.get("fields")).toContain("nextPageToken");
    expect(second.searchParams.get("pageToken")).toBe("page-2");
  });

  it("fails closed on incomplete event data or repeated pagination tokens", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ items: [{}] }))
      .mockResolvedValueOnce(Response.json({ items: [], nextPageToken: "same" }))
      .mockResolvedValueOnce(Response.json({ items: [], nextPageToken: "same" }));
    vi.stubGlobal("fetch", request);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    const input = { accessToken: "access", calendarId: "selected", startsAt: "2026-09-14T10:00:00Z", endsAt: "2026-09-14T11:00:00Z" };
    await expect(provider.getBusyBlocks(input)).rejects.toThrow("invalid busy interval");
    await expect(provider.getBusyBlocks(input)).rejects.toThrow("pagination did not advance");
  });

  it("deletes cancelled events idempotently but does not hide provider failures", async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(new Response(null, { status: 410 })).mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", request);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
    const input = { accessToken: "access", calendarId: "selected", eventId: "event" };
    for (let attempt = 0; attempt < 3; attempt++) await expect(provider.deleteEvent(input)).resolves.toBeUndefined();
    await expect(provider.deleteEvent(input)).rejects.toThrow("503");
    expect(request.mock.calls[0]?.[1]).toMatchObject({ method: "DELETE" });
  });

  it("discovers calendars without exposing access tokens", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ items: [{ id: "primary", summary: "Personal", primary: true, accessRole: "owner" }, { id: "team", summary: "Team", primary: false, accessRole: "writer" }] }) });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });

    await expect(provider.listCalendars({ accessToken: "access" })).resolves.toEqual([{ id: "primary", summary: "Personal", primary: true, accessRole: "owner" }, { id: "team", summary: "Team", primary: false, accessRole: "writer" }]);
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("client");
  });
});

describe("email calendar event identity",()=>{
  it("retains event IDs so rescheduling can ignore only its own mirrored event",async()=>{
    const request=vi.fn().mockResolvedValue(Response.json({timeZone:"America/New_York",items:[{id:"owned-event",start:{dateTime:"2030-01-09T14:00:00Z"},end:{dateTime:"2030-01-09T15:00:00Z"}}]}));
    vi.stubGlobal("fetch",request);
    const provider=new GoogleCalendarProvider({clientId:"client",clientSecret:"secret",redirectUri:"https://app.example/oauth"});
    expect(await provider.getBusyBlocks({accessToken:"access",calendarId:"selected",startsAt:"2030-01-09T00:00:00Z",endsAt:"2030-01-10T00:00:00Z"})).toEqual([{startsAt:"2030-01-09T14:00:00.000Z",endsAt:"2030-01-09T15:00:00.000Z",externalEventId:"owned-event"}]);
    expect(new URL(String(request.mock.calls[0]?.[0])).searchParams.get("fields")).toContain("items(id,");
  });
});

describe("Google Calendar recovery", () => {
  const provider = new GoogleCalendarProvider({ clientId: "client", clientSecret: "secret", redirectUri: "https://app.example/oauth" });
  const event = { accessToken: "access", calendarId: "selected", clientEventId: "aabc", title: "Appointment", startsAt: "2030-01-09T14:00:00Z", endsAt: "2030-01-09T15:00:00Z" };
  const status = (code: number) => new Response(null, { status: code });
  const calls = (request: ReturnType<typeof vi.fn>) => request.mock.calls.map(([url, init]) => `${init.method ?? "GET"} ${new URL(String(url)).pathname.split("/events")[1] || "/"}`);

  it("creates an event again when the stored one is gone", async () => {
    for (const gone of [404, 410]) {
      const request = vi.fn().mockResolvedValueOnce(status(gone)).mockResolvedValueOnce(Response.json({ id: "aabc" }));
      vi.stubGlobal("fetch", request);
      await expect(provider.upsertEvent({ ...event, eventId: "legacy" })).resolves.toEqual({ externalEventId: "aabc" });
      expect(calls(request)).toEqual(["GET /legacy", "POST /"]);
      expect(JSON.parse(String(request.mock.calls[1]?.[1].body))).toMatchObject({ id: "aabc" });
    }
  });

  it("restores a deleted event that Google still returns", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ id: "aabc", status: "cancelled" })).mockResolvedValueOnce(Response.json({ id: "aabc" }));
    vi.stubGlobal("fetch", request);
    await provider.upsertEvent({ ...event, eventId: "aabc" });
    expect(JSON.parse(String(request.mock.calls[1]?.[1].body))).toMatchObject({ status: "confirmed" });
  });

  it("falls back to a second fixed id and stops when that one is gone too", async () => {
    const request = vi.fn().mockResolvedValueOnce(status(404)).mockResolvedValueOnce(Response.json({ id: "aabcr" }));
    vi.stubGlobal("fetch", request);
    await expect(provider.upsertEvent({ ...event, eventId: "aabc" })).resolves.toEqual({ externalEventId: "aabcr" });
    const never = vi.fn(async (_url: unknown, init: RequestInit) => status(init.method === "POST" ? 409 : 404));
    vi.stubGlobal("fetch", never);
    await expect(provider.upsertEvent({ ...event, eventId: "aabc" })).rejects.toMatchObject({ status: 410, accessDenied: false });
    expect(calls(never)).toEqual(["GET /aabc", "POST /", "GET /aabcr"]);
  });

  it("tells a login or permission failure from one that passes on its own", async () => {
    const limited = () => Response.json({ error: { errors: [{ reason: "rateLimitExceeded" }] } }, { status: 403 });
    const denied = () => Response.json({ error: { errors: [{ reason: "requiredAccessLevel" }] } }, { status: 403 });
    for (const [response, accessDenied] of [[() => status(401), true], [denied, true], [() => status(404), true], [limited, false], [() => status(429), false], [() => status(503), false]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => response()));
      await expect(provider.upsertEvent(event)).rejects.toMatchObject({ name: "GoogleCalendarRequestError", accessDenied });
    }
  });

  it("does not ask the owner to reconnect when the app's own credentials are refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "invalid_client" }, { status: 401 })));
    await expect(provider.refreshAccessToken({ refreshToken: "refresh" })).rejects.toMatchObject({ reconnectRequired: false });
  });

  it("lists every page of calendars", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ nextPageToken: "two", items: [{ id: "a", summary: "A" }] })).mockResolvedValueOnce(Response.json({ items: [{ id: "b", summary: "B" }] }));
    vi.stubGlobal("fetch", request);
    expect((await provider.listCalendars({ accessToken: "access" })).map((calendar) => calendar.id)).toEqual(["a", "b"]);
    expect(new URL(String(request.mock.calls[1]?.[0])).searchParams.get("pageToken")).toBe("two");
  });

  it("puts a time limit on every request", async () => {
    const request = vi.fn(async () => Response.json({ access_token: "t", expires_in: 60, sub: "account", items: [], id: "aabc" }));
    vi.stubGlobal("fetch", request);
    await provider.exchangeCode("code");
    await provider.refreshAccessToken({ refreshToken: "refresh" });
    await provider.getAccount({ accessToken: "access" });
    await provider.listCalendars({ accessToken: "access" });
    await provider.getBusyBlocks({ accessToken: "access", calendarId: "selected", startsAt: event.startsAt, endsAt: event.endsAt });
    await provider.upsertEvent({ ...event, eventId: "aabc" });
    await provider.deleteEvent({ accessToken: "access", calendarId: "selected", eventId: "aabc" });
    expect(request).toHaveBeenCalledTimes(8);
    for (const [, init] of request.mock.calls as unknown as Array<[unknown, RequestInit]>) expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
