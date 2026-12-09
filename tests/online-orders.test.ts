import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { GET as optionsRoute } from "@/app/api/public/order-options/route";
import { OPTIONS as ordersPreflight, POST as ordersRoute } from "@/app/api/public/orders/route";
import { GET as reportsRoute } from "@/app/api/staff/reports/route";
import { loadBoardOrders } from "@/lib/orders-board";
import { SITE_HOST } from "@/lib/hosts";
import { RID, RUN_MARKER, db, staffCookie, useOpenClock, useRealClock } from "./helpers/helpers";

// D1: the public website-order API, on THROWAWAY restaurants only ("vitest-run-..." names). Needs migration 0039.
// Napoli is only READ (its opening hours are copied; its switches are checked OFF). Olive 'n Spice is never touched.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */

const slugOf = (suffix: string) => `${RUN_MARKER}-${suffix}`;
let A = "", B = "", OFF = "", PICKUP_ONLY = "", PAUSED = "";
let karahi = "", naan = "", soldOut = "", otherItem = "", offItem = "", pickupItem = "", pausedItem = "";
let tableA = "", tableAInactive = "", tableB = "";
const tableNumber = (n: string) => `${RUN_MARKER}-T${n}`;

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter++).toString(36)}`;
const newIp = () => `10.${(counter >> 8) & 255}.${counter & 255}.${Math.floor(Math.random() * 250) + 1}`;
const newPhone = () => `0300${String(1000000 + counter++ * 7 + Math.floor(Math.random() * 5)).slice(-7)}`;

async function post(over: Record<string, unknown> = {}, opts: { ip?: string; headers?: Record<string, string>; raw?: string } = {}) {
  const body = {
    slug: slugOf("a"),
    items: [{ menu_item_id: karahi, quantity: 1 }],
    order_type: "pickup",
    customer_name: "Ali Khan",
    customer_phone: newPhone(),
    notes: RUN_MARKER,
    idempotency_key: `key-${unique()}`,
    ...over,
  };
  const res = await ordersRoute(
    new Request("http://localhost/api/public/orders", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost", "x-forwarded-for": opts.ip ?? newIp(), ...opts.headers },
      body: opts.raw ?? JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, any>, headers: res.headers, body };
}

async function rowFor(key: string, rid?: string) {
  const q = db.from("online_orders").select("*").eq("idempotency_key", key);
  const r = await (rid ? q.eq("restaurant_id", rid) : q);
  if (r.error) throw r.error;
  return r.data ?? [];
}

async function makeRestaurant(suffix: string, patch: Record<string, unknown> = {}) {
  const napoli = await db.from("restaurants").select("opening_hours, timezone").eq("id", RID).single();
  if (napoli.error) throw napoli.error;
  const r = await db
    .from("restaurants")
    .insert({
      name: `${RUN_MARKER}-${suffix}`,
      public_slug: slugOf(suffix),
      opening_hours: napoli.data.opening_hours,
      timezone: napoli.data.timezone,
      currency: "PKR",
      delivery_mode: "area_list",
      delivery_fee: 200,
      tax_rate_percent: 0,
      service_charge_percent: 10,
      service_charge_applies_to: "dine_in",
      max_discount_percent: 0,
      min_order_value: null,
      online_ordering_enabled: true,
      online_dine_in_enabled: true,
      online_pickup_enabled: true,
      online_delivery_enabled: true,
      online_min_order: 500,
      ...patch,
    })
    .select("id")
    .single();
  if (r.error) throw r.error;
  return r.data.id as string;
}

beforeAll(async () => {
  A = await makeRestaurant("a");
  B = await makeRestaurant("b");
  OFF = await makeRestaurant("off", { online_ordering_enabled: false });
  PICKUP_ONLY = await makeRestaurant("pickup", { online_dine_in_enabled: false, online_delivery_enabled: false });
  PAUSED = await makeRestaurant("paused", { is_accepting_orders: false });

  const m = await db
    .from("menu_items")
    .insert([
      { restaurant_id: A, name: "Vitest Karahi", base_price: 1250, is_available: true },
      { restaurant_id: A, name: "Vitest Naan", base_price: 300, is_available: true },
      { restaurant_id: A, name: "Vitest Sold Out", base_price: 900, is_available: false },
      { restaurant_id: B, name: "Vitest Other Karahi", base_price: 800, is_available: true },
      { restaurant_id: OFF, name: "Vitest Off Karahi", base_price: 900, is_available: true },
      { restaurant_id: PICKUP_ONLY, name: "Vitest Pickup Karahi", base_price: 900, is_available: true },
      { restaurant_id: PAUSED, name: "Vitest Paused Karahi", base_price: 900, is_available: true },
    ])
    .select("id, name");
  if (m.error) throw m.error;
  const idOf = (n: string) => m.data.find((x) => x.name === n)!.id as string;
  karahi = idOf("Vitest Karahi");
  naan = idOf("Vitest Naan");
  soldOut = idOf("Vitest Sold Out");
  otherItem = idOf("Vitest Other Karahi");
  offItem = idOf("Vitest Off Karahi");
  pickupItem = idOf("Vitest Pickup Karahi");
  pausedItem = idOf("Vitest Paused Karahi");

  const opt = await db
    .from("item_options")
    .insert({ restaurant_id: A, menu_item_id: karahi, group_name: "Extras", name: "Extra Naan", price_delta: 100, max_select: 1 });
  if (opt.error) throw opt.error;

  const t = await db
    .from("restaurant_tables")
    .insert([
      { restaurant_id: A, table_number: tableNumber("1"), seats: 4, is_active: true },
      { restaurant_id: A, table_number: tableNumber("2"), seats: 2, is_active: false },
      { restaurant_id: B, table_number: tableNumber("9"), seats: 4, is_active: true },
    ])
    .select("id, table_number");
  if (t.error) throw t.error;
  tableA = t.data.find((x) => x.table_number === tableNumber("1"))!.id;
  tableAInactive = t.data.find((x) => x.table_number === tableNumber("2"))!.id;
  tableB = t.data.find((x) => x.table_number === tableNumber("9"))!.id;

  const areas = await db.from("delivery_areas").insert([
    { restaurant_id: A, label: "Satellite Town", fee_override: 100, is_active: true },
    { restaurant_id: A, label: "Model Town", fee_override: null, is_active: true },
    { restaurant_id: A, label: "Old City", fee_override: 50, is_active: false },
  ]);
  if (areas.error) throw areas.error;
});

afterAll(async () => {
  await db.from("restaurant_tables").delete().like("table_number", `${RUN_MARKER}%`);
  for (const id of [A, B, OFF, PICKUP_ONLY, PAUSED]) {
    if (id) await db.from("restaurants").delete().eq("id", id); // online_orders, menu, areas go with it
  }
});

beforeEach(useOpenClock);
afterEach(useRealClock);

describe("good orders", () => {
  it("pickup: pending, priced by the server, number W-0000", async () => {
    const r = await post();
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ success: true, order_type: "pickup", total: 1250, duplicate: false });
    expect(r.json.order_number).toMatch(/^W-\d{4,}$/);
    const [row] = await rowFor(r.body.idempotency_key, A);
    expect(row).toMatchObject({ status: "pending_approval", order_type: "pickup", table_id: null, restaurant_id: A });
    expect(Number(row.total)).toBe(1250);
    expect(Number(row.service_charge_amount)).toBe(0);
    expect(row.customer_phone).toMatch(/^\+92300\d{7}$/);
    expect(new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()).toBe(3600_000);
  });

  it("dine-in: the customer's table (by number or id), 10% service charge", async () => {
    const byNumber = await post({ order_type: "dine_in", table: tableNumber("1") });
    expect(byNumber.status).toBe(201);
    expect(byNumber.json.total).toBe(1375);
    const [row] = await rowFor(byNumber.body.idempotency_key);
    expect(row).toMatchObject({ table_id: tableA, table_number: tableNumber("1") });
    expect(Number(row.service_charge_amount)).toBe(125);

    const byId = await post({ order_type: "dine_in", table: tableA });
    expect(byId.status).toBe(201);
  });

  it("delivery: area fee, no service charge on delivery, address + area stored", async () => {
    const sat = await post({ order_type: "delivery", delivery_address: "12 Main Road", delivery_area: "satellite town" });
    expect(sat.status).toBe(201);
    expect(sat.json.total).toBe(1350); // 1250 + area fee 100, no service charge
    const [row] = await rowFor(sat.body.idempotency_key);
    expect(row.delivery_address).toBe("12 Main Road, Satellite Town");
    expect(Number(row.delivery_fee)).toBe(100);
    expect(Number(row.service_charge_amount)).toBe(0);

    const model = await post({ order_type: "delivery", delivery_address: "5 Park Lane", delivery_area: "Model Town" });
    expect(model.json.total).toBe(1450); // the restaurant's own fee 200
  });

  it("extras are priced from the menu; the phone is stored as +92...", async () => {
    const r = await post({ items: [{ menu_item_id: karahi, quantity: 2, options: ["Extra Naan"], notes: "no onion" }], customer_phone: "+92 300 7654321" });
    expect(r.status).toBe(201);
    expect(r.json.total).toBe(2700); // (1250 + 100) x 2
    const [row] = await rowFor(r.body.idempotency_key);
    expect(row.customer_phone).toBe("+923007654321");
  });

  it("the restaurant comes from the slug: a restaurant_id in the body is ignored", async () => {
    const r = await post({ restaurant_id: B });
    expect(r.status).toBe(201);
    const [row] = await rowFor(r.body.idempotency_key);
    expect(row.restaurant_id).toBe(A);
  });
});

describe("price tampering", () => {
  it("prices, totals and fees sent by the browser are ignored", async () => {
    const r = await post({
      total: 1,
      subtotal: 1,
      delivery_fee: 0,
      price: 1,
      items: [{ menu_item_id: karahi, quantity: 1, price: 1, unit_price: 1, line_total: 1 }],
    });
    expect(r.status).toBe(201);
    expect(r.json.total).toBe(1250);
    const [row] = await rowFor(r.body.idempotency_key);
    expect(Number(row.subtotal)).toBe(1250);
    expect(row.items[0].unit_price).toBe(1250);
  });
});

describe("refusals", () => {
  it("another restaurant's item or table, an inactive table", async () => {
    expect((await post({ items: [{ menu_item_id: otherItem, quantity: 1 }] })).status).toBe(400);
    expect((await post({ order_type: "dine_in", table: tableB })).status).toBe(400);
    expect((await post({ order_type: "dine_in", table: tableNumber("9") })).status).toBe(400);
    expect((await post({ order_type: "dine_in", table: tableAInactive })).status).toBe(400);
    expect((await post({ order_type: "dine_in", table: tableNumber("2") })).status).toBe(400);
  });

  it("unknown restaurant, unavailable item, unknown option, unknown order type", async () => {
    expect((await post({ slug: "no-such-restaurant" })).status).toBe(404);
    expect((await post({ items: [{ menu_item_id: soldOut, quantity: 1 }] })).status).toBe(400);
    expect((await post({ items: [{ menu_item_id: karahi, quantity: 1, options: ["Gold Leaf"] }] })).status).toBe(400);
    expect((await post({ order_type: "takeaway" })).status).toBe(400);
  });

  it("feature OFF, order type OFF, paused restaurant", async () => {
    const off = await post({ slug: slugOf("off"), items: [{ menu_item_id: offItem, quantity: 1 }] });
    expect(off.status).toBe(403);
    const dine = await post({ slug: slugOf("pickup"), items: [{ menu_item_id: pickupItem, quantity: 1 }], order_type: "dine_in", table: "1" });
    expect(dine.status).toBe(403);
    const pickup = await post({ slug: slugOf("pickup"), items: [{ menu_item_id: pickupItem, quantity: 1 }] });
    expect(pickup.status).toBe(201);
    const paused = await post({ slug: slugOf("paused"), items: [{ menu_item_id: pausedItem, quantity: 1 }] });
    expect(paused.status).toBe(409);
    for (const x of [off, dine, paused]) expect(await rowFor(x.body.idempotency_key)).toHaveLength(0);
  });

  it("closed opening hours", async () => {
    vi.setSystemTime(new Date("2026-11-11T03:00:00Z")); // Wednesday 03:00, Napoli's copied hours are closed
    const r = await post();
    expect(r.status).toBe(409);
    expect(r.json.error).toMatch(/closed/);
    expect(await rowFor(r.body.idempotency_key)).toHaveLength(0);
  });

  it("dine-in without a table; delivery without address, area or with a wrong area", async () => {
    expect((await post({ order_type: "dine_in" })).status).toBe(400);
    expect((await post({ order_type: "delivery", delivery_area: "Model Town" })).status).toBe(400);
    expect((await post({ order_type: "delivery", delivery_address: "1 Road" })).status).toBe(400);
    expect((await post({ order_type: "delivery", delivery_address: "1 Road", delivery_area: "Gulberg" })).status).toBe(400);
    expect((await post({ order_type: "delivery", delivery_address: "1 Road", delivery_area: "Old City" })).status).toBe(400);
  });

  it("below the minimum order", async () => {
    const r = await post({ items: [{ menu_item_id: naan, quantity: 1 }] }); // 300 < 500
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/minimum/);
    expect((await post({ items: [{ menu_item_id: naan, quantity: 2 }] })).status).toBe(201); // 600
  });

  it("bad phone, short name, bad quantity, too many lines, long note", async () => {
    for (const p of ["12345", "0200 1234567", "+44 7700 900123", "hello"]) {
      expect((await post({ customer_phone: p })).status, p).toBe(400);
    }
    expect((await post({ customer_name: "A" })).status).toBe(400);
    expect((await post({ items: [{ menu_item_id: karahi, quantity: 21 }] })).status).toBe(400);
    expect((await post({ items: Array.from({ length: 41 }, () => ({ menu_item_id: karahi, quantity: 1 })) })).status).toBe(400);
    expect((await post({ notes: "x".repeat(301) })).status).toBe(400);
  });

  it("a body over 16 KB is refused", async () => {
    const r = await post({ pad: "x".repeat(20000) });
    expect(r.status).toBe(413);
    const bad = await post({}, { raw: "not json" });
    expect(bad.status).toBe(400);
  });
});

describe("protection", () => {
  it("honeypot: a filled field gets a normal answer but nothing is saved", async () => {
    const r = await post({ website: "http://spam.example" });
    expect(r.status).toBe(200);
    expect(r.json.success).toBe(true);
    expect(r.json.order_number).toBeUndefined();
    expect(await rowFor(r.body.idempotency_key)).toHaveLength(0);
  });

  it("idempotency: the same key returns the same order, one row", async () => {
    const key = `key-${unique()}`;
    const phone = newPhone();
    const first = await post({ idempotency_key: key, customer_phone: phone });
    const again = await post({ idempotency_key: key, customer_phone: phone });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ order_number: first.json.order_number, order_id: first.json.order_id, duplicate: true });
    expect(await rowFor(key)).toHaveLength(1);
  });

  it("two parallel taps with one key make one order", async () => {
    const key = `key-${unique()}`;
    const phone = newPhone();
    const ip = newIp();
    const [x, y] = await Promise.all([post({ idempotency_key: key, customer_phone: phone }, { ip }), post({ idempotency_key: key, customer_phone: phone }, { ip })]);
    expect(x.json.order_number).toBe(y.json.order_number);
    expect(await rowFor(key)).toHaveLength(1);
  });

  it("15 orders per IP in 10 minutes (migration 0042), the 16th is 429 (and repeats of an old key still answer)", async () => {
    const ip = newIp();
    const first = await post({}, { ip });
    for (let i = 0; i < 14; i++) expect((await post({}, { ip })).status).toBe(201);
    const sixth = await post({}, { ip });
    expect(sixth.status).toBe(429);
    expect(await rowFor(sixth.body.idempotency_key)).toHaveLength(0);
    // a double tap of an order already taken is not "another order"
    expect((await post({ idempotency_key: first.body.idempotency_key, customer_phone: first.body.customer_phone }, { ip })).status).toBe(200);
    // another visitor is not affected
    expect((await post()).status).toBe(201);
  });

  it("3 pending orders per phone, the 4th is 429; expired ones stop counting", async () => {
    const phone = newPhone();
    const keys: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await post({ customer_phone: phone });
      expect(r.status).toBe(201);
      keys.push(r.body.idempotency_key);
    }
    const fourth = await post({ customer_phone: phone });
    expect(fourth.status).toBe(429);
    // 60 minutes pass without an answer: the old ones expire, a new order is fine
    const past = await db.from("online_orders").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).in("idempotency_key", keys);
    expect(past.error).toBeNull();
    const fifth = await post({ customer_phone: phone });
    expect(fifth.status).toBe(201);
    const rows = await db.from("online_orders").select("status").in("idempotency_key", keys);
    expect(rows.data!.map((x) => x.status)).toEqual(["expired", "expired", "expired"]);
  });

  it("expire_online_orders() expires only old pending orders of that restaurant", async () => {
    const r = await post();
    const old = await post();
    await db.from("online_orders").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("idempotency_key", old.body.idempotency_key);
    const n = await db.rpc("expire_online_orders", { p_restaurant_id: A });
    expect(n.error).toBeNull();
    expect(n.data).toBeGreaterThanOrEqual(1);
    expect((await rowFor(old.body.idempotency_key))[0].status).toBe("expired");
    expect((await rowFor(r.body.idempotency_key))[0].status).toBe("pending_approval");
  });

  it("CORS: only the website's own host and same origin; others are refused", async () => {
    const evil = await post({}, { headers: { origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
    expect(await rowFor(evil.body.idempotency_key)).toHaveLength(0);
    const site = await post({}, { headers: { origin: `https://${SITE_HOST}` } });
    expect(site.status).toBe(201);
    expect(site.headers.get("access-control-allow-origin")).toBe(`https://${SITE_HOST}`);
    const pre = await ordersPreflight(new Request("http://localhost/api/public/orders", { method: "OPTIONS", headers: { origin: `https://${SITE_HOST}`, host: "localhost" } }));
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toContain("POST");
    const badPre = await ordersPreflight(new Request("http://localhost/api/public/orders", { method: "OPTIONS", headers: { origin: "https://evil.example", host: "localhost" } }));
    expect(badPre.status).toBe(403);
  });

  it("the browser's anon key can neither read online_orders nor call the functions", async () => {
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    const read = await anon.from("online_orders").select("id").limit(5);
    expect(read.data ?? []).toHaveLength(0);
    for (const [fn, args] of [
      ["create_online_order_tx", { p_order: {} }],
      ["expire_online_orders", { p_restaurant_id: A }],
    ] as const) {
      const r = await anon.rpc(fn, args);
      expect(r.error?.code, fn).toBe("42501");
    }
  });
});

describe("a pending order is not a POS order", () => {
  it("no orders, payments or table sessions; board and reports stay empty", async () => {
    const r = await post({ order_type: "dine_in", table: tableNumber("1") });
    expect(r.status).toBe(201);
    const orders = await db.from("orders").select("id", { count: "exact", head: true }).eq("restaurant_id", A);
    expect(orders.count).toBe(0);
    const pays = await db.from("order_payments").select("id", { count: "exact", head: true }).eq("restaurant_id", A);
    expect(pays.count).toBe(0);
    const sessions = await db.from("table_sessions").select("id", { count: "exact", head: true }).eq("table_id", tableA);
    expect(sessions.count).toBe(0);
    expect(await loadBoardOrders(A, "owner")).toHaveLength(0);
    const rep = await reportsRoute(new Request("http://localhost/api/staff/reports?range=custom&from=2026-11-11&to=2026-11-11", { headers: { cookie: await staffCookie(A, "owner") } }));
    expect(rep.status).toBe(200);
    const json = (await rep.json()) as any;
    expect(json.report.kpis.current).toMatchObject({ orders: 0, salesPence: 0 });
  });

  it("orders.source accepts 'website' (for D2)", async () => {
    const r = await db.from("orders").select("id").eq("source", "website").limit(1);
    expect(r.error).toBeNull();
  });
});

describe("what the public sees", () => {
  it("the order response holds no cost, profit, staff or internal fields", async () => {
    const r = await post();
    expect(Object.keys(r.json).sort()).toEqual(["duplicate", "message", "order_id", "order_number", "order_type", "success", "total", "total_text"]);
    expect(JSON.stringify(r.json)).not.toMatch(/cost|profit|staff|restaurant_id|ip_hash|approved|idempotency/i);
  });

  it("order-options: switches, tables (active only), areas with fees, min order", async () => {
    const res = await optionsRoute(new Request(`http://localhost/api/public/order-options?slug=${slugOf("a")}`, { headers: { host: "localhost" } }));
    const j = (await res.json()) as any;
    expect(res.status).toBe(200);
    expect(j).toMatchObject({ enabled: true, order_types: ["dine_in", "pickup", "delivery"], min_order: 500 });
    expect(j.tables.map((t: any) => t.number)).toEqual([tableNumber("1")]);
    expect(j.delivery.areas).toEqual([
      { label: "Model Town", fee: 200 },
      { label: "Satellite Town", fee: 100 },
    ]);
    expect(JSON.stringify(j)).not.toMatch(/cost|profit|staff|ip_hash/i);

    const off = (await (await optionsRoute(new Request(`http://localhost/api/public/order-options?slug=${slugOf("off")}`, { headers: { host: "localhost" } }))).json()) as any;
    expect(off).toEqual({ success: true, enabled: false });
    const none = await optionsRoute(new Request("http://localhost/api/public/order-options?slug=nope-nope", { headers: { host: "localhost" } }));
    expect(none.status).toBe(404);
  });
});

describe("defaults", () => {
  it("a new restaurant has every online switch OFF and min order 0; Napoli has them OFF too", async () => {
    const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-defaults` }).select("*").single();
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({
      online_ordering_enabled: false,
      online_dine_in_enabled: false,
      online_pickup_enabled: false,
      online_delivery_enabled: false,
      public_slug: null,
    });
    expect(Number(r.data!.online_min_order)).toBe(0);
    await db.from("restaurants").delete().eq("id", r.data!.id);
    const napoli = await db.from("restaurants").select("online_ordering_enabled, online_dine_in_enabled, online_pickup_enabled, online_delivery_enabled").eq("id", RID).single();
    expect(Object.values(napoli.data!)).toEqual([false, false, false, false]);
  });
});
