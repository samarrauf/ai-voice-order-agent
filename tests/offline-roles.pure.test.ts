import { describe, expect, it } from "vitest";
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
import { can, minRoleFor } from "@/lib/permissions";
import { checkedCapability, reviewOptions } from "@/lib/offline-review";

// B9b: who queued an offline item is written on it (display only). The server checks the
// CURRENT login's role at sync time. An item the current login may not send (a manager's
// shift close on a waiter's login) is NOT thrown away: it waits, marked
// "Manager login chahiye", the rest keep syncing, and it goes on a login with that role.

const RID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const at = (min: number) => new Date(Date.UTC(2026, 11, 7, 12, min)).toISOString();
const base = (key: string, min: number) => ({
  key,
  restaurantId: RID,
  deviceId: "dev-1",
  createdAt: at(min),
  status: "pending" as const,
  attempts: 0,
  lastError: null,
  syncedAt: null,
  queuedBy: { userId: "u-manager", username: "sara", role: "manager" as const },
});
const order = (key: string, min: number): OfflineOrderEntry => ({
  ...base(key, min),
  queuedBy: { userId: "u-staff", username: "ali", role: "staff" },
  kind: "order",
  localNumber: "OFF-0001",
  where: "Takeaway",
  order: { order_type: "takeaway", table_session_id: null, customer_name: null, customer_phone: null, discount: { type: "none", value: 0, reason: null }, notes: null, items: [{ menu_item_id: "m1", size_name: null, quantity: 1, options: [] }] },
  lines: [{ name: "Pizza", sizeName: null, options: [], quantity: 1, lineTotal: 10 }],
  bill: { subtotal: 10, discount: 0, service_charge: 0, tax: 0, rounding: 0, total: 10 },
  payments: [],
  serverOrderId: null,
  serverOrderNumber: null,
});
const close = (key: string, min: number): OfflineShiftEntry => ({
  ...base(key, min),
  kind: "shift",
  action: "close",
  amount: 50,
  notes: null,
  shiftId: "s1",
  openKey: null,
  serverShiftId: null,
});
const expense = (key: string, min: number): OfflineExpenseEntry => ({
  ...base(key, min),
  queuedBy: { userId: "u-owner", username: "owner", role: "owner" },
  kind: "expense",
  expense: { expense_date: "2026-12-07", category_id: "c1", category_name: "Supplies", description: "", amount: 4, paid_from: "drawer_cash" },
  serverExpenseId: null,
});

const NEEDS_MANAGER = { success: false, error: "Manager login chahiye", code: "needs_role", need_role: "manager" };

describe("minRoleFor", () => {
  it("the lowest role that has the capability", () => {
    expect(minRoleFor("take_payment")).toBe("staff");
    expect(minRoleFor("close_shift")).toBe("manager");
    expect(minRoleFor("manage_expenses")).toBe("owner");
  });
});

describe("outcomeFor: a capability the current login does not have", () => {
  it("403 needs_role = wait for that role (not rejected, not a login stop)", () => {
    expect(outcomeFor(close("c", 1), 403, NEEDS_MANAGER)).toEqual({ type: "needs_role", role: "manager", error: "Manager login chahiye" });
    expect(outcomeFor(expense("e", 1), 403, { ...NEEDS_MANAGER, error: "Owner login chahiye", need_role: "owner" })).toMatchObject({ type: "needs_role", role: "owner" });
  });
  it("a bad need_role from the server falls back to manager; other 403s are unchanged", () => {
    expect(outcomeFor(close("c", 1), 403, { ...NEEDS_MANAGER, need_role: "king" })).toMatchObject({ type: "needs_role", role: "manager" });
    expect(outcomeFor(close("c", 1), 403, { error: "this login belongs to a different restaurant" }).type).toBe("rejected");
  });
});

describe("syncQueue keeps a needs-role item and sends the rest", () => {
  it("staff login: the order goes, the manager's shift close waits (marked), nothing is deleted", async () => {
    const o = order("o1", 1);
    const c = close("c1", 2);
    const store = memoryStore([o, c]);
    const send = async (e: QueueEntry) => (e.kind === "shift" ? outcomeFor(e, 403, NEEDS_MANAGER) : ({ type: "synced", orderId: "x" } as const));
    const r = await syncQueue(store, RID, send);
    expect(r).toMatchObject({ synced: 1, rejected: 0, needsRole: 1, stopped: null });
    const kept = (await store.get("c1"))!;
    expect(kept.status).toBe("pending");
    expect(kept.needsRole).toBe("manager");
    expect(kept.lastError).toBe("Manager login chahiye");
    expect((await store.get("o1"))!.status).toBe("synced");
    expect(needsRoleEntries(await store.list(), RID).map((e) => e.key)).toEqual(["c1"]);
  });

  it("an owner-only expense does not stop the items after it", async () => {
    const e = expense("e1", 1);
    const o = order("o2", 2);
    const store = memoryStore([e, o]);
    const send = async (x: QueueEntry) =>
      x.kind === "expense" ? outcomeFor(x, 403, { ...NEEDS_MANAGER, error: "Owner login chahiye", need_role: "owner" }) : ({ type: "synced", orderId: "y" } as const);
    const r = await syncQueue(store, RID, send);
    expect(r.synced).toBe(1);
    expect((await store.get("e1"))!.needsRole).toBe("owner");
  });

  it("on the right login it goes through and the mark is cleared", async () => {
    const c = { ...close("c2", 1), needsRole: "manager" as const, lastError: "Manager login chahiye" };
    const store = memoryStore([c]);
    const r = await syncQueue(store, RID, async () => ({ type: "synced", shiftId: "s1", expectedCash: 50, difference: 0 }));
    expect(r.synced).toBe(1);
    const done = (await store.get("c2"))!;
    expect(done.status).toBe("synced");
    expect(done.needsRole).toBeUndefined();
    expect(needsRoleEntries(await store.list(), RID)).toEqual([]);
  });
});

describe("payment review 'checked': owner/manager only", () => {
  const f = { code: "payment", hasOrder: true, tableOpen: false, dineIn: false };
  it("staff never get the button; manager and owner do", () => {
    expect(reviewOptions({ kind: "order", ...f }, "staff")).toEqual([]);
    expect(reviewOptions({ kind: "shift_open", ...f }, "staff")).toEqual([]);
    expect(reviewOptions({ kind: "order", ...f }, "manager")).toEqual(["checked"]);
    expect(reviewOptions({ kind: "order", ...f }, "owner")).toEqual(["checked"]);
    for (const k of ["order", "shift_open", "shift_close", "expense"] as const) expect(can("staff", checkedCapability(k))).toBe(false);
  });
});

describe("the queued-by role is display only", () => {
  it("is never sent to the server", () => {
    for (const e of [order("o", 1), close("c", 1), expense("e", 1)]) {
      const body = JSON.stringify(requestFor(e).body);
      expect(body).not.toMatch(/queued|role|u-manager|u-staff|u-owner/);
    }
  });
});
