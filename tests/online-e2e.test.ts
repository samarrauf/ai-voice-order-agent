import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as optionsGet } from "@/app/api/public/order-options/route";
import { POST as publicOrder } from "@/app/api/public/orders/route";
import { POST as publicEvent } from "@/app/api/public/event-enquiries/route";
import { GET as eventsGet, POST as eventsPost } from "@/app/api/staff/event-enquiries/route";
import { GET as inboxGet, POST as inboxPost } from "@/app/api/staff/online-orders/route";
import { GET as reportsRoute } from "@/app/api/staff/reports/route";
import { GET as shiftsGet, POST as shiftsPost } from "@/app/api/staff/shifts/route";
import { POST as payRoute } from "@/app/api/staff/record-payment/route";
import { POST as settingsRoute } from "@/app/api/staff/settings/route";
import { POST as seatTable } from "@/app/api/staff/seat-table/route";
import { POST as manualOrder } from "@/app/api/staff/manual-order/route";
import { POST as statusRoute } from "@/app/api/staff/update-order-status/route";
import { loadBoardOrders } from "@/lib/orders-board";
import { loadPrintData } from "@/lib/receipt-data";
import { buildKot, buildReceipt } from "@/lib/receipt";
import { addDays, todayIn } from "@/lib/event-enquiry";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// D5: the whole online-ordering journey, the emergency switch and a light strength test, on THROWAWAY
// restaurants only ("vitest-run-..." names). Napoli and Olive 'n Spice are never touched.
// Needs migrations 0039 to 0042 (0042 = per-IP limit 15 per 10 minutes).

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */

const ALL_DAY = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [{ open: "00:00", close: "00:00" }]]));
const slugOf = (s: string) => `${RUN_MARKER}-e2e${s}`;
let A = "", B = "";
let karahi = "", naan = "", bItem = "";
let t1 = "", t2 = "", t3 = "";
const tables: string[] = [];
const ck: Record<string, string> = {};
const ckB: Record<string, string> = {};

let counter = 0;
const newIp = () => `10.${100 + (counter % 50)}.${(counter++ >> 4) & 255}.${Math.floor(Math.random() * 250) + 1}`;
const newPhone = () => `0303${String(4000000 + counter++ * 17 + Math.floor(Math.random() * 9)).slice(-7)}`;
const key = () => `e2e-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Route = (r: Request) => Promise<Response>;
async function call(route: Route, body: Record<string, unknown> | null, cookie: string | null, url: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body === null ? { headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const res = await route(new Request(url, init));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const INBOX = "http://localhost/api/staff/online-orders";
const accept = (id: string, cookie: string, extra: Record<string, unknown> = {}) => call(inboxPost, { action: "accept", id, ...extra }, cookie, INBOX);
const reject = (id: string, cookie: string, extra: Record<string, unknown> = {}) => call(inboxPost, { action: "reject", id, reason: "fake_order", ...extra }, cookie, INBOX);
const inbox = (cookie: string | null, q = "") => call(inboxGet, null, cookie, `${INBOX}${q}`);
const pay = (orderId: string, cookie: string, amount: number, k = key()) =>
  call(payRoute, { order_id: orderId, method: "cash", amount, idempotency_key: k }, cookie, "http://localhost/api/staff/record-payment");
const saveOnline = (values: Record<string, unknown>, cookie: string) => call(settingsRoute, { section: "online", values }, cookie, "http://localhost/api/staff/settings");
const saveEvents = (on: boolean, cookie: string) =>
  call(settingsRoute, { section: "events", values: { online_event_enquiries_enabled: on } }, cookie, "http://localhost/api/staff/settings");
const ONLINE_ALL = { online_ordering_enabled: true, online_dine_in_enabled: true, online_pickup_enabled: true, online_delivery_enabled: true, online_min_order: 0 };

async function sendOrder(slug: string, over: Record<string, unknown> = {}, ip = newIp()) {
  const body = {
    slug,
    items: [{ menu_item_id: karahi, quantity: 1 }],
    order_type: "pickup",
    customer_name: "Sara Ahmed",
    customer_phone: newPhone(),
    notes: RUN_MARKER,
    idempotency_key: key(),
    ...over,
  };
  const res = await publicOrder(
    new Request("http://localhost/api/public/orders", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, any>, body };
}
/** A website order that must be taken; returns the online_orders row. */
async function place(slug: string, over: Record<string, unknown> = {}, ip = newIp()) {
  const r = await sendOrder(slug, over, ip);
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  const row = await db.from("online_orders").select("*").eq("idempotency_key", r.body.idempotency_key).single();
  if (row.error) throw row.error;
  return row.data as Record<string, any>;
}

const onlineRow = async (id: string) => (await db.from("online_orders").select("*").eq("id", id).single()).data as Record<string, any>;
const orderRow = async (id: string) =>
  (await db.from("orders").select("*, order_items ( item_name, quantity, line_total )").eq("id", id).single()).data as Record<string, any>;
const ordersFor = async (w: string) => (await db.from("orders").select("id").eq("online_order_number", w)).data ?? [];
const today = async (cookie = ck.owner) => (await call(reportsRoute, null, cookie, "http://localhost/api/staff/reports?range=today")).json.report.kpis.current;
const shiftTotals = async (cookie = ck.manager) => (await call(shiftsGet, null, cookie, "http://localhost/api/staff/shifts")).json.totals;

/** Reports count orders up to the server's "now"; the database clock can run ahead of this machine's. */
async function settle(orderId: string) {
  const created = new Date((await orderRow(orderId)).created_at).getTime();
  while (Date.now() <= created + 50) await sleep(100);
}

async function makeRestaurant(s: string, patch: Record<string, unknown> = {}) {
  const r = await db
    .from("restaurants")
    .insert({
      name: `${RUN_MARKER}-e2e${s}`,
      public_slug: slugOf(s),
      opening_hours: ALL_DAY,
      timezone: "Europe/London",
      currency: "GBP",
      delivery_mode: "area_list",
      delivery_fee: 2.5,
      tax_rate_percent: 0,
      service_charge_percent: 10,
      service_charge_applies_to: "dine_in",
      max_discount_percent: 50,
      online_ordering_enabled: true,
      online_dine_in_enabled: true,
      online_pickup_enabled: true,
      online_delivery_enabled: true,
      online_min_order: 0,
      online_event_enquiries_enabled: true,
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
  const m = await db
    .from("menu_items")
    .insert([
      { restaurant_id: A, name: "E2E Karahi", base_price: 12.5, is_available: true },
      { restaurant_id: A, name: "E2E Naan", base_price: 1.5, is_available: true },
      { restaurant_id: B, name: "E2E B Karahi", base_price: 9, is_available: true },
    ])
    .select("id, name");
  if (m.error) throw m.error;
  const idOf = (n: string) => m.data.find((x) => x.name === n)!.id as string;
  karahi = idOf("E2E Karahi");
  naan = idOf("E2E Naan");
  bItem = idOf("E2E B Karahi");
  // 3 named tables for the journeys + 8 more for the parallel test.
  const rows = Array.from({ length: 11 }, (_, i) => ({ restaurant_id: A, table_number: `${RUN_MARKER}-E${i + 1}`, seats: 4, is_active: true }));
  const t = await db.from("restaurant_tables").insert(rows).select("id, table_number");
  if (t.error) throw t.error;
  const ids = rows.map((r) => t.data.find((x) => x.table_number === r.table_number)!.id as string);
  [t1, t2, t3] = ids;
  tables.push(...ids.slice(3));
  const tb = await db.from("restaurant_tables").insert({ restaurant_id: B, table_number: `${RUN_MARKER}-EB1`, seats: 4, is_active: true });
  if (tb.error) throw tb.error;
  const areas = await db.from("delivery_areas").insert({ restaurant_id: A, label: "Satellite Town", fee_override: 1.5, is_active: true });
  if (areas.error) throw areas.error;
  for (const role of ["owner", "manager", "staff"] as const) {
    ck[role] = await staffCookie(A, role);
    ckB[role] = await staffCookie(B, role);
  }
  const open = await call(shiftsPost, { action: "open", opening_float: 0 }, ck.staff, "http://localhost/api/staff/shifts");
  expect(open.status, JSON.stringify(open.json)).toBe(201);
  const openB = await call(shiftsPost, { action: "open", opening_float: 0 }, ckB.staff, "http://localhost/api/staff/shifts");
  expect(openB.status, JSON.stringify(openB.json)).toBe(201);
});

afterAll(async () => {
  for (const rid of [A, B]) {
    if (!rid) continue;
    await db.from("orders").delete().eq("restaurant_id", rid); // items, payments, events go with them
    await db.from("settings_audit").delete().eq("restaurant_id", rid);
    await db.from("restaurants").delete().eq("id", rid); // online orders, enquiries, tables, sessions, shifts go with it
  }
});

describe("journey: dine-in, pickup, delivery (pending -> Accept -> KOT -> cash -> shift -> reports, once)", () => {
  it("dine-in: nothing exists while pending; Accept opens the table; KOT and bill carry the W number; paid once", async () => {
    const r0 = await today();
    const s0 = await shiftTotals();
    const o = await place(slugOf("a"), { order_type: "dine_in", table: t1, items: [{ menu_item_id: karahi, quantity: 2 }, { menu_item_id: naan, quantity: 1 }] });
    expect(o.order_number).toMatch(/^W-\d{4}$/);
    expect(Number(o.total)).toBe(29.15); // 26.50 + 10% service charge
    // Pending: not in reports, not on the board, no order row, no table session.
    expect(await today()).toEqual(r0);
    expect((await loadBoardOrders(A, "owner")).some((b) => b.online_order_number === o.order_number)).toBe(false);
    expect(await ordersFor(o.order_number)).toHaveLength(0);
    expect((await db.from("table_sessions").select("id").eq("table_id", t1).is("cleared_at", null)).data).toHaveLength(0);

    const acc = await accept(o.id, ck.staff);
    expect(acc.status).toBe(201);
    const order = await orderRow(acc.json.order_id);
    expect(order).toMatchObject({ restaurant_id: A, source: "website", online_order_number: o.order_number, status: "new", payment_status: "unpaid" });
    expect(order.table_session_id).toBeTruthy();
    expect(Number(order.total)).toBe(29.15);

    // The kitchen ticket and the bill both carry the W number (and the kitchen ticket still has no price).
    expect(acc.json.kot_href).toBe(`/dashboard/print/kot/${order.id}`);
    const printed = await loadPrintData(order.id, A);
    expect(printed).not.toBeNull();
    const kot = buildKot(printed!);
    expect(kot.onlineNumber).toBe(o.order_number);
    expect(kot.lines.map((l) => `${l.quantity}x ${l.name}`)).toEqual(["2x E2E Karahi", "1x E2E Naan"]);
    expect(JSON.stringify(kot)).not.toMatch(/12\.5|29\.15/);
    expect(buildReceipt(printed!).onlineNumber).toBe(o.order_number);
    // Another restaurant cannot print it.
    expect(await loadPrintData(order.id, B)).toBeNull();

    // On the board.
    expect((await loadBoardOrders(A, "staff")).find((b) => b.id === order.id)).toMatchObject({ online_order_number: o.order_number, source: "website" });

    // Cash payment: a repeat of the same key does not pay twice.
    const k = key();
    expect((await pay(order.id, ck.staff, 29.15, k)).status).toBe(201);
    await pay(order.id, ck.staff, 29.15, k);
    expect((await db.from("order_payments").select("amount").eq("order_id", order.id)).data).toHaveLength(1);
    expect((await pay(order.id, ck.staff, 5)).status).toBeGreaterThanOrEqual(400); // overpayment refused
    const paid = await orderRow(order.id);
    expect(paid).toMatchObject({ payment_status: "paid" });
    expect(Number(paid.paid_amount)).toBe(29.15);

    await settle(order.id);
    const r1 = await today();
    expect(r1.orders).toBe(r0.orders + 1);
    expect(r1.salesPence).toBe(r0.salesPence + 2915);
    const s1 = await shiftTotals();
    expect(Number(s1.cash_payments) - Number(s0.cash_payments)).toBeCloseTo(29.15, 2);
    const row = await db.from("order_payments").select("shift_id").eq("order_id", order.id).single();
    expect(row.data!.shift_id).toBeTruthy();
    // Accepting again changes nothing.
    expect((await accept(o.id, ck.owner)).status).toBe(409);
    expect(await ordersFor(o.order_number)).toHaveLength(1);
    expect((await today()).orders).toBe(r1.orders);
  });

  it("pickup: shows in the queue, KOT, cash, completed; counted once", async () => {
    const r0 = await today();
    const s0 = await shiftTotals();
    const o = await place(slugOf("a"), { items: [{ menu_item_id: karahi, quantity: 2 }] });
    expect(Number(o.total)).toBe(25);
    const acc = await accept(o.id, ck.manager);
    expect(acc.status).toBe(201);
    const order = await orderRow(acc.json.order_id);
    expect(order).toMatchObject({ fulfilment_type: "pickup", table_session_id: null, online_order_number: o.order_number });
    expect(buildKot((await loadPrintData(order.id, A))!).onlineNumber).toBe(o.order_number);
    expect((await loadBoardOrders(A, "staff")).find((b) => b.id === order.id)?.status).toBe("new");
    for (const status of ["preparing", "ready", "completed"]) {
      expect((await call(statusRoute, { order_id: order.id, status }, ck.staff, "http://localhost/api/staff/update-order-status")).status).toBe(200);
    }
    expect((await pay(order.id, ck.staff, 25)).status).toBe(201);
    await settle(order.id);
    const r1 = await today();
    expect(r1.orders).toBe(r0.orders + 1);
    expect(r1.salesPence).toBe(r0.salesPence + 2500);
    expect(Number((await shiftTotals()).cash_payments) - Number(s0.cash_payments)).toBeCloseTo(25, 2);
  });

  it("delivery: area fee on the bill, KOT without the address, cash, counted once", async () => {
    const r0 = await today();
    const o = await place(slugOf("a"), {
      order_type: "delivery",
      delivery_address: "12 Test Street, Satellite Town",
      delivery_area: "Satellite Town",
      items: [{ menu_item_id: naan, quantity: 2 }],
    });
    expect(Number(o.total)).toBe(4.5); // 3.00 + 1.50 area fee
    const acc = await accept(o.id, ck.staff);
    expect(acc.status).toBe(201);
    const order = await orderRow(acc.json.order_id);
    expect(order).toMatchObject({ fulfilment_type: "delivery", online_order_number: o.order_number });
    expect(Number(order.delivery_fee)).toBe(1.5);
    const printed = (await loadPrintData(order.id, A))!;
    expect(buildReceipt(printed).onlineNumber).toBe(o.order_number);
    expect(JSON.stringify(buildKot(printed))).not.toContain("Test Street");
    expect((await pay(order.id, ck.staff, 4.5)).status).toBe(201);
    await settle(order.id);
    const r1 = await today();
    expect(r1.orders).toBe(r0.orders + 1);
    expect(r1.salesPence).toBe(r0.salesPence + 450);
  });
});

describe("Reject and Expire leave reports and the shift alone", () => {
  it("a rejected and an expired order change nothing in reports, shift totals or the board", async () => {
    const r0 = await today();
    const s0 = await shiftTotals();
    const board0 = (await loadBoardOrders(A, "owner")).length;
    const rejected = await place(slugOf("a"));
    const expired = await place(slugOf("a"));
    expect((await reject(rejected.id, ck.staff)).status).toBe(200);
    await db.from("online_orders").update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", expired.id);
    const list = await inbox(ck.staff);
    expect(list.json.closed.map((x: any) => x.id)).toEqual(expect.arrayContaining([rejected.id, expired.id]));
    expect((await onlineRow(expired.id)).status).toBe("expired");
    expect((await accept(expired.id, ck.staff)).status).toBe(409);
    expect(await ordersFor(rejected.order_number)).toHaveLength(0);
    expect(await ordersFor(expired.order_number)).toHaveLength(0);
    await sleep(300);
    expect(await today()).toEqual(r0);
    expect(await shiftTotals()).toEqual(s0);
    expect((await loadBoardOrders(A, "owner")).length).toBe(board0);
  });
});

describe("two online orders for one table (busy table)", () => {
  it("the second needs a choice; adding to the bill gives ONE order, one KOT addition, counted once", async () => {
    const r0 = await today();
    const first = await place(slugOf("a"), { order_type: "dine_in", table: t2, items: [{ menu_item_id: karahi, quantity: 1 }] });
    const second = await place(slugOf("a"), { order_type: "dine_in", table: t2, items: [{ menu_item_id: naan, quantity: 2 }] });
    const a1 = await accept(first.id, ck.staff);
    expect(a1.status).toBe(201);
    const plain = await accept(second.id, ck.staff);
    expect(plain.status).toBe(409);
    expect(plain.json.code).toBe("table_busy");
    expect(await ordersFor(second.order_number)).toHaveLength(0);
    expect((await onlineRow(second.id)).status).toBe("pending_approval"); // still waiting, not lost

    const a2 = await accept(second.id, ck.staff, { add_to_order_id: a1.json.order_id });
    expect(a2.status).toBe(201);
    expect(a2.json.mode).toBe("added_to_bill");
    expect(a2.json.kot_href).toContain(`/dashboard/print/kot/${a1.json.order_id}`);
    const order = await orderRow(a1.json.order_id);
    expect(order.order_items).toHaveLength(2);
    expect(Number(order.total)).toBe(17.05); // 12.50 + 3.00 = 15.50 + 10% service
    // Pay the whole running bill once.
    expect((await pay(order.id, ck.staff, 17.05)).status).toBe(201);
    await settle(order.id);
    const r1 = await today();
    expect(r1.orders).toBe(r0.orders + 1); // two web orders, ONE bill
    expect(r1.salesPence).toBe(r0.salesPence + 1705);
  });
});

describe("no mix-up between two restaurants", () => {
  it("each restaurant sees, accepts, prints and is paid only for its own online orders", async () => {
    const aBefore = await today(ck.owner);
    const aShift = await shiftTotals(ck.manager);
    const bBefore = await today(ckB.owner);
    const mineB = await place(slugOf("b"), { items: [{ menu_item_id: bItem, quantity: 1 }] });
    const mineA = await place(slugOf("a"));
    // The slug decides the restaurant; a body naming the other one's item is refused.
    expect((await sendOrder(slugOf("a"), { items: [{ menu_item_id: bItem, quantity: 1 }] })).status).toBe(400);
    expect((await sendOrder(slugOf("b"), { items: [{ menu_item_id: karahi, quantity: 1 }] })).status).toBe(400);
    expect(mineB.restaurant_id).toBe(B);
    expect(mineA.restaurant_id).toBe(A);

    const listA = await inbox(ck.staff);
    const idsA = [...listA.json.pending, ...listA.json.accepted, ...listA.json.closed].map((x: any) => x.id);
    expect(idsA).toContain(mineA.id);
    expect(idsA).not.toContain(mineB.id);
    expect((await accept(mineB.id, ck.owner)).status).toBe(404);
    expect((await reject(mineB.id, ck.owner)).status).toBe(404);
    expect((await accept(mineA.id, ckB.owner)).status).toBe(404);
    expect((await onlineRow(mineB.id)).status).toBe("pending_approval");

    const accB = await accept(mineB.id, ckB.staff);
    expect(accB.status).toBe(201);
    expect((await orderRow(accB.json.order_id)).restaurant_id).toBe(B);
    // A's login cannot pay, print or move B's order.
    expect((await pay(accB.json.order_id, ck.owner, 9)).status).toBe(404);
    expect((await call(statusRoute, { order_id: accB.json.order_id, status: "ready" }, ck.owner, "http://localhost/api/staff/update-order-status")).status).toBe(404);
    expect(await loadPrintData(accB.json.order_id, A)).toBeNull();
    expect((await pay(accB.json.order_id, ckB.staff, 9)).status).toBe(201);
    await settle(accB.json.order_id);

    // B's journey moved B's reports and shift, never A's.
    expect(await today(ck.owner)).toEqual(aBefore);
    expect(await shiftTotals(ck.manager)).toEqual(aShift);
    const bAfter = await today(ckB.owner);
    expect(bAfter.orders).toBe(bBefore.orders + 1);
    expect(bAfter.salesPence).toBe(bBefore.salesPence + 900);
    expect((await loadBoardOrders(A, "owner")).some((b) => b.id === accB.json.order_id)).toBe(false);
    await reject(mineA.id, ck.staff);
  });
});

describe("event enquiry: website form -> POS tab -> Contacted -> Confirm", () => {
  const TZ = "Europe/London";
  const sendEvent = async (slug: string, ip = newIp()) => {
    const body = {
      slug,
      name: "Ayesha Khan",
      phone: newPhone(),
      event_type: "Birthday",
      event_date: addDays(todayIn(TZ), 30),
      guests: 40,
      message: RUN_MARKER,
      idempotency_key: key(),
    };
    const res = await publicEvent(
      new Request("http://localhost/api/public/event-enquiries", {
        method: "POST",
        headers: { "content-type": "application/json", host: "localhost", "x-forwarded-for": ip },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, json: (await res.json()) as Record<string, any>, body };
  };
  const EVENTS = "http://localhost/api/staff/event-enquiries";

  it("the enquiry appears for staff as New, staff mark it Contacted, the manager confirms it", async () => {
    const before = (await call(eventsGet, null, ck.staff, `${EVENTS}?view=summary`)).json;
    const r = await sendEvent(slugOf("a"));
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    const saved = (await db.from("event_enquiries").select("*").eq("idempotency_key", r.body.idempotency_key).single()).data as Record<string, any>;
    expect(saved).toMatchObject({ restaurant_id: A, status: "new" });
    const summary = (await call(eventsGet, null, ck.staff, `${EVENTS}?view=summary`)).json;
    expect(summary.pending).toBe((before.pending ?? 0) + 1);
    const shown = (await call(eventsGet, null, ck.staff, EVENTS)).json.enquiries.find((x: any) => x.id === saved.id);
    expect(shown).toBeTruthy();
    expect((await call(eventsPost, { id: saved.id, action: "contacted", note: "Called" }, ck.staff, EVENTS)).status).toBe(200);
    expect((await call(eventsPost, { id: saved.id, action: "confirm" }, ck.staff, EVENTS)).status).toBe(403); // staff cannot confirm
    expect((await call(eventsPost, { id: saved.id, action: "confirm", note: "Deposit paid" }, ck.manager, EVENTS)).status).toBe(200);
    expect((await db.from("event_enquiries").select("status").eq("id", saved.id).single()).data!.status).toBe("confirmed");
    // Another restaurant never sees it and cannot touch it.
    const listB = (await call(eventsGet, null, ckB.owner, EVENTS)).json.enquiries.map((x: any) => x.id);
    expect(listB).not.toContain(saved.id);
    expect((await call(eventsPost, { id: saved.id, action: "cancel" }, ckB.owner, EVENTS)).status).toBe(404);
  });
});

describe("emergency off", () => {
  it("master switch OFF: website shows ordering off, the API takes no new order, pending orders stay and can be handled", async () => {
    const pendingAccept = await place(slugOf("a"));
    const pendingReject = await place(slugOf("a"), { order_type: "dine_in", table: t3 });
    const off = await saveOnline({ ...ONLINE_ALL, online_ordering_enabled: false }, ck.owner);
    expect(off.status, JSON.stringify(off.json)).toBe(200);

    // The website asks the server: checkout and cart buttons are driven by this answer.
    const opts = await optionsGet(new Request(`http://localhost/api/public/order-options?slug=${slugOf("a")}`, { headers: { host: "localhost" } }));
    expect((await opts.json()) as any).toMatchObject({ success: true, enabled: false });
    // New orders: refused, and nothing is saved.
    const refused = await sendOrder(slugOf("a"));
    expect(refused.status).toBe(403);
    expect((await db.from("online_orders").select("id").eq("idempotency_key", refused.body.idempotency_key)).data).toHaveLength(0);
    // A retry of an order already taken before the switch is not a new order either: still refused (fail closed).
    expect((await sendOrder(slugOf("a"), { idempotency_key: pendingAccept.idempotency_key, customer_phone: pendingAccept.customer_phone })).status).toBe(403);

    // The inbox still lists the old pending orders, says the feature is off, and staff can finish them.
    const list = await inbox(ck.staff);
    expect(list.status).toBe(200);
    const pendingIds = list.json.pending.map((x: any) => x.id);
    expect(pendingIds).toEqual(expect.arrayContaining([pendingAccept.id, pendingReject.id]));
    expect((await inbox(ck.staff, "?view=summary")).json.enabled).toBe(false);
    const acc = await accept(pendingAccept.id, ck.staff);
    expect(acc.status).toBe(201);
    expect((await reject(pendingReject.id, ck.manager)).status).toBe(200);

    // The rest of the POS is not stopped by the switch.
    const seated = await call(seatTable, { table_id: tables[0], party_size: 2 }, ck.staff, "http://localhost/api/staff/seat-table");
    expect(seated.status, JSON.stringify(seated.json)).toBeLessThan(300);
    const sessionId = seated.json.table_session_id ?? seated.json.session_id ?? seated.json.session?.id;
    expect(sessionId, JSON.stringify(seated.json)).toBeTruthy();
    const manual = await call(
      manualOrder,
      { order_type: "dine_in", table_session_id: sessionId, items: [{ menu_item_id: naan, quantity: 1 }] },
      ck.staff,
      "http://localhost/api/staff/manual-order",
    );
    expect(manual.status, JSON.stringify(manual.json)).toBeLessThan(300);
    const takeaway = await call(manualOrder, { order_type: "takeaway", items: [{ menu_item_id: karahi, quantity: 1 }] }, ck.staff, "http://localhost/api/staff/manual-order");
    expect(takeaway.status, JSON.stringify(takeaway.json)).toBeLessThan(300);
    expect((await pay(acc.json.order_id, ck.staff, 12.5)).status).toBe(201);
    expect((await call(statusRoute, { order_id: acc.json.order_id, status: "ready" }, ck.staff, "http://localhost/api/staff/update-order-status")).status).toBe(200);
    expect((await shiftTotals()).cash_payments).toBeDefined();

    // Event enquiries have their OWN switch: still on while ordering is off.
    expect((await sendEvent2()).status).toBe(201);

    // Switch ON again: orders flow.
    expect((await saveOnline(ONLINE_ALL, ck.owner)).status).toBe(200);
    expect((await sendOrder(slugOf("a"))).status).toBe(201);
  });

  it("event switch OFF stops event enquiries only; online ordering keeps working", async () => {
    expect((await saveEvents(false, ck.manager)).status).toBe(403); // owner only
    expect((await saveEvents(false, ck.owner)).status).toBe(200);
    expect((await sendEvent2()).status).toBe(403);
    expect((await sendOrder(slugOf("a"))).status).toBe(201);
    expect((await call(eventsGet, null, ck.staff, "http://localhost/api/staff/event-enquiries")).status).toBe(200); // old enquiries stay visible
    expect((await saveEvents(true, ck.owner)).status).toBe(200);
    expect((await sendEvent2()).status).toBe(201);
  });

  it("emergency off is for this restaurant only", async () => {
    expect((await saveOnline({ ...ONLINE_ALL, online_ordering_enabled: false }, ck.owner)).status).toBe(200);
    expect((await sendOrder(slugOf("b"), { items: [{ menu_item_id: bItem, quantity: 1 }] })).status).toBe(201);
    expect((await saveOnline(ONLINE_ALL, ck.owner)).status).toBe(200);
  });

  it("only the owner can flip the master switch", async () => {
    for (const c of [ck.manager, ck.staff]) expect((await saveOnline({ ...ONLINE_ALL, online_ordering_enabled: false }, c)).status).toBe(403);
    expect((await db.from("restaurants").select("online_ordering_enabled").eq("id", A).single()).data!.online_ordering_enabled).toBe(true);
  });

  async function sendEvent2() {
    const res = await publicEvent(
      new Request("http://localhost/api/public/event-enquiries", {
        method: "POST",
        headers: { "content-type": "application/json", host: "localhost", "x-forwarded-for": newIp() },
        body: JSON.stringify({
          slug: slugOf("a"),
          name: "Bilal Ahmed",
          phone: newPhone(),
          event_type: "Birthday",
          event_date: addDays(todayIn("Europe/London"), 20),
          guests: 30,
          message: RUN_MARKER,
          idempotency_key: key(),
        }),
      }),
    );
    return { status: res.status };
  }
});

describe("strength (light)", () => {
  it("20 orders one after another: 20 different W numbers, all accepted into 20 different POS orders, nothing doubled", async () => {
    const rows: Record<string, any>[] = [];
    for (let i = 0; i < 20; i++) rows.push(await place(slugOf("a"), { items: [{ menu_item_id: naan, quantity: (i % 3) + 1 }] }));
    expect(new Set(rows.map((r) => r.order_number)).size).toBe(20);
    expect(new Set(rows.map((r) => r.idempotency_key)).size).toBe(20);
    const accepted: any[] = [];
    for (const r of rows) {
      const a = await accept(r.id, ck.staff);
      expect(a.status, JSON.stringify(a.json)).toBe(201);
      accepted.push(a.json);
    }
    expect(new Set(accepted.map((a) => a.order_id)).size).toBe(20);
    expect(new Set(accepted.map((a) => a.order_number)).size).toBe(20);
    for (const r of rows) expect(await ordersFor(r.order_number)).toHaveLength(1);
  });

  it("5 orders at the same moment: 5 different numbers; same key tapped twice at once = one order", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => sendOrder(slugOf("a"))));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const nums = results.map((r) => r.json.order_number);
    expect(new Set(nums).size).toBe(5);

    const k = key();
    const phone = newPhone();
    const ip = newIp();
    const [x, y] = await Promise.all([sendOrder(slugOf("a"), { idempotency_key: k, customer_phone: phone }, ip), sendOrder(slugOf("a"), { idempotency_key: k, customer_phone: phone }, ip)]);
    expect(x.json.order_number).toBe(y.json.order_number);
    expect((await db.from("online_orders").select("id").eq("idempotency_key", k)).data).toHaveLength(1);
  });

  it("5 Accepts at the same moment onto 5 tables: 5 orders, no lock trouble, different A- numbers", async () => {
    const rows = await Promise.all(tables.slice(1, 6).map((t) => place(slugOf("a"), { order_type: "dine_in", table: t })));
    const out = await Promise.all(rows.map((r, i) => accept(r.id, [ck.staff, ck.manager, ck.owner][i % 3])));
    expect(out.map((o) => o.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(out.map((o) => o.json.order_number)).size).toBe(5);
    expect(new Set(out.map((o) => o.json.order_id)).size).toBe(5);
  });

  it("one shared IP (restaurant wifi): 10 real customers all get through, and the limit still stops a flood", async () => {
    const ip = newIp();
    for (let i = 0; i < 10; i++) {
      const r = await sendOrder(slugOf("a"), {}, ip);
      expect(r.status, `order ${i + 1}: ${JSON.stringify(r.json)}`).toBe(201);
    }
    for (let i = 10; i < 15; i++) expect((await sendOrder(slugOf("a"), {}, ip)).status).toBe(201);
    const flood = await sendOrder(slugOf("a"), {}, ip);
    expect(flood.status).toBe(429);
    expect((await db.from("online_orders").select("id").eq("idempotency_key", flood.body.idempotency_key)).data).toHaveLength(0);
    // Somebody else on another connection is not affected.
    expect((await sendOrder(slugOf("a"))).status).toBe(201);
  });
});
