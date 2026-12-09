import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as publicOrder } from "@/app/api/public/orders/route";
import { GET as inboxGet, POST as inboxPost } from "@/app/api/staff/online-orders/route";
import { GET as reportsRoute } from "@/app/api/staff/reports/route";
import { GET as shiftsGet, POST as shiftsPost } from "@/app/api/staff/shifts/route";
import { POST as payRoute } from "@/app/api/staff/record-payment/route";
import { POST as settingsRoute } from "@/app/api/staff/settings/route";
import { loadBoardOrders } from "@/lib/orders-board";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// D2: the POS inbox for website orders, on THROWAWAY restaurants only ("vitest-run-..." names).
// Needs migrations 0039 and 0040. Napoli and Olive 'n Spice are never touched.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */

const ALL_DAY = Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [{ open: "00:00", close: "00:00" }]]));
const slugOf = (s: string) => `${RUN_MARKER}-d2${s}`;
let A = "", B = "";
let karahi = "", naan = "", bItem = "";
let t1 = "", t2 = "", t3 = "";
const tableNo = (n: string) => `${RUN_MARKER}-D${n}`;
const ck: Record<string, string> = {};
const staffId: Record<string, string> = {};

let counter = 0;
const newIp = () => `10.${200 + (counter % 50)}.${(counter++ >> 4) & 255}.${Math.floor(Math.random() * 250) + 1}`;
const newPhone = () => `0301${String(2000000 + counter++ * 11 + Math.floor(Math.random() * 7)).slice(-7)}`;
const key = () => `d2-${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

type Route = (r: Request) => Promise<Response>;
async function call(route: Route, body: Record<string, unknown> | null, cookie: string | null, url = "http://localhost/api/staff/online-orders") {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body === null ? { headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const res = await route(new Request(url, init));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

/** A real website order through the D1 public API; returns the online_orders row. */
async function place(slug: string, over: Record<string, unknown> = {}) {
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
      headers: { "content-type": "application/json", host: "localhost", "x-forwarded-for": newIp() },
      body: JSON.stringify(body),
    }),
  );
  const json = (await res.json()) as Record<string, any>;
  expect(res.status, JSON.stringify(json)).toBe(201);
  const row = await db.from("online_orders").select("*").eq("idempotency_key", body.idempotency_key).single();
  if (row.error) throw row.error;
  return row.data as Record<string, any>;
}

const accept = (id: string, cookie: string, extra: Record<string, unknown> = {}) => call(inboxPost, { action: "accept", id, ...extra }, cookie);
const reject = (id: string, cookie: string, extra: Record<string, unknown> = {}) => call(inboxPost, { action: "reject", id, ...extra }, cookie);
const inbox = (cookie: string | null, q = "") => call(inboxGet, null, cookie, `http://localhost/api/staff/online-orders${q}`);
const onlineRow = async (id: string) => (await db.from("online_orders").select("*").eq("id", id).single()).data as Record<string, any>;
const orderRow = async (id: string) =>
  (await db.from("orders").select("*, order_items ( item_name, quantity, line_total )").eq("id", id).single()).data as Record<string, any>;
const ordersFor = async (w: string) => (await db.from("orders").select("id").eq("online_order_number", w)).data ?? [];

async function makeRestaurant(s: string) {
  const r = await db
    .from("restaurants")
    .insert({
      name: `${RUN_MARKER}-d2${s}`,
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
      { restaurant_id: A, name: "D2 Karahi", base_price: 12.5, is_available: true },
      { restaurant_id: A, name: "D2 Naan", base_price: 1.5, is_available: true },
      { restaurant_id: B, name: "D2 B Karahi", base_price: 9, is_available: true },
    ])
    .select("id, name");
  if (m.error) throw m.error;
  const idOf = (n: string) => m.data.find((x) => x.name === n)!.id as string;
  karahi = idOf("D2 Karahi");
  naan = idOf("D2 Naan");
  bItem = idOf("D2 B Karahi");
  const t = await db
    .from("restaurant_tables")
    .insert([
      { restaurant_id: A, table_number: tableNo("1"), seats: 4, is_active: true },
      { restaurant_id: A, table_number: tableNo("2"), seats: 4, is_active: true },
      { restaurant_id: A, table_number: tableNo("3"), seats: 4, is_active: true },
    ])
    .select("id, table_number");
  if (t.error) throw t.error;
  const tid = (n: string) => t.data.find((x) => x.table_number === tableNo(n))!.id as string;
  [t1, t2, t3] = [tid("1"), tid("2"), tid("3")];
  const areas = await db.from("delivery_areas").insert({ restaurant_id: A, label: "Satellite Town", fee_override: 1.5, is_active: true });
  if (areas.error) throw areas.error;
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
  ck.ownerB = await staffCookie(B, "owner");
  ck.staffB = await staffCookie(B, "staff");
  const accounts = await db.from("staff_accounts").select("id, role").eq("restaurant_id", A);
  for (const a of accounts.data ?? []) staffId[a.role] = a.id;
});

afterAll(async () => {
  for (const rid of [A, B]) {
    if (!rid) continue;
    await db.from("orders").delete().eq("restaurant_id", rid); // items, payments, events go with them
    await db.from("restaurants").delete().eq("id", rid); // online orders, tables, sessions, shifts go with it
  }
});

describe("inbox list and permissions", () => {
  it("every role of the restaurant can open it; no login = 401", async () => {
    const mine = await place(slugOf("a"));
    for (const role of ["owner", "manager", "staff"]) {
      const r = await inbox(ck[role]);
      expect(r.status).toBe(200);
      expect(r.json.pending.map((o: any) => o.order_number)).toContain(mine.order_number);
    }
    expect((await inbox(null)).status).toBe(401);
    const s = await inbox(ck.staff, "?view=summary");
    expect(s.status).toBe(200);
    expect(s.json.pending).toBeGreaterThanOrEqual(1);
    expect(s.json.enabled).toBe(true);
  });

  it("another restaurant's online order is never shown and cannot be touched", async () => {
    const other = await place(slugOf("b"), { items: [{ menu_item_id: bItem, quantity: 1 }] });
    const a = await inbox(ck.owner);
    const all = [...a.json.pending, ...a.json.accepted, ...a.json.closed].map((o: any) => o.id);
    expect(all).not.toContain(other.id);
    expect((await accept(other.id, ck.owner)).status).toBe(404);
    expect((await reject(other.id, ck.owner, { reason: "fake_order" })).status).toBe(404);
    // Body naming a different restaurant: 403.
    expect((await accept(other.id, ck.owner, { restaurant_id: B })).status).toBe(403);
    expect((await onlineRow(other.id)).status).toBe("pending_approval");
    // B sees its own.
    const b = await inbox(ck.staffB);
    expect(b.json.pending.map((o: any) => o.id)).toContain(other.id);
    expect(b.json.pending.map((o: any) => o.restaurant_id ?? null)).not.toContain(A);
  });

  it("cost never leaves the inbox", async () => {
    const r = await inbox(ck.owner);
    expect(JSON.stringify(r.json)).not.toMatch(/cost|profit/i);
  });
});

describe("reject", () => {
  it("needs a reason; 'other' needs a note; staff can reject; audit kept", async () => {
    const o = await place(slugOf("a"));
    expect((await reject(o.id, ck.staff)).status).toBe(400);
    expect((await reject(o.id, ck.staff, { reason: "bogus" })).status).toBe(400);
    expect((await reject(o.id, ck.staff, { reason: "other" })).status).toBe(400);
    expect((await reject(o.id, ck.staff, { reason: "other", note: "   " })).status).toBe(400);
    expect((await onlineRow(o.id)).status).toBe("pending_approval");

    const r = await reject(o.id, ck.staff, { reason: "other", note: "Customer ne cancel kiya" });
    expect(r.status).toBe(200);
    const row = await onlineRow(o.id);
    expect(row).toMatchObject({ status: "rejected", rejected_reason: "other", reject_note: "Customer ne cancel kiya", rejected_by: staffId.staff, order_id: null });
    expect(row.rejected_at).toBeTruthy();
    expect(await ordersFor(o.order_number)).toHaveLength(0);

    // Handled once: a second reject or an accept is refused and nothing is made.
    expect((await reject(o.id, ck.manager, { reason: "fake_order" })).json.code).toBe("already_handled");
    const acc = await accept(o.id, ck.owner);
    expect(acc.status).toBe(409);
    expect(acc.json.code).toBe("already_handled");
    expect(await ordersFor(o.order_number)).toHaveLength(0);

    const list = await inbox(ck.staff);
    const hit = list.json.closed.find((x: any) => x.id === o.id);
    expect(hit).toMatchObject({ status: "rejected", rejected_reason: "other", rejected_by_name: expect.stringContaining("staff") });
  });

  it("a listed reason without a note is fine", async () => {
    const o = await place(slugOf("a"));
    const r = await reject(o.id, ck.manager, { reason: "item_unavailable" });
    expect(r.status).toBe(200);
    expect(await onlineRow(o.id)).toMatchObject({ status: "rejected", rejected_reason: "item_unavailable", reject_note: null, rejected_by: staffId.manager });
  });
});

describe("accept", () => {
  it("pickup: a normal POS order with the customer's exact total and the W number; audit", async () => {
    const o = await place(slugOf("a"), { items: [{ menu_item_id: karahi, quantity: 2 }, { menu_item_id: naan, quantity: 1, notes: "extra crispy" }], notes: `${RUN_MARKER} no onions` });
    const r = await accept(o.id, ck.staff);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ success: true, mode: "new_order", online_order_number: o.order_number });
    expect(r.json.kot_href).toBe(`/dashboard/print/kot/${r.json.order_id}`);
    const order = await orderRow(r.json.order_id);
    expect(order).toMatchObject({
      restaurant_id: A,
      source: "website",
      fulfilment_type: "pickup",
      online_order_number: o.order_number,
      customer_name: "Sara Ahmed",
      customer_phone: o.customer_phone,
      payment_method: "cash",
      payment_status: "unpaid",
      table_session_id: null,
      status: "new",
      notes: `${RUN_MARKER} no onions`,
    });
    expect(Number(order.total)).toBe(Number(o.total));
    expect(Number(order.total)).toBe(26.5);
    expect(order.order_items).toHaveLength(2);
    expect(order.order_number).toBe(r.json.order_number);

    const row = await onlineRow(o.id);
    expect(row).toMatchObject({ status: "accepted", approved_by: staffId.staff, order_id: order.id });
    const ev = await db.from("order_events").select("event, staff_id, detail").eq("order_id", order.id).eq("event", "online_accepted").single();
    expect(ev.data).toMatchObject({ staff_id: staffId.staff, detail: expect.objectContaining({ online_order_number: o.order_number, mode: "new_order" }) });

    const list = await inbox(ck.manager);
    const hit = list.json.accepted.find((x: any) => x.id === o.id);
    expect(hit).toMatchObject({ pos_order_number: order.order_number, approved_by_name: expect.stringContaining("staff"), order_id: order.id });
    expect(list.json.pending.map((x: any) => x.id)).not.toContain(o.id);

    // The W number is on the board too.
    const board = await loadBoardOrders(A, "staff");
    expect(board.find((b) => b.id === order.id)).toMatchObject({ online_order_number: o.order_number, source: "website" });
  });

  it("two staff pressing Accept together make exactly ONE order", async () => {
    const o = await place(slugOf("a"));
    const results = await Promise.all([accept(o.id, ck.staff), accept(o.id, ck.manager), accept(o.id, ck.owner)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(r.json.code).toBe("already_handled");
    expect(await ordersFor(o.order_number)).toHaveLength(1);
    const row = await onlineRow(o.id);
    expect(row.status).toBe("accepted");
    expect(row.order_id).toBe(results.find((r) => r.status === 201)!.json.order_id);
  });

  it("delivery: fee and area kept, delivery order", async () => {
    const o = await place(slugOf("a"), { order_type: "delivery", delivery_address: "House 5, Street 2", delivery_area: "Satellite Town" });
    expect(Number(o.delivery_fee)).toBe(1.5);
    const r = await accept(o.id, ck.staff);
    expect(r.status).toBe(201);
    const order = await orderRow(r.json.order_id);
    expect(order).toMatchObject({ fulfilment_type: "delivery", source: "website", table_session_id: null });
    expect(Number(order.delivery_fee)).toBe(1.5);
    expect(Number(order.total)).toBe(14);
    expect(order.delivery_address).toContain("Satellite Town");
  });

  it("the customer's total stays even if the menu price changed; unavailable items need a warning first", async () => {
    const o = await place(slugOf("a"), { items: [{ menu_item_id: naan, quantity: 2 }] });
    expect(Number(o.total)).toBe(3);
    await db.from("menu_items").update({ base_price: 2.75, is_available: false }).eq("id", naan);
    try {
      const list = await inbox(ck.staff);
      expect(list.json.pending.find((x: any) => x.id === o.id).unavailable).toEqual(["D2 Naan"]);
      const first = await accept(o.id, ck.staff);
      expect(first.status).toBe(409);
      expect(first.json).toMatchObject({ code: "items_unavailable", items: ["D2 Naan"] });
      expect((await onlineRow(o.id)).status).toBe("pending_approval");
      const second = await accept(o.id, ck.staff, { acknowledge_unavailable: true });
      expect(second.status).toBe(201);
      const order = await orderRow(second.json.order_id);
      expect(Number(order.total)).toBe(3);
      expect(Number(order.order_items[0].line_total)).toBe(3);
    } finally {
      await db.from("menu_items").update({ base_price: 1.5, is_available: true }).eq("id", naan);
    }
  });
});

describe("dine-in", () => {
  let firstOrder = "";

  it("a free table: the order opens a bill on the customer's table", async () => {
    const o = await place(slugOf("a"), { order_type: "dine_in", table: t1 });
    expect(Number(o.total)).toBe(13.75); // 12.50 + 10% service
    const r = await accept(o.id, ck.staff);
    expect(r.status).toBe(201);
    const order = await orderRow(r.json.order_id);
    expect(order.table_session_id).toBeTruthy();
    expect(Number(order.total)).toBe(13.75);
    const session = await db.from("table_sessions").select("table_id, cleared_at, restaurant_id").eq("id", order.table_session_id).single();
    expect(session.data).toMatchObject({ table_id: t1, cleared_at: null, restaurant_id: A });
    firstOrder = order.id;
    const list = await inbox(ck.staff);
    expect(list.json.tables.find((t: any) => t.id === t1)).toMatchObject({ busy: true, open_orders: [expect.objectContaining({ id: order.id })] });
  });

  it("a busy table: staff must choose; add to the running bill (B4a2 path)", async () => {
    const o = await place(slugOf("a"), { order_type: "dine_in", table: t1, items: [{ menu_item_id: naan, quantity: 1 }] });
    const plain = await accept(o.id, ck.staff);
    expect(plain.status).toBe(409);
    expect(plain.json).toMatchObject({ code: "table_busy", table_id: t1 });
    expect((await onlineRow(o.id)).status).toBe("pending_approval");

    const before = await orderRow(firstOrder);
    const r = await accept(o.id, ck.staff, { add_to_order_id: firstOrder });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ mode: "added_to_bill", order_id: firstOrder, order_number: before.order_number });
    expect(r.json.kot_event_id).toBeTruthy();
    expect(r.json.kot_href).toContain(`/dashboard/print/kot/${firstOrder}`);
    const after = await orderRow(firstOrder);
    expect(after.order_items).toHaveLength(2);
    expect(Number(after.subtotal)).toBe(14);
    expect(Number(after.total)).toBe(15.4); // 14 + 10% service
    expect(after.online_order_number).toBe(before.online_order_number); // first W number kept
    expect(await onlineRow(o.id)).toMatchObject({ status: "accepted", order_id: firstOrder });
    const events = await db.from("order_events").select("event").eq("order_id", firstOrder);
    expect(events.data!.map((e) => e.event)).toEqual(expect.arrayContaining(["items_added", "online_accepted"]));
  });

  it("a busy table: or open on another free table", async () => {
    const o = await place(slugOf("a"), { order_type: "dine_in", table: t1 });
    const r = await accept(o.id, ck.manager, { table_id: t2 });
    expect(r.status).toBe(201);
    const order = await orderRow(r.json.order_id);
    const session = await db.from("table_sessions").select("table_id").eq("id", order.table_session_id).single();
    expect(session.data!.table_id).toBe(t2);
  });

  it("adding to a paid bill is refused and nothing changes", async () => {
    const o = await place(slugOf("a"), { order_type: "dine_in", table: t3 });
    const r = await accept(o.id, ck.staff);
    expect(r.status).toBe(201);
    const pay = await call(payRoute, { order_id: r.json.order_id, method: "cash", amount: 13.75, idempotency_key: key() }, ck.staff, "http://localhost/api/staff/record-payment");
    expect(pay.status).toBe(201);
    const next = await place(slugOf("a"), { order_type: "dine_in", table: t3 });
    const add = await accept(next.id, ck.staff, { add_to_order_id: r.json.order_id });
    expect(add.status).toBe(409);
    expect(add.json.code).toBe("already_paid");
    expect((await onlineRow(next.id)).status).toBe("pending_approval");
    expect(await ordersFor(next.order_number)).toHaveLength(0);
    // Adding to a pickup order is refused too.
    const pickup = await place(slugOf("a"));
    expect((await accept(pickup.id, ck.staff, { add_to_order_id: r.json.order_id })).status).toBe(400);
  });
});

describe("reports, board and shift", () => {
  const today = async () => (await call(reportsRoute, null, ck.owner, "http://localhost/api/staff/reports?range=today")).json.report.kpis.current;

  it("a pending order is nowhere; once accepted it counts like any order", async () => {
    const before = await today();
    const o = await place(slugOf("a"), { items: [{ menu_item_id: karahi, quantity: 4 }] });
    expect(Number(o.total)).toBe(50);
    // Pending: not in reports, not on the board, no table, no order row.
    expect(await today()).toEqual(before);
    expect((await loadBoardOrders(A, "owner")).some((b) => b.online_order_number === o.order_number)).toBe(false);
    expect(await ordersFor(o.order_number)).toHaveLength(0);

    const open = await call(shiftsPost, { action: "open", opening_float: 0 }, ck.staff, "http://localhost/api/staff/shifts");
    expect(open.status).toBe(201);
    const r = await accept(o.id, ck.staff);
    expect(r.status).toBe(201);
    // Reports count orders created up to the server's "now"; the database clock can be a second
    // ahead of this machine's, so wait until our clock has passed the order's created_at.
    const created = new Date((await orderRow(r.json.order_id)).created_at).getTime();
    while (Date.now() <= created + 50) await new Promise((res) => setTimeout(res, 100));
    const after = await today();
    expect(after.orders).toBe(before.orders + 1);
    expect(after.salesPence).toBe(before.salesPence + 5000);

    const pay = await call(payRoute, { order_id: r.json.order_id, method: "cash", amount: 50, idempotency_key: key() }, ck.staff, "http://localhost/api/staff/record-payment");
    expect(pay.status).toBe(201);
    const shift = await call(shiftsGet, null, ck.manager, "http://localhost/api/staff/shifts");
    expect(Number(shift.json.totals.cash_payments)).toBe(50);
    const row = await db.from("order_payments").select("shift_id").eq("order_id", r.json.order_id).single();
    expect(row.data!.shift_id).toBe(open.json.shift_id);
  });
});

describe("expired", () => {
  it("an unanswered order moves to the Rejected/Expired tab and cannot be accepted", async () => {
    const o = await place(slugOf("a"));
    await db.from("online_orders").update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", o.id);
    const list = await inbox(ck.staff);
    expect(list.json.pending.map((x: any) => x.id)).not.toContain(o.id);
    expect(list.json.closed.find((x: any) => x.id === o.id)).toMatchObject({ status: "expired" });
    const r = await accept(o.id, ck.staff);
    expect(r.status).toBe(409);
    expect(await ordersFor(o.order_number)).toHaveLength(0);
  });

  it("expiry inside accept: a pending row past its time is expired, not accepted", async () => {
    const o = await place(slugOf("a"));
    await db.from("online_orders").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", o.id);
    // Straight to the action, without loading the inbox first.
    const r = await accept(o.id, ck.staff);
    expect(r.status).toBe(409);
    expect((await onlineRow(o.id)).status).toBe("expired");
    expect(await ordersFor(o.order_number)).toHaveLength(0);
  });
});

describe("online ordering settings", () => {
  const save = (values: Record<string, unknown>, cookie: string) =>
    call(settingsRoute, { section: "online", values }, cookie, "http://localhost/api/staff/settings");
  const all = { online_ordering_enabled: true, online_dine_in_enabled: false, online_pickup_enabled: true, online_delivery_enabled: true, online_min_order: 7.5 };

  it("owner only; saved with an audit row", async () => {
    expect((await save(all, ck.manager)).status).toBe(403);
    expect((await save(all, ck.staff)).status).toBe(403);
    const r = await save(all, ck.owner);
    expect(r.status).toBe(200);
    expect(r.json.changed.sort()).toEqual(["online_dine_in_enabled", "online_min_order"]);
    const row = await db.from("restaurants").select("online_dine_in_enabled, online_min_order").eq("id", A).single();
    expect(row.data).toMatchObject({ online_dine_in_enabled: false });
    expect(Number(row.data!.online_min_order)).toBe(7.5);
    const audit = await db.from("settings_audit").select("section, changes").eq("restaurant_id", A).eq("section", "online");
    expect(audit.data).toHaveLength(1);
    // Put it back for any later test.
    expect((await save({ ...all, online_dine_in_enabled: true, online_min_order: 0 }, ck.owner)).status).toBe(200);
  });

  it("unknown fields and bad values are refused", async () => {
    expect((await save({ ...all, is_accepting_orders: false }, ck.owner)).status).toBe(400);
    expect((await save({ ...all, online_min_order: -1 }, ck.owner)).status).toBe(400);
    expect((await save({ ...all, online_pickup_enabled: "yes" }, ck.owner)).status).toBe(400);
  });
});
