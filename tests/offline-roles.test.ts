import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { GET as reviewRoute, POST as syncRoute } from "@/app/api/staff/offline-sync/route";
import { POST as shiftsPost } from "@/app/api/staff/shifts/route";
import {
  memoryStore,
  needsRoleEntries,
  outcomeFor,
  requestFor,
  syncQueue,
  type OfflineExpenseEntry,
  type OfflineOrderEntry,
  type OfflineShiftEntry,
  type QueueEntry,
} from "@/lib/offline-queue";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// B9b: offline queue roles, server side, live database (throwaway restaurant only).
// The server checks the CURRENT login's role; a role the device claims is never trusted.
// A missing capability = 403 needs_role, nothing written, and the device keeps the item.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let dishId: string;
let categoryId: string;
let shiftId: string;
const ck: Record<string, string> = {};

type Route = (r: Request) => Promise<Response>;
async function call(route: Route, body: Record<string, unknown> | null, cookie: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body === null ? { headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const res = await route(new Request("http://localhost/api/staff/x", init));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

const base = (minutesAgo: number, role: "owner" | "manager" | "staff") => ({
  key: `vitest-key-${randomUUID()}`,
  restaurantId: A,
  deviceId: "vitest-dev-roles",
  createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  status: "pending" as const,
  attempts: 0,
  lastError: null,
  syncedAt: null,
  queuedBy: { userId: randomUUID(), username: `vitest-${role}`, role },
});
const orderEntry = (minutesAgo: number, pay = 0): OfflineOrderEntry => ({
  ...base(minutesAgo, "staff"),
  kind: "order",
  localNumber: "OFF-0001",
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
  bill: { subtotal: 10, discount: 0, service_charge: 0, tax: 0, rounding: 0, total: 10 },
  payments: pay ? [{ key: `vitest-pay-${randomUUID()}`, method: "cash", amount: pay, reference: null, at: new Date().toISOString() }] : [],
  serverOrderId: null,
  serverOrderNumber: null,
});
const closeEntry = (minutesAgo: number): OfflineShiftEntry => ({
  ...base(minutesAgo, "manager"),
  kind: "shift",
  action: "close",
  amount: 0,
  notes: RUN_MARKER,
  shiftId,
  openKey: null,
  serverShiftId: null,
});
const expenseEntry = (): OfflineExpenseEntry => ({
  ...base(1, "owner"),
  kind: "expense",
  expense: { expense_date: new Date().toISOString().slice(0, 10), category_id: categoryId, category_name: "Vitest", description: RUN_MARKER, amount: 3, paid_from: "drawer_cash" },
  serverExpenseId: null,
});
const sendAs = (cookie: string) => async (e: QueueEntry) => {
  const r = await call(syncRoute, requestFor(e).body, cookie);
  return outcomeFor(e, r.status, r.json);
};
const shiftStatus = async () => (await db.from("shifts").select("status").eq("id", shiftId).single()).data!.status;
const sub = async (key: string) => (await db.from("offline_submissions").select("*").eq("restaurant_id", A).eq("client_key", key).maybeSingle()).data as any;

beforeAll(async () => {
  const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-offline-roles`, currency: "GBP", tax_rate_percent: 0, service_charge_percent: 0 }).select("id").single();
  if (r.error) throw r.error;
  A = r.data.id;
  const m = await db.from("menu_items").insert({ restaurant_id: A, name: "Vitest Dish", base_price: 10 }).select("id").single();
  if (m.error) throw m.error;
  dishId = m.data.id;
  const ec = await db.from("expense_categories").insert({ restaurant_id: A, name: `Vitest ${RUN_MARKER.slice(-6)}` }).select("id").single();
  if (ec.error) throw ec.error;
  categoryId = ec.data.id;
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
  const open = await call(shiftsPost, { action: "open", opening_float: 0 }, ck.staff);
  expect(open.status).toBe(201);
  shiftId = open.json.shift_id;
});

afterAll(async () => {
  if (!A) return;
  await db.from("offline_submissions").delete().eq("restaurant_id", A);
  await db.from("orders").delete().eq("restaurant_id", A);
  await db.from("expenses").delete().eq("restaurant_id", A);
  await db.from("shifts").delete().eq("restaurant_id", A);
  await db.from("restaurants").delete().eq("id", A);
});

describe("the server checks the current login, never the device's word", () => {
  it("a waiter's login sending a manager's shift close: 403 needs_role manager, nothing changes", async () => {
    const c = closeEntry(1);
    const body = { ...requestFor(c).body, queued_by: { role: "owner" }, role: "owner", need_role: "staff" };
    const r = await call(syncRoute, body, ck.staff);
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({ code: "needs_role", need_role: "manager", error: "Manager login chahiye" });
    expect(await shiftStatus()).toBe("open");
    expect(await sub(c.key)).toBeNull();
  });

  it("an owner-only expense on a manager's login: needs_role owner, nothing written", async () => {
    const e = expenseEntry();
    const r = await call(syncRoute, requestFor(e).body, ck.manager);
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({ code: "needs_role", need_role: "owner" });
    expect((await db.from("expenses").select("id").eq("restaurant_id", A)).data).toHaveLength(0);
  });

  it("a full run on the waiter's login: the order syncs, the close waits marked; on the manager's login it goes", async () => {
    const o = orderEntry(3);
    const c = closeEntry(2);
    const store = memoryStore([o, c]);
    const first = await syncQueue(store, A, sendAs(ck.staff));
    expect(first).toMatchObject({ synced: 1, needsRole: 1, rejected: 0, stopped: null });
    expect((await store.get(o.key))!.status).toBe("synced");
    const kept = (await store.get(c.key))!;
    expect(kept).toMatchObject({ status: "pending", needsRole: "manager", lastError: "Manager login chahiye" });
    expect(needsRoleEntries(await store.list(), A)).toHaveLength(1);
    expect(await shiftStatus()).toBe("open");

    const second = await syncQueue(store, A, sendAs(ck.manager));
    expect(second.synced).toBe(1);
    const done = (await store.get(c.key))!;
    expect(done.status).toBe("synced");
    expect(done.needsRole).toBeUndefined();
    expect(await shiftStatus()).toBe("closed");
  });
});

describe("payment review 'checked' is owner/manager only", () => {
  it("staff get 403 (needs a manager) and the row stays for review; a manager can", async () => {
    // A payment above the bill: the database refuses it, so the order waits for a check.
    const o = orderEntry(1, 25);
    const reopen = await call(shiftsPost, { action: "open", opening_float: 0 }, ck.staff);
    expect(reopen.status).toBe(201);
    const s = await call(syncRoute, requestFor(o).body, ck.staff);
    expect(s.json.status).toBe("needs_review");
    const list = await call(reviewRoute, null, ck.staff);
    expect(list.json.reviews.find((x: any) => x.client_key === o.key).options).not.toContain("checked");
    const byStaff = await call(syncRoute, { action: "resolve", client_key: o.key, decision: "checked" }, ck.staff);
    expect(byStaff.status).toBe(403);
    expect(byStaff.json.code).toBe("needs_role");
    expect((await sub(o.key)).status).toBe("needs_review");
    const byManager = await call(syncRoute, { action: "resolve", client_key: o.key, decision: "checked" }, ck.manager);
    expect(byManager.status).toBe(200);
    expect((await sub(o.key)).status).toBe("resolved");
  });
});
