import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { GET as snapshotRoute } from "@/app/api/staff/offline-snapshot/route";
import { GET as reviewRoute, POST as syncRoute } from "@/app/api/staff/offline-sync/route";
import { POST as seatRoute } from "@/app/api/staff/seat-table/route";
import { BILL_SETTINGS_SELECT, computeBill, type BillSettingsRow } from "@/lib/order-pricing";
import { memoryStore, outcomeFor, requestFor, syncQueue, type OfflineOrderEntry, type QueueEntry } from "@/lib/offline-queue";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// P10 offline POS, server side, against the live database. Needs migration 0035.
// Only throwaway "vitest-run-" restaurants; Napoli and Olive are never touched.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let B: string;
let dishId: string;
let sideId: string;
let settings: BillSettingsRow;
const ck: Record<string, string> = {};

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

/** What the device would show (shared computeBill with the restaurant's settings). */
function totalFor(lines: { price: number; qty: number }[], kind: "takeaway" | "dine_in" = "takeaway") {
  const b = computeBill(
    lines.reduce((s, l) => s + Math.round(l.price * 100) * l.qty, 0),
    kind,
    settings,
    null,
  );
  if (!b.ok) throw new Error(b.error);
  return b.bill.totalPence / 100;
}

let localN = 0;
function orderBody(extra: { items?: any[]; client_total?: number; payments?: any[]; order?: Record<string, unknown>; client_key?: string } = {}) {
  const items = extra.items ?? [{ menu_item_id: dishId, size_name: null, quantity: 2, options: [] }];
  return {
    action: "order",
    client_key: extra.client_key ?? `vitest-key-${randomUUID()}`,
    local_number: `OFF-${String(++localN).padStart(4, "0")}`,
    created_offline_at: new Date(Date.now() - 60_000).toISOString(),
    client_total: extra.client_total ?? totalFor([{ price: 10, qty: 2 }]),
    order: { order_type: "takeaway", items, notes: RUN_MARKER, ...extra.order },
    lines: [{ name: "Vitest Dish", sizeName: null, options: [], quantity: 2, lineTotal: 20, cost: 4 }],
    payments: extra.payments ?? [],
  };
}
const ordersOf = async (rid: string) => ((await db.from("orders").select("id, total, notes, order_number").eq("restaurant_id", rid)).data ?? []) as any[];
const paymentsOf = async (orderId: string) => ((await db.from("order_payments").select("*").eq("order_id", orderId)).data ?? []) as any[];
const submission = async (rid: string, key: string) =>
  (await db.from("offline_submissions").select("*").eq("restaurant_id", rid).eq("client_key", key).maybeSingle()).data as any;

beforeAll(async () => {
  const ids: string[] = [];
  for (const label of ["a", "b"]) {
    const r = await db
      .from("restaurants")
      .insert({ name: `${RUN_MARKER}-offline-${label}`, currency: "GBP", tax_rate_percent: 20, max_discount_percent: 50 })
      .select("id")
      .single();
    if (r.error) throw r.error;
    ids.push(r.data.id);
  }
  [A, B] = ids;
  const cat = await db.from("menu_categories").insert({ restaurant_id: A, name: "Vitest Mains" }).select("id").single();
  if (cat.error) throw cat.error;
  const m = await db
    .from("menu_items")
    .insert([
      { restaurant_id: A, category_id: cat.data.id, name: "Vitest Dish", base_price: 10 },
      { restaurant_id: A, category_id: cat.data.id, name: "Vitest Side", base_price: 3.5 },
    ])
    .select("id, name");
  if (m.error) throw m.error;
  dishId = m.data.find((x) => x.name === "Vitest Dish")!.id;
  sideId = m.data.find((x) => x.name === "Vitest Side")!.id;
  // A cost exists: the snapshot must still never show it.
  const c = await db.from("menu_costs").insert({ restaurant_id: A, menu_item_id: dishId, cost_price: 4 });
  if (c.error) throw c.error;
  const s = await db.from("restaurants").select(BILL_SETTINGS_SELECT).eq("id", A).single();
  if (s.error) throw s.error;
  settings = s.data as unknown as BillSettingsRow;
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
  ck.ownerB = await staffCookie(B, "owner");
});

afterAll(async () => {
  for (const rid of [A, B]) {
    if (!rid) continue;
    await db.from("offline_submissions").delete().eq("restaurant_id", rid);
    await db.from("orders").delete().eq("restaurant_id", rid);
    await db.from("shifts").delete().eq("restaurant_id", rid);
    await db.from("settings_audit").delete().eq("restaurant_id", rid);
    await db.from("restaurants").delete().eq("id", rid);
  }
});

describe("offline snapshot", () => {
  it("needs a login", async () => {
    expect((await call(snapshotRoute, null, null)).status).toBe(401);
  });

  it("has the menu and bill settings for the session's restaurant, and never cost or profit (owner too)", async () => {
    for (const role of ["owner", "manager", "staff"]) {
      const r = await call(snapshotRoute, null, ck[role]);
      expect(r.status).toBe(200);
      const snap = r.json.snapshot;
      expect(snap.restaurantId).toBe(A);
      expect(snap.pricing.items.map((i: any) => i.name).sort()).toEqual(["Vitest Dish", "Vitest Side"]);
      expect(snap.categories[0].items).toHaveLength(2);
      expect(Number(snap.settings.tax_rate_percent)).toBe(20);
      expect(costKeys(r.json), `${role} snapshot leaks cost/profit`).toEqual([]);
    }
    const other = await call(snapshotRoute, null, ck.ownerB);
    expect(other.json.snapshot.restaurantId).toBe(B);
    expect(other.json.snapshot.pricing.items).toEqual([]);
  });
});

describe("offline sync: an order", () => {
  it("is created when the server's price matches, with the offline number in the note", async () => {
    const body = orderBody();
    const r = await call(syncRoute, body, ck.staff);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ success: true, status: "synced", duplicate: false });
    expect(r.json.order_number).toBeTruthy();
    const order = (await db.from("orders").select("total, notes, source").eq("id", r.json.order_id).single()).data as any;
    expect(Number(order.total)).toBe(body.client_total);
    expect(order.notes).toContain(`Offline ${body.local_number}`);
    expect(order.source).toBe("walk_in");
    const sub = await submission(A, body.client_key);
    expect(sub.status).toBe("synced");
    expect(costKeys(sub.detail)).toEqual([]); // the device's extra "cost" key was dropped
  });

  it("is idempotent: the same key again makes no second order and no second payment", async () => {
    const total = totalFor([{ price: 10, qty: 2 }]);
    const body = orderBody({ payments: [{ key: `vitest-pay-${randomUUID()}`, method: "cash", amount: total, reference: null }] });
    const first = await call(syncRoute, body, ck.staff);
    expect(first.status).toBe(201);
    expect(first.json.payments).toEqual([{ key: body.payments[0].key, recorded: true, duplicate: false }]);
    const again = await call(syncRoute, body, ck.staff);
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ success: true, duplicate: true, status: "synced", order_id: first.json.order_id, order_number: first.json.order_number });
    expect(again.json.payments[0]).toMatchObject({ recorded: true, duplicate: true });
    const all = (await ordersOf(A)).filter((o) => o.id === first.json.order_id);
    expect(all).toHaveLength(1);
    const pays = await paymentsOf(first.json.order_id);
    expect(pays).toHaveLength(1);
    expect(pays[0].created_by).toBe("dashboard-offline");
    const order = (await db.from("orders").select("payment_status").eq("id", first.json.order_id).single()).data as any;
    expect(order.payment_status).toBe("paid");
  });

  it("two sends at the same moment still make one order", async () => {
    const body = orderBody();
    const [x, y] = await Promise.all([call(syncRoute, body, ck.staff), call(syncRoute, body, ck.staff)]);
    expect([x.status, y.status].sort()).toEqual([200, 201]);
    expect(x.json.order_id).toBe(y.json.order_id);
    expect((await ordersOf(A)).filter((o) => o.id === x.json.order_id)).toHaveLength(1);
  });

  it("a payment added later on the device is recorded on the same order by its own key", async () => {
    const body = orderBody();
    const first = await call(syncRoute, body, ck.staff);
    expect(first.status).toBe(201);
    const later = { ...body, payments: [{ key: `vitest-pay-${randomUUID()}`, method: "card", amount: 5, reference: "T9" }] };
    const again = await call(syncRoute, later, ck.staff);
    expect(again.json).toMatchObject({ duplicate: true, status: "synced" });
    expect(again.json.payments[0]).toMatchObject({ recorded: true });
    expect(await paymentsOf(first.json.order_id)).toHaveLength(1);
  });
});

describe("offline sync: needs review (never a silent new total)", () => {
  it("a price change holds the order for review and makes NO order", async () => {
    const before = (await ordersOf(A)).length;
    const body = orderBody({ client_total: totalFor([{ price: 9, qty: 2 }]) }); // the device had 9.00, the menu says 10.00
    const r = await call(syncRoute, body, ck.staff);
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("needs_review");
    expect(r.json.review_reason).toMatch(/price changed/);
    expect(r.json.order_id).toBeNull();
    expect((await ordersOf(A)).length).toBe(before);
    const sub = await submission(A, body.client_key);
    expect(Number(sub.server_total)).toBe(totalFor([{ price: 10, qty: 2 }]));

    // Sent again: still one row, still review.
    const again = await call(syncRoute, body, ck.staff);
    expect(again.json).toMatchObject({ status: "needs_review", duplicate: true });

    const list = await call(reviewRoute, null, ck.staff);
    const row = list.json.reviews.find((x: any) => x.client_key === body.client_key);
    expect(row).toMatchObject({ local_number: body.local_number, client_total: body.client_total, order_id: null });
    expect(costKeys(list.json)).toEqual([]);
    // Another restaurant never sees it.
    expect((await call(reviewRoute, null, ck.ownerB)).json.reviews).toEqual([]);

    // Staff create it at today's price: one order, the server's total; a second click does nothing.
    const made = await call(syncRoute, { action: "resolve", client_key: body.client_key, decision: "create" }, ck.staff);
    expect(made.status).toBe(201);
    expect(made.json.total).toBe(totalFor([{ price: 10, qty: 2 }]));
    const twice = await call(syncRoute, { action: "resolve", client_key: body.client_key, decision: "create" }, ck.staff);
    expect(twice.status).toBe(409);
    expect((await ordersOf(A)).length).toBe(before + 1);
    expect((await submission(A, body.client_key)).status).toBe("resolved");
  });

  it("an item switched off since: review; only an owner/manager may discard it", async () => {
    await db.from("menu_items").update({ is_available: false }).eq("id", sideId);
    try {
      const body = orderBody({ items: [{ menu_item_id: sideId, size_name: null, quantity: 1, options: [] }], client_total: totalFor([{ price: 3.5, qty: 1 }]) });
      const r = await call(syncRoute, body, ck.staff);
      expect(r.json.status).toBe("needs_review");
      expect(r.json.review_reason).toMatch(/unavailable/);
      // Cannot be created while the item is off.
      expect((await call(syncRoute, { action: "resolve", client_key: body.client_key, decision: "create" }, ck.staff)).status).toBe(409);
      expect((await call(syncRoute, { action: "resolve", client_key: body.client_key, decision: "discard" }, ck.staff)).status).toBe(403);
      const d = await call(syncRoute, { action: "resolve", client_key: body.client_key, decision: "discard" }, ck.manager);
      expect(d.status).toBe(200);
      expect((await submission(A, body.client_key)).status).toBe("discarded");
      // The device sending it again is told it was discarded.
      const again = await call(syncRoute, body, ck.staff);
      expect(again.json.status).toBe("discarded");
      expect(outcomeFor({ kind: "order" } as OfflineOrderEntry, again.status, again.json).type).toBe("rejected");
    } finally {
      await db.from("menu_items").update({ is_available: true }).eq("id", sideId);
    }
  });

  it("a table cleared in the meantime: review, no order", async () => {
    const t = await db.from("restaurant_tables").insert({ restaurant_id: A, table_number: "OF1", seats: 4 }).select("id").single();
    const seat = await call(seatRoute, { table_id: t.data!.id, party_size: 2 }, ck.staff);
    expect(seat.status).toBe(201);
    const sessionId = seat.json.session.id;
    await db.from("table_sessions").update({ cleared_at: new Date().toISOString() }).eq("id", sessionId);
    const body = orderBody({ order: { order_type: "dine_in", table_session_id: sessionId }, client_total: totalFor([{ price: 10, qty: 2 }], "dine_in") });
    const r = await call(syncRoute, body, ck.staff);
    expect(r.json.status).toBe("needs_review");
    expect(r.json.review_reason).toMatch(/table is no longer seated/);
  });

  it("a payment the database refuses is never hidden: the order exists and waits for a check", async () => {
    const total = totalFor([{ price: 10, qty: 2 }]);
    const body = orderBody({ payments: [{ key: `vitest-pay-${randomUUID()}`, method: "cash", amount: total + 5, reference: null }] });
    const r = await call(syncRoute, body, ck.staff);
    expect(r.status).toBe(201);
    expect(r.json.status).toBe("needs_review");
    expect(r.json.review_reason).toMatch(/payment not recorded/);
    expect(r.json.order_id).toBeTruthy();
    expect(await paymentsOf(r.json.order_id)).toHaveLength(0);
    expect((await call(syncRoute, { action: "resolve", client_key: body.client_key, decision: "discard" }, ck.owner)).status).toBe(409);
    // B9b: "checked" is owner/manager only (the actor is a manager now; the rest of the test is unchanged).
    const ok = await call(syncRoute, { action: "resolve", client_key: body.client_key, decision: "checked" }, ck.manager);
    expect(ok.status).toBe(200);
    expect((await submission(A, body.client_key)).status).toBe("resolved");
  });
});

describe("offline sync: guards", () => {
  it("needs a login; another restaurant's id = 403", async () => {
    expect((await call(syncRoute, orderBody(), null)).status).toBe(401);
    expect((await call(syncRoute, { ...orderBody(), restaurant_id: B }, ck.staff)).status).toBe(403);
    expect((await call(syncRoute, { ...orderBody(), order: { ...orderBody().order, restaurant_id: B } }, ck.staff)).status).toBe(403);
  });

  it("an order of restaurant A sent with restaurant B's login prices B's menu: the item is not there, so review (never A's order)", async () => {
    const before = (await ordersOf(B)).length;
    const r = await call(syncRoute, orderBody(), ck.ownerB);
    expect(r.json.status).toBe("needs_review");
    expect((await ordersOf(B)).length).toBe(before);
  });

  it("no open shift while the restaurant requires one: nothing is created, the device retries", async () => {
    await db.from("restaurants").update({ require_shift: true }).eq("id", A);
    try {
      const total = totalFor([{ price: 10, qty: 2 }]);
      const body = orderBody({ payments: [{ key: `vitest-pay-${randomUUID()}`, method: "cash", amount: total, reference: null }] });
      const r = await call(syncRoute, body, ck.staff);
      expect(r.status).toBe(409);
      expect(r.json.code).toBe("shift_required");
      expect(await submission(A, body.client_key)).toBeNull();
      expect(outcomeFor({ kind: "order" } as OfflineOrderEntry, r.status, r.json).type).toBe("retry");
    } finally {
      await db.from("restaurants").update({ require_shift: false }).eq("id", A);
    }
  });

  it("an offline payment for an order the server already has is recorded once (its own key; P10b: via offline-sync)", async () => {
    const made = await call(syncRoute, orderBody(), ck.staff);
    const key = `vitest-pay-${randomUUID()}`;
    const entry: QueueEntry = {
      kind: "payment",
      key,
      restaurantId: A,
      createdAt: new Date().toISOString(),
      status: "pending",
      attempts: 0,
      lastError: null,
      syncedAt: null,
      orderId: made.json.order_id,
      orderNumber: made.json.order_number,
      payment: { key, method: "cash", amount: 5, reference: null, at: new Date().toISOString() },
    };
    const { body } = requestFor(entry);
    expect((await call(syncRoute, body, ck.staff)).status).toBe(201);
    expect((await call(syncRoute, body, ck.staff)).status).toBe(200);
    expect(await paymentsOf(made.json.order_id)).toHaveLength(1);
  });
});

describe("the device queue against the real server", () => {
  it("partial failure: a bad entry is refused, a changed one goes to review, the rest are created", async () => {
    const mk = (n: number, extra: Partial<OfflineOrderEntry> = {}): OfflineOrderEntry => ({
      kind: "order",
      key: `vitest-key-${randomUUID()}`,
      restaurantId: A,
      createdAt: new Date(Date.now() - (10 - n) * 1000).toISOString(),
      status: "pending",
      attempts: 0,
      lastError: null,
      syncedAt: null,
      localNumber: `OFF-90${n}`,
      where: "Takeaway",
      order: {
        order_type: "takeaway",
        table_session_id: null,
        customer_name: null,
        customer_phone: null,
        discount: { type: "none", value: 0, reason: null },
        notes: RUN_MARKER,
        items: [{ menu_item_id: dishId, size_name: null, quantity: 1, options: [] }],
      },
      lines: [{ name: "Vitest Dish", sizeName: null, options: [], quantity: 1, lineTotal: 10 }],
      bill: { subtotal: 10, discount: 0, service_charge: 0, tax: 0, rounding: 0, total: totalFor([{ price: 10, qty: 1 }]) },
      payments: [],
      serverOrderId: null,
      serverOrderNumber: null,
      ...extra,
    });
    const good1 = mk(1);
    const bad = mk(2, { order: { ...mk(0).order, items: [] } }); // no items: 400
    const changed = mk(3, { bill: { ...mk(0).bill, total: 1 } });
    const good2 = mk(4);
    const store = memoryStore([good1, bad, changed, good2]);
    const send = async (e: QueueEntry) => {
      const { body } = requestFor(e);
      const r = await call(syncRoute, body, ck.staff);
      return outcomeFor(e, r.status, r.json);
    };
    const res = await syncQueue(store, A, send);
    expect(res).toMatchObject({ synced: 2, review: 1, rejected: 1, retry: 0, stopped: null });
    const g1 = (await store.get(good1.key)) as OfflineOrderEntry;
    expect(g1.status).toBe("synced");
    expect(g1.serverOrderNumber).toBeTruthy();
    expect((await store.get(bad.key))!.status).toBe("rejected");
    expect((await store.get(changed.key))!.status).toBe("needs_review");
    expect((await store.get(good2.key))!.status).toBe("synced");

    // Run again: nothing is sent twice.
    const again = await syncQueue(store, A, send);
    expect(again.synced + again.review + again.rejected + again.retry).toBe(0);

    // Logged out (cookie gone): the run stops, data stays.
    const late = mk(5);
    await store.put(late);
    const out = await syncQueue(store, A, async (e) => {
      const r = await call(syncRoute, requestFor(e).body, null);
      return outcomeFor(e, r.status, r.json);
    });
    expect(out.stopped).toBe("login");
    expect((await store.get(late.key))!.status).toBe("pending");
  });
});
