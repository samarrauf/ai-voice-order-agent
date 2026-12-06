import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { GET as snapshotRoute } from "@/app/api/staff/offline-snapshot/route";
import { GET as reviewRoute, POST as syncRoute } from "@/app/api/staff/offline-sync/route";
import { POST as seatRoute } from "@/app/api/staff/seat-table/route";
import { BILL_SETTINGS_SELECT, computeBill, type BillSettingsRow } from "@/lib/order-pricing";
import {
  memoryStore,
  outcomeFor,
  requestFor,
  syncQueue,
  type OfflineExpenseEntry,
  type OfflineOrderEntry,
  type OfflineShiftEntry,
  type QueueEntry,
} from "@/lib/offline-queue";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// P10b Offline v2, server side, against the live database. Needs migration 0036.
// Only a throwaway "vitest-run-" restaurant; Napoli and Olive are never touched.
// Every expected amount is worked out from the restaurant's own settings (computeBill), never typed in.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let B: string;
let dishId: string;
let categoryId: string;
let settings: BillSettingsRow;
const tables: Record<string, string> = {};
const ck: Record<string, string> = {};
const DEVICE_1 = `vitest-dev-${randomUUID().slice(0, 8)}`;
const DEVICE_2 = `vitest-dev-${randomUUID().slice(0, 8)}`;

type Route = (r: Request) => Promise<Response>;
async function call(route: Route, body: Record<string, unknown> | null, cookie: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body === null ? { headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const res = await route(new Request("http://localhost/api/staff/x", init));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

const COST = /cost|profit/i;
const costKeys = (v: unknown, path = ""): string[] =>
  Array.isArray(v)
    ? v.flatMap((x, i) => costKeys(x, `${path}[${i}]`))
    : v && typeof v === "object"
      ? Object.entries(v).flatMap(([k, x]) => [...(COST.test(k) ? [`${path}.${k}`] : []), ...costKeys(x, `${path}.${k}`)])
      : [];

const readSettings = async () => {
  const s = await db.from("restaurants").select(BILL_SETTINGS_SELECT).eq("id", A).single();
  if (s.error) throw s.error;
  settings = s.data as unknown as BillSettingsRow;
};
/** What the device shows for `qty` dishes (the restaurant's tax, service charge, rounding). */
async function totalFor(qty: number, kind: "takeaway" | "dine_in") {
  await readSettings();
  const dish = (await db.from("menu_items").select("base_price").eq("id", dishId).single()).data as { base_price: number };
  const b = computeBill(Math.round(Number(dish.base_price) * 100) * qty, kind, settings, null);
  if (!b.ok) throw new Error(b.error);
  return b.bill.totalPence / 100;
}

let n = 0;
const base = (deviceId: string, minutesAgo: number) => ({
  key: `vitest-key-${randomUUID()}`,
  restaurantId: A,
  deviceId,
  createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  status: "pending" as const,
  attempts: 0,
  lastError: null,
  syncedAt: null,
});
async function orderEntry(
  o: { deviceId?: string; minutesAgo?: number; qty?: number; table?: string; seatKey?: string; sessionId?: string; pay?: number; kind?: "takeaway" | "dine_in" } = {},
): Promise<OfflineOrderEntry> {
  const kind = o.kind ?? (o.table || o.sessionId ? "dine_in" : "takeaway");
  const qty = o.qty ?? 1;
  const total = await totalFor(qty, kind);
  const b = base(o.deviceId ?? DEVICE_1, o.minutesAgo ?? 5);
  return {
    ...b,
    kind: "order",
    localNumber: `OFF-${String(++n).padStart(4, "0")}`,
    where: "test",
    order: {
      order_type: kind,
      table_session_id: o.sessionId ?? null,
      seat: o.table ? { table_id: tables[o.table], table_number: o.table, party_size: 2, seat_key: o.seatKey ?? `vitest-seat-${randomUUID()}` } : null,
      customer_name: null,
      customer_phone: null,
      discount: { type: "none", value: 0, reason: null },
      notes: RUN_MARKER,
      items: [{ menu_item_id: dishId, size_name: null, quantity: qty, options: [] }],
    },
    lines: [{ name: "Vitest Dish", sizeName: null, options: [], quantity: qty, lineTotal: 0 }],
    bill: { subtotal: 0, discount: 0, service_charge: 0, tax: 0, rounding: 0, total },
    payments: o.pay ? [{ key: `vitest-pay-${randomUUID()}`, method: "cash", amount: o.pay, reference: null, at: b.createdAt }] : [],
    serverOrderId: null,
    serverOrderNumber: null,
  };
}
const shiftEntry = (action: "open" | "close", amount: number, minutesAgo: number, ref: { openKey?: string; shiftId?: string } = {}): OfflineShiftEntry => ({
  ...base(DEVICE_1, minutesAgo),
  kind: "shift",
  action,
  amount,
  notes: RUN_MARKER,
  shiftId: ref.shiftId ?? null,
  openKey: ref.openKey ?? null,
  serverShiftId: null,
});
const expenseEntry = (amount: number, minutesAgo: number, paid_from: "drawer_cash" | "bank" = "drawer_cash"): OfflineExpenseEntry => ({
  ...base(DEVICE_1, minutesAgo),
  kind: "expense",
  expense: { expense_date: new Date().toISOString().slice(0, 10), category_id: categoryId, category_name: "Vitest", description: RUN_MARKER, amount, paid_from },
  serverExpenseId: null,
});
const sendAs = (cookie: string) => async (e: QueueEntry) => {
  const r = await call(syncRoute, requestFor(e).body, cookie);
  return outcomeFor(e, r.status, r.json);
};
const sub = async (key: string) => (await db.from("offline_submissions").select("*").eq("restaurant_id", A).eq("client_key", key).maybeSingle()).data as any;
const openSessions = async (tableId: string) =>
  ((await db.from("table_sessions").select("id").eq("restaurant_id", A).eq("table_id", tableId).is("cleared_at", null)).data ?? []) as any[];

beforeAll(async () => {
  const ids: string[] = [];
  for (const label of ["a", "b"]) {
    const r = await db
      .from("restaurants")
      .insert({ name: `${RUN_MARKER}-offline2-${label}`, currency: "GBP", tax_rate_percent: 20, service_charge_percent: 10, max_discount_percent: 50 })
      .select("id")
      .single();
    if (r.error) throw r.error;
    ids.push(r.data.id);
  }
  [A, B] = ids;
  const cat = await db.from("menu_categories").insert({ restaurant_id: A, name: "Vitest Mains" }).select("id").single();
  if (cat.error) throw cat.error;
  const m = await db.from("menu_items").insert({ restaurant_id: A, category_id: cat.data.id, name: "Vitest Dish", base_price: 12.5 }).select("id").single();
  if (m.error) throw m.error;
  dishId = m.data.id;
  const c = await db.from("menu_costs").insert({ restaurant_id: A, menu_item_id: dishId, cost_price: 4 });
  if (c.error) throw c.error;
  const ec = await db.from("expense_categories").insert({ restaurant_id: A, name: `Vitest ${RUN_MARKER.slice(-6)}` }).select("id").single();
  if (ec.error) throw ec.error;
  categoryId = ec.data.id;
  const sec = await db.from("table_sections").insert({ restaurant_id: A, name: "Vitest Hall" }).select("id").single();
  if (sec.error) throw sec.error;
  for (const t of ["1", "2", "3", "4", "5", "6"]) {
    const r = await db.from("restaurant_tables").insert({ restaurant_id: A, table_number: t, seats: 4, section_id: sec.data.id }).select("id").single();
    if (r.error) throw r.error;
    tables[t] = r.data.id;
  }
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
  ck.ownerB = await staffCookie(B, "owner");
  await readSettings();
});

afterAll(async () => {
  for (const rid of [A, B]) {
    if (!rid) continue;
    await db.from("offline_submissions").delete().eq("restaurant_id", rid);
    await db.from("orders").delete().eq("restaurant_id", rid);
    await db.from("expenses").delete().eq("restaurant_id", rid);
    await db.from("table_sessions").delete().eq("restaurant_id", rid);
    await db.from("shifts").delete().eq("restaurant_id", rid);
    await db.from("settings_audit").delete().eq("restaurant_id", rid);
    await db.from("restaurants").delete().eq("id", rid);
  }
});

describe("snapshot v2", () => {
  it("has sections, the shift, require_shift and the role; expense categories for the owner only; never cost/profit", async () => {
    const owner = await call(snapshotRoute, null, ck.owner);
    expect(owner.status).toBe(200);
    const s = owner.json.snapshot;
    expect(s.version).toBe(2);
    expect(s.sections.map((x: any) => x.name)).toContain("Vitest Hall");
    expect(s.tables.find((t: any) => t.id === tables["1"]).sectionId).toBeTruthy();
    expect(s).toMatchObject({ shift: null, requireShift: false, role: "owner" });
    expect(s.expenseCategories.map((x: any) => x.id)).toContain(categoryId);
    expect(costKeys(owner.json)).toEqual([]);
    const staff = await call(snapshotRoute, null, ck.staff);
    expect(staff.json.snapshot.expenseCategories).toEqual([]);
    expect(staff.json.snapshot.role).toBe("staff");
  });
});

describe("dine-in: a table seated offline", () => {
  it("seats the table and makes the order on sync; the total is today's dine-in bill; the device id is in the audit", async () => {
    const e = await orderEntry({ table: "1", qty: 2 });
    const r = await call(syncRoute, requestFor(e).body, ck.staff);
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("synced");
    const order = (await db.from("orders").select("id, total, table_session_id, source").eq("id", r.json.order_id).single()).data as any;
    expect(Number(order.total)).toBe(await totalFor(2, "dine_in"));
    expect(order.source).toBe("walk_in");
    const sessions = await openSessions(tables["1"]);
    expect(sessions.map((x) => x.id)).toEqual([order.table_session_id]);
    const row = await sub(e.key);
    expect(row).toMatchObject({ kind: "order", device_id: DEVICE_1, seat_key: e.order.seat!.seat_key, table_session_id: order.table_session_id });
    const ev = (await db.from("order_events").select("event, detail").eq("order_id", order.id).eq("event", "offline_synced")).data as any[];
    expect(ev).toHaveLength(1);
    expect(ev[0].detail).toMatchObject({ device_id: DEVICE_1, client_key: e.key, seated_offline: true });
    expect(costKeys(r.json)).toEqual([]);
  });

  it("a second bill of the SAME offline seating joins that session (not a conflict); same key again = no second order", async () => {
    const seatKey = `vitest-seat-${randomUUID()}`;
    const first = await orderEntry({ table: "2", seatKey });
    const second = await orderEntry({ table: "2", seatKey, minutesAgo: 4 });
    const r1 = await call(syncRoute, requestFor(first).body, ck.staff);
    const r2 = await call(syncRoute, requestFor(second).body, ck.staff);
    expect([r1.json.status, r2.json.status]).toEqual(["synced", "synced"]);
    const sessions = await openSessions(tables["2"]);
    expect(sessions).toHaveLength(1);
    const again = await call(syncRoute, requestFor(second).body, ck.staff);
    expect(again.status).toBe(200);
    expect(again.json.order_id).toBe(r2.json.order_id);
    const orders = (await db.from("orders").select("id").eq("table_session_id", sessions[0].id)).data as any[];
    expect(orders).toHaveLength(2);
  });
});

describe("conflict: another device opened the same table", () => {
  it("held for review (no merge, no overwrite); 'add to this table's bill' adds the items once and records the payment once", async () => {
    // Device 2 (online) seats table 3 and takes an order on it.
    const seat = await call(seatRoute, { table_id: tables["3"], party_size: 2 }, ck.staff);
    expect(seat.status).toBe(201);
    const sessionId = seat.json.session.id;
    const online = await orderEntry({ deviceId: DEVICE_2, sessionId, qty: 1 });
    const on = await call(syncRoute, requestFor(online).body, ck.staff);
    expect(on.json.status).toBe("synced");
    const before = Number(((await db.from("orders").select("total").eq("id", on.json.order_id).single()).data as any).total);

    // Device 1 seated table 3 offline and took 2 dishes + a cash payment.
    const dineTotal2 = await totalFor(2, "dine_in");
    const offline = await orderEntry({ table: "3", qty: 2, pay: dineTotal2 });
    const r = await call(syncRoute, requestFor(offline).body, ck.staff);
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("needs_review");
    expect(r.json.review_code).toBe("table_taken");
    expect(r.json.order_id).toBeNull();
    expect((await openSessions(tables["3"])).map((x) => x.id)).toEqual([sessionId]);

    const list = await call(reviewRoute, null, ck.staff);
    const row = list.json.reviews.find((x: any) => x.client_key === offline.key);
    expect(row).toMatchObject({ kind: "order", review_code: "table_taken", table: { id: tables["3"], open: true } });
    expect(row.options).toEqual(["add_to_table", "other_table"]);
    expect(costKeys(list.json)).toEqual([]);

    const add = await call(syncRoute, { action: "resolve", client_key: offline.key, decision: "add_to_table" }, ck.staff);
    expect(add.status).toBe(201);
    expect(add.json.order_id).toBe(on.json.order_id);
    // The running bill = today's dine-in bill for 3 dishes (computeBill over the whole order).
    const after = Number(((await db.from("orders").select("total").eq("id", on.json.order_id).single()).data as any).total);
    expect(after).toBe(await totalFor(3, "dine_in"));
    expect(after).toBeGreaterThan(before);
    const pays = (await db.from("order_payments").select("amount").eq("order_id", on.json.order_id)).data as any[];
    expect(pays).toHaveLength(1);
    expect(Number(pays[0].amount)).toBe(dineTotal2);

    // Twice: nothing new (row is locked and resolved); sending the original again is the same answer.
    const twice = await call(syncRoute, { action: "resolve", client_key: offline.key, decision: "add_to_table" }, ck.staff);
    expect(twice.status).toBe(409);
    const resend = await call(syncRoute, requestFor(offline).body, ck.staff);
    expect(resend.json.order_id).toBe(on.json.order_id);
    expect((await db.from("order_items").select("id").eq("order_id", on.json.order_id)).data).toHaveLength(2);
    expect((await db.from("order_payments").select("id").eq("order_id", on.json.order_id)).data).toHaveLength(1);
    const ev = (await db.from("order_events").select("event, detail").eq("order_id", on.json.order_id)).data as any[];
    expect(ev.some((x) => x.event === "offline_synced" && x.detail.resolved === "add_to_table" && x.detail.device_id === DEVICE_1)).toBe(true);
    expect(ev.some((x) => x.event === "offline_payment" && x.detail.device_id === DEVICE_1)).toBe(true);
  });

  it("'choose another table' seats the free table and makes ONE order; the taken table is untouched", async () => {
    const seat = await call(seatRoute, { table_id: tables["4"], party_size: 2 }, ck.staff);
    expect(seat.status).toBe(201);
    const offline = await orderEntry({ table: "4", qty: 1 });
    const r = await call(syncRoute, requestFor(offline).body, ck.staff);
    expect(r.json.review_code).toBe("table_taken");

    // A table that is NOT free is refused.
    const busy = await call(syncRoute, { action: "resolve", client_key: offline.key, decision: "other_table", table_id: tables["4"], party_size: 2 }, ck.staff);
    expect(busy.status).toBe(409);
    expect(busy.json.code).toBe("table_taken");

    const move = await call(syncRoute, { action: "resolve", client_key: offline.key, decision: "other_table", table_id: tables["5"], party_size: 2 }, ck.staff);
    expect(move.status).toBe(201);
    const order = (await db.from("orders").select("total, table_session_id").eq("id", move.json.order_id).single()).data as any;
    expect(Number(order.total)).toBe(await totalFor(1, "dine_in"));
    expect((await openSessions(tables["5"])).map((x) => x.id)).toEqual([order.table_session_id]);
    expect(await openSessions(tables["4"])).toHaveLength(1);
    const again = await call(syncRoute, { action: "resolve", client_key: offline.key, decision: "other_table", table_id: tables["6"], party_size: 2 }, ck.staff);
    expect(again.status).toBe(409);
    expect(await openSessions(tables["6"])).toHaveLength(0);
  });
});

describe("shift open -> orders/payments -> expenses -> shift close (queued offline, require_shift on)", () => {
  it("sends in that order; expected cash includes every queued payment and drawer expense; nothing lost", async () => {
    await db.from("restaurants").update({ require_shift: true }).eq("id", A);
    try {
      const pay = await totalFor(1, "takeaway");
      const float = 40;
      const open = shiftEntry("open", float, 10);
      // Taken BEFORE the open in time, but sent after it (the open comes first).
      const ordered = await orderEntry({ minutesAgo: 11, pay });
      const ex = expenseEntry(6.25, 9);
      const exBank = expenseEntry(3, 8, "bank");
      const close = shiftEntry("close", 70, 7, { openKey: open.key });
      const store = memoryStore([close, exBank, ex, ordered, open]);
      const sent: string[] = [];
      const send = async (e: QueueEntry) => {
        sent.push(e.key);
        // One device, one login: the owner (expenses are owner-only; the owner may close a shift).
        return sendAs(ck.owner)(e);
      };
      const res = await syncQueue(store, A, send);
      expect(res).toMatchObject({ synced: 5, review: 0, rejected: 0, retry: 0, stopped: null });
      expect(sent).toEqual([open.key, ordered.key, ex.key, exBank.key, close.key]);

      const shiftId = ((await store.get(open.key)) as OfflineShiftEntry).serverShiftId;
      const shift = (await db.from("shifts").select("*").eq("id", shiftId!).single()).data as any;
      expect(shift.status).toBe("closed");
      const expected = Math.round((float + pay - 6.25) * 100) / 100;
      expect(Number(shift.expected_cash)).toBe(expected);
      expect(Number(shift.difference)).toBe(Math.round((70 - expected) * 100) / 100);
      const c = (await store.get(close.key)) as OfflineShiftEntry;
      expect(c.expectedCash).toBe(expected);
      const payRows = (await db.from("order_payments").select("shift_id").eq("order_id", ((await store.get(ordered.key)) as OfflineOrderEntry).serverOrderId!)).data as any[];
      expect(payRows.map((p) => p.shift_id)).toEqual([shiftId]);
      expect((await sub(open.key)).device_id).toBe(DEVICE_1);
      expect((await sub(close.key)).kind).toBe("shift_close");
    } finally {
      await db.from("restaurants").update({ require_shift: false }).eq("id", A);
    }
  });

  it("require_shift on the server: a paid offline order with no open shift creates nothing (409), then goes once a shift opens", async () => {
    await db.from("restaurants").update({ require_shift: true }).eq("id", A);
    try {
      const pay = await totalFor(1, "takeaway");
      const e = await orderEntry({ pay });
      const before = (await db.from("orders").select("id").eq("restaurant_id", A)).data!.length;
      const r = await call(syncRoute, requestFor(e).body, ck.staff);
      expect(r.status).toBe(409);
      expect(r.json.code).toBe("shift_required");
      expect((await db.from("orders").select("id").eq("restaurant_id", A)).data!.length).toBe(before);
      expect(await sub(e.key)).toBeNull();

      const open = shiftEntry("open", 0, 1);
      expect((await call(syncRoute, requestFor(open).body, ck.staff)).status).toBe(201);
      const ok = await call(syncRoute, requestFor(e).body, ck.staff);
      expect(ok.json.status).toBe("synced");
      expect((await db.from("order_payments").select("id").eq("order_id", ok.json.order_id)).data).toHaveLength(1);
      // Close it again (manager) for the next tests.
      const close = shiftEntry("close", 0, 0, { openKey: open.key });
      expect((await call(syncRoute, requestFor(close).body, ck.manager)).json.status).toBe("synced");
    } finally {
      await db.from("restaurants").update({ require_shift: false }).eq("id", A);
    }
  });

  it("two devices open a shift: ONE shift; the second is held for review; its close is not applied to the other shift", async () => {
    const o1 = shiftEntry("open", 10, 3);
    const o2 = { ...shiftEntry("open", 20, 2), deviceId: DEVICE_2 };
    expect((await call(syncRoute, requestFor(o1).body, ck.staff)).json.status).toBe("synced");
    const r2 = await call(syncRoute, requestFor(o2).body, ck.staff);
    expect(r2.json).toMatchObject({ status: "needs_review", review_code: "shift_already_open" });
    const open = (await db.from("shifts").select("id").eq("restaurant_id", A).eq("status", "open")).data as any[];
    expect(open).toHaveLength(1);
    const c2 = { ...shiftEntry("close", 20, 1, { openKey: o2.key }), deviceId: DEVICE_2 };
    const rc = await call(syncRoute, requestFor(c2).body, ck.manager);
    expect(rc.json.status).toBe("needs_review");
    expect((await db.from("shifts").select("status").eq("id", open[0].id).single()).data!.status).toBe("open");
    // Staff cannot close a shift; the manager closes the real one (by its id).
    const c1 = shiftEntry("close", 10, 0, { shiftId: open[0].id });
    expect((await call(syncRoute, requestFor(c1).body, ck.staff)).status).toBe(403);
    expect((await call(syncRoute, requestFor(c1).body, ck.manager)).json.status).toBe("synced");
    const list = await call(reviewRoute, null, ck.manager);
    const rows = list.json.reviews.filter((x: any) => [o2.key, c2.key].includes(x.client_key));
    expect(rows.map((x: any) => x.options)).toEqual([["checked"], ["checked"]]);
  });
});

describe("expenses offline", () => {
  it("same key twice = ONE expense; owner only; the restaurant comes from the session", async () => {
    const e = expenseEntry(5.5, 1);
    const body = requestFor(e).body;
    expect((await call(syncRoute, body, ck.staff)).status).toBe(403);
    expect((await call(syncRoute, body, ck.manager)).status).toBe(403);
    expect((await call(syncRoute, { ...body, restaurant_id: B }, ck.owner)).status).toBe(403);
    const r1 = await call(syncRoute, body, ck.owner);
    const r2 = await call(syncRoute, body, ck.owner);
    expect([r1.status, r2.status]).toEqual([201, 200]);
    expect(r2.json.expense_id).toBe(r1.json.expense_id);
    const rows = (await db.from("expenses").select("id, amount, created_by").eq("restaurant_id", A).eq("description", RUN_MARKER).eq("amount", 5.5)).data as any[];
    expect(rows).toHaveLength(1);
    expect((await sub(e.key)).device_id).toBe(DEVICE_1);
    // Another restaurant's owner sending the same body (restaurant A in it) is refused; nothing more in A.
    expect((await call(syncRoute, body, ck.ownerB)).status).toBe(403);
    expect((await db.from("expenses").select("id").eq("restaurant_id", A).eq("amount", 5.5)).data).toHaveLength(1);
  });
});
