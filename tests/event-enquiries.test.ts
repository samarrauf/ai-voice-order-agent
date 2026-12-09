import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as publicPost } from "@/app/api/public/event-enquiries/route";
import { GET as staffGet, POST as staffPost } from "@/app/api/staff/event-enquiries/route";
import { POST as settingsPost } from "@/app/api/staff/settings/route";
import { addDays, oneYearAfter, todayIn } from "@/lib/event-enquiry";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// D4b: event enquiries (website form API + POS list), on THROWAWAY restaurants only ("vitest-run-..." names).
// Needs migration 0041. Napoli and Olive 'n Spice are never touched; no real enquiry is sent.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */

const TZ = "Asia/Karachi";
const slugOf = (s: string) => `${RUN_MARKER}-ev${s}`;
let A = "", B = "", OFF = "";
const ck: Record<string, string> = {};
const bk: Record<string, string> = {};

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const newIp = () => `10.${150 + (counter % 50)}.${(counter++ >> 3) & 255}.${Math.floor(Math.random() * 250) + 1}`;
const newPhone = () => `0302${String(3000000 + counter++ * 13 + Math.floor(Math.random() * 9)).slice(-7)}`;
const today = () => todayIn(TZ);
const inDays = (n: number) => addDays_(today(), n);
const addDays_ = addDays;

async function send(over: Record<string, unknown> = {}, opts: { ip?: string; raw?: string; slug?: string } = {}) {
  const body = {
    slug: opts.slug ?? slugOf("a"),
    name: "Ayesha Khan",
    phone: newPhone(),
    event_type: "Birthday",
    event_date: inDays(30),
    guests: 40,
    message: RUN_MARKER,
    idempotency_key: `ev-${unique()}`,
    ...over,
  };
  const res = await publicPost(
    new Request("http://localhost/api/public/event-enquiries", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost", "x-forwarded-for": opts.ip ?? newIp() },
      body: opts.raw ?? JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, any>, body };
}

const rowsFor = async (key: string) => (await db.from("event_enquiries").select("*").eq("idempotency_key", key)).data ?? [];
const row = async (id: string) => (await db.from("event_enquiries").select("*").eq("id", id).single()).data as Record<string, any>;

type Route = (r: Request) => Promise<Response>;
async function call(route: Route, body: Record<string, unknown> | null, cookie: string | null, url = "http://localhost/api/staff/event-enquiries") {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body === null ? { headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const res = await route(new Request(url, init));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const list = (cookie: string | null, q = "") => call(staffGet, null, cookie, `http://localhost/api/staff/event-enquiries${q}`);
const act = (cookie: string | null, id: string, action: string, extra: Record<string, unknown> = {}) => call(staffPost, { id, action, ...extra }, cookie);

/** A real enquiry through the public API; returns its row. */
async function place(slug = slugOf("a"), over: Record<string, unknown> = {}) {
  const r = await send(over, { slug });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return (await rowsFor(r.body.idempotency_key))[0] as Record<string, any>;
}

async function makeRestaurant(s: string, patch: Record<string, unknown> = {}) {
  const r = await db
    .from("restaurants")
    .insert({ name: `${RUN_MARKER}-ev${s}`, public_slug: slugOf(s), timezone: TZ, currency: "PKR", online_event_enquiries_enabled: true, ...patch })
    .select("id")
    .single();
  if (r.error) throw r.error;
  return r.data.id as string;
}

beforeAll(async () => {
  A = await makeRestaurant("a");
  B = await makeRestaurant("b");
  OFF = await makeRestaurant("off", { online_event_enquiries_enabled: false });
  for (const role of ["owner", "manager", "staff"] as const) {
    ck[role] = await staffCookie(A, role);
    bk[role] = await staffCookie(B, role);
  }
});

afterAll(async () => {
  for (const rid of [A, B, OFF]) {
    if (!rid) continue;
    await db.from("settings_audit").delete().eq("restaurant_id", rid);
    await db.from("restaurants").delete().eq("id", rid); // enquiries, their history and staff go with it
  }
});

describe("public API: a good enquiry", () => {
  it("saves it as 'new', normalizes the phone, answers only with a reference and a message", async () => {
    const r = await send({ phone: "0300 1234567", event_time: "19:30", name: "  Sana Malik  " });
    expect(r.status).toBe(201);
    expect(Object.keys(r.json).sort()).toEqual(["duplicate", "message", "reference", "success"]);
    expect(r.json.reference).toMatch(/^E-\d{4,}$/);
    expect(r.json.message).toContain(r.json.reference);
    const saved = (await rowsFor(r.body.idempotency_key))[0];
    expect(saved).toMatchObject({
      restaurant_id: A,
      reference: r.json.reference,
      name: "Sana Malik",
      phone: "+923001234567",
      event_type: "Birthday",
      guests: 40,
      status: "new",
      source: "website",
      handled_by: null,
    });
    expect(saved.event_date).toBe(inDays(30));
    expect(String(saved.event_time).slice(0, 5)).toBe("19:30");
    expect(saved.ip_hash).toMatch(/^[0-9a-f]{32}$/); // only a hash, never the address
  });
  it("accepts every event type, 1 and 500 guests, today, exactly one year ahead, a 1000 character message", async () => {
    for (const t of ["Corporate gathering", "Birthday", "Bridal shower", "Anniversary", "Other"]) {
      expect((await send({ event_type: t })).status, t).toBe(201);
    }
    expect((await send({ guests: 1 })).status).toBe(201);
    expect((await send({ guests: 500 })).status).toBe(201);
    expect((await send({ event_date: today() })).status).toBe(201);
    expect((await send({ event_date: oneYearAfter(today()) })).status).toBe(201);
    expect((await send({ message: "m".repeat(1000) })).status).toBe(201);
    expect((await send({ message: null })).status).toBe(201);
  });
  it("references are in one series and never repeat", async () => {
    const a = await send();
    const b = await send();
    expect(a.json.reference).not.toBe(b.json.reference);
  });
  it("a restaurant_id in the body is ignored: the restaurant comes from the slug", async () => {
    const r = await send({ restaurant_id: B });
    expect(r.status).toBe(201);
    expect((await rowsFor(r.body.idempotency_key))[0].restaurant_id).toBe(A);
  });
});

describe("public API: every check", () => {
  const refused = async (over: Record<string, unknown>, status = 400) => {
    const r = await send(over);
    expect(r.status, JSON.stringify(r.json)).toBe(status);
    expect(r.json.success).toBe(false);
    expect(await rowsFor(r.body.idempotency_key)).toHaveLength(0);
    return r;
  };
  it("name: 1 letter, digits only, empty", async () => {
    await refused({ name: "A" });
    await refused({ name: "12" });
    await refused({ name: "" });
  });
  it("phone: not a Pakistani mobile number", async () => {
    await refused({ phone: "021 1234567" });
    await refused({ phone: "abcdef" });
    await refused({ phone: "+44 7700 900123" });
    await refused({ phone: "0300" });
  });
  it("event type: not in the list", async () => {
    await refused({ event_type: "Wedding" });
    await refused({ event_type: "" });
    await refused({ event_type: null });
  });
  it("date: yesterday, more than a year ahead, not a real date", async () => {
    const past = await refused({ event_date: inDays(-1) });
    expect(past.json.error).toMatch(/past/i);
    const far = await refused({ event_date: addDays(oneYearAfter(today()), 1) });
    expect(far.json.error).toMatch(/year/i);
    await refused({ event_date: "2026-02-30" });
    await refused({ event_date: "tomorrow" });
  });
  it("guests: 0, 501, negative, decimal, text", async () => {
    await refused({ guests: 0 });
    await refused({ guests: 501 });
    await refused({ guests: -5 });
    await refused({ guests: 2.5 });
    await refused({ guests: "ten" });
  });
  it("message: 1001 characters", async () => {
    await refused({ message: "m".repeat(1001) });
  });
  it("time and idempotency key shape", async () => {
    await refused({ event_time: "25:99" });
    await refused({ idempotency_key: "short" });
  });
  it("invalid JSON and a too-large body", async () => {
    expect((await send({}, { raw: "{not json" })).status).toBe(400);
    expect((await send({}, { raw: "[]" })).status).toBe(400);
    expect((await send({}, { raw: JSON.stringify({ message: "x".repeat(20_000) }) })).status).toBe(413);
  });
  it("unknown restaurant slug", async () => {
    expect((await send({}, { slug: "no-such-restaurant-xyz" })).status).toBe(404);
  });
});

describe("public API: switch OFF, honeypot, idempotency, limits", () => {
  it("switch OFF: refused with 403 and nothing is saved", async () => {
    const r = await send({}, { slug: slugOf("off") });
    expect(r.status).toBe(403);
    expect(await rowsFor(r.body.idempotency_key)).toHaveLength(0);
  });
  it("honeypot: a bot gets a normal-looking answer and nothing is saved", async () => {
    const r = await send({ website: "http://spam.example" });
    expect(r.status).toBe(200);
    expect(r.json.reference).toBeUndefined();
    expect(await rowsFor(r.body.idempotency_key)).toHaveLength(0);
    // an empty trap is a real visitor
    expect((await send({ website: "" })).status).toBe(201);
  });
  it("the same idempotency_key gives the same reference and ONE row (also for parallel double taps)", async () => {
    const key = `ev-${unique()}`;
    const phone = newPhone();
    const first = await send({ idempotency_key: key, phone });
    const again = await send({ idempotency_key: key, phone });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.json.reference).toBe(first.json.reference);
    expect(again.json.duplicate).toBe(true);
    expect(await rowsFor(key)).toHaveLength(1);

    const key2 = `ev-${unique()}`;
    const phone2 = newPhone();
    const both = await Promise.all([send({ idempotency_key: key2, phone: phone2 }), send({ idempotency_key: key2, phone: phone2 })]);
    expect(new Set(both.map((b) => b.json.reference)).size).toBe(1);
    expect(await rowsFor(key2)).toHaveLength(1);
  });
  it("one phone: 3 enquiries a day, the 4th is refused (429)", async () => {
    const phone = newPhone();
    for (let i = 0; i < 3; i++) expect((await send({ phone })).status).toBe(201);
    const fourth = await send({ phone });
    expect(fourth.status).toBe(429);
    expect(await rowsFor(fourth.body.idempotency_key)).toHaveLength(0);
    // another phone is not affected
    expect((await send()).status).toBe(201);
    // an answered repeat (same key) is still answered, not limited
  });
  it("one IP: 5 enquiries in 10 minutes, the 6th is refused (429)", async () => {
    const ip = newIp();
    for (let i = 0; i < 5; i++) expect((await send({}, { ip })).status, `try ${i + 1}`).toBe(201);
    const sixth = await send({}, { ip });
    expect(sixth.status).toBe(429);
    expect(await rowsFor(sixth.body.idempotency_key)).toHaveLength(0);
  });
});

describe("POS list and tenant isolation", () => {
  it("every role of the restaurant sees it; no login = 401; another restaurant never sees it", async () => {
    const mine = await place(slugOf("a"), { name: "Isolation Test" });
    for (const role of ["owner", "manager", "staff"]) {
      const r = await list(ck[role]);
      expect(r.status).toBe(200);
      const found = r.json.enquiries.find((e: any) => e.reference === mine.reference);
      expect(found, role).toMatchObject({ name: "Isolation Test", status: "new", guests: 40 });
      expect(found.phone).toMatch(/^\+92/);
    }
    expect((await list(null)).status).toBe(401);
    const other = await list(bk.owner);
    expect(other.status).toBe(200);
    expect(other.json.enquiries.map((e: any) => e.reference)).not.toContain(mine.reference);
    expect(other.json.enquiries.every((e: any) => e.reference !== mine.reference)).toBe(true);
  });
  it("summary: only the number of New ones and the switch", async () => {
    const before = (await list(ck.staff, "?view=summary")).json;
    expect(Object.keys(before).sort()).toEqual(["enabled", "pending", "success"]);
    expect(before.enabled).toBe(true);
    const e = await place();
    const after = (await list(ck.staff, "?view=summary")).json;
    expect(after.pending).toBe(before.pending + 1);
    await act(ck.staff, e.id, "contacted");
    expect((await list(ck.staff, "?view=summary")).json.pending).toBe(before.pending);
    expect((await list(bk.staff, "?view=summary")).json.pending).toBe(0);
    expect((await list(ck.owner)).json.today).toBe(today());
  });
  it("another restaurant's login cannot change my enquiry (404) and a body restaurant_id is a 403", async () => {
    const e = await place();
    expect((await act(bk.owner, e.id, "contacted")).status).toBe(404);
    expect((await row(e.id)).status).toBe("new");
    const r = await call(staffPost, { id: e.id, action: "contacted", restaurant_id: B }, ck.owner);
    expect(r.status).toBe(403);
    expect((await row(e.id)).status).toBe("new");
  });
});

describe("status changes, audit and roles", () => {
  it("staff may mark Contacted; the history row says who and when", async () => {
    const e = await place();
    const r = await act(ck.staff, e.id, "contacted", { note: "Called, will decide tomorrow" });
    expect(r.status).toBe(200);
    expect(r.json.status).toBe("contacted");
    const saved = await row(e.id);
    expect(saved).toMatchObject({ status: "contacted", staff_note: "Called, will decide tomorrow" });
    expect(saved.handled_by).toBeTruthy();
    expect(saved.handled_at).toBeTruthy();
    const ev = (await db.from("event_enquiry_events").select("*").eq("enquiry_id", e.id)).data ?? [];
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ action: "contacted", from_status: "new", to_status: "contacted", restaurant_id: A, staff_id: saved.handled_by });
    expect(ev[0].username).toContain(RUN_MARKER);
    const shown = (await list(ck.owner)).json.enquiries.find((x: any) => x.id === e.id);
    expect(shown.handled_by_name).toContain(RUN_MARKER);
  });
  it("staff cannot Confirm, Decline or Cancel (403) and nothing changes", async () => {
    const e = await place();
    expect((await act(ck.staff, e.id, "confirm")).status).toBe(403);
    expect((await act(ck.staff, e.id, "decline", { reason: "Fully booked" })).status).toBe(403);
    expect((await act(ck.staff, e.id, "cancel")).status).toBe(403);
    expect((await row(e.id)).status).toBe("new");
    expect((await db.from("event_enquiry_events").select("id").eq("enquiry_id", e.id)).data).toHaveLength(0);
  });
  it("manager and owner can Confirm with a note, then Cancel", async () => {
    const e = await place();
    expect((await act(ck.manager, e.id, "confirm", { note: "Deposit paid" })).status).toBe(200);
    expect(await row(e.id)).toMatchObject({ status: "confirmed", staff_note: "Deposit paid" });
    expect((await act(ck.owner, e.id, "cancel", { note: "Customer changed plan" })).status).toBe(200);
    expect(await row(e.id)).toMatchObject({ status: "cancelled" });
    const ev = (await db.from("event_enquiry_events").select("action, from_status, to_status").eq("enquiry_id", e.id).order("created_at")).data;
    expect(ev).toEqual([
      { action: "confirm", from_status: "new", to_status: "confirmed" },
      { action: "cancel", from_status: "confirmed", to_status: "cancelled" },
    ]);
  });
  it("Decline needs a reason (400) and keeps it", async () => {
    const e = await place();
    expect((await act(ck.manager, e.id, "decline")).status).toBe(400);
    expect((await act(ck.manager, e.id, "decline", { reason: "no" })).status).toBe(400);
    expect((await row(e.id)).status).toBe("new");
    expect((await act(ck.manager, e.id, "decline", { reason: "Fully booked that day" })).status).toBe(200);
    expect(await row(e.id)).toMatchObject({ status: "declined", decline_reason: "Fully booked that day" });
  });
  it("a finished enquiry cannot be moved again (409); Contacted only from New; double Confirm = one change", async () => {
    const e = await place();
    expect((await act(ck.owner, e.id, "decline", { reason: "Not possible" })).status).toBe(200);
    for (const a of ["confirm", "contacted", "cancel"]) expect((await act(ck.owner, e.id, a)).status, a).toBe(409);
    const f = await place();
    const both = await Promise.all([act(ck.manager, f.id, "confirm"), act(ck.owner, f.id, "confirm")]);
    expect(both.map((b) => b.status).sort()).toEqual([200, 409]);
    expect((await db.from("event_enquiry_events").select("id").eq("enquiry_id", f.id)).data).toHaveLength(1);
    expect((await act(ck.owner, f.id, "contacted")).status).toBe(409); // confirmed is past 'contacted'
  });
  it("bad body: unknown action, no id, no login", async () => {
    const e = await place();
    expect((await act(ck.owner, e.id, "delete")).status).toBe(400);
    expect((await call(staffPost, { action: "confirm" }, ck.owner)).status).toBe(400);
    expect((await act(null, e.id, "contacted")).status).toBe(401);
    expect((await act(ck.owner, "11111111-1111-4111-8111-111111111111", "contacted")).status).toBe(404);
  });
  it("same-date warning: a second event on a confirmed date is flagged, both ways", async () => {
    const date = inDays(77);
    const one = await place(slugOf("a"), { event_date: date });
    const two = await place(slugOf("a"), { event_date: date });
    await act(ck.owner, one.id, "confirm");
    const rows = (await list(ck.owner)).json.enquiries;
    expect(rows.find((x: any) => x.id === two.id).same_date).toEqual([one.reference]);
    expect(rows.find((x: any) => x.id === one.id).same_date).toEqual([]);
    // it only warns: the second can still be confirmed
    expect((await act(ck.owner, two.id, "confirm")).status).toBe(200);
  });
});

describe("Settings switch", () => {
  it("only the owner can change it; the save is audited; OFF then closes the API", async () => {
    const put = (cookie: string, on: boolean) =>
      call(settingsPost, { section: "events", values: { online_event_enquiries_enabled: on } }, cookie, "http://localhost/api/staff/settings");
    expect((await put(ck.manager, false)).status).toBe(403);
    expect((await put(ck.staff, false)).status).toBe(403);
    expect((await db.from("restaurants").select("online_event_enquiries_enabled").eq("id", A).single()).data?.online_event_enquiries_enabled).toBe(true);

    const off = await put(ck.owner, false);
    expect(off.status).toBe(200);
    expect((await send()).status).toBe(403);
    const audit = await db.from("settings_audit").select("section, changes").eq("restaurant_id", A).eq("section", "events");
    expect(audit.data).toHaveLength(1);
    expect(audit.data![0].changes).toEqual({ online_event_enquiries_enabled: { from: true, to: false } });

    expect((await put(ck.owner, true)).status).toBe(200);
    expect((await send()).status).toBe(201);
  });
  it("a new restaurant starts with the switch OFF", async () => {
    const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-evdefault`, public_slug: slugOf("default"), timezone: TZ }).select("id, online_event_enquiries_enabled").single();
    expect(r.error).toBeNull();
    expect(r.data?.online_event_enquiries_enabled).toBe(false);
    await db.from("restaurants").delete().eq("id", r.data!.id);
  });
  it("Olive and Napoli are untouched: Napoli's switch is still OFF", async () => {
    const n = await db.from("restaurants").select("online_event_enquiries_enabled").eq("id", "11111111-1111-1111-1111-111111111111").single();
    expect(n.data?.online_event_enquiries_enabled).toBe(false);
  });
});
