import { describe, expect, it } from "vitest";
import {
  WAITING,
  memoryStore,
  mustWait,
  orderForSync,
  outcomeFor,
  requestFor,
  syncQueue,
  type OfflineExpenseEntry,
  type OfflineOrderEntry,
  type OfflinePaymentEntry,
  type OfflineShiftEntry,
  type QueueEntry,
  type SendOutcome,
} from "@/lib/offline-queue";
import { appendTarget, localShiftState, localTableLabel, localTableStates, shiftBlocksOrders } from "@/lib/offline-local";
import { pickAddTarget, reviewCodeFor, reviewOptions } from "@/lib/offline-review";

// P10b (Offline v2): sync order (shift open -> orders/payments -> expenses -> shift close),
// device id on everything, the conflict decision, idempotent keys, this device's local view.

const RID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DEV = "dev-1234-abcd";
const at = (min: number) => new Date(Date.UTC(2026, 11, 6, 12, min)).toISOString();
const base = (key: string, min: number) => ({
  key,
  restaurantId: RID,
  deviceId: DEV,
  createdAt: at(min),
  status: "pending" as const,
  attempts: 0,
  lastError: null,
  syncedAt: null,
});

function order(key: string, min: number, extra: Partial<OfflineOrderEntry> = {}): OfflineOrderEntry {
  return {
    ...base(key, min),
    kind: "order",
    localNumber: "OFF-0001",
    where: "Takeaway",
    order: { order_type: "takeaway", table_session_id: null, customer_name: null, customer_phone: null, discount: { type: "none", value: 0, reason: null }, notes: null, items: [{ menu_item_id: "m1", size_name: null, quantity: 1, options: [] }] },
    lines: [{ name: "Pizza", sizeName: null, options: [], quantity: 1, lineTotal: 10 }],
    bill: { subtotal: 10, discount: 0, service_charge: 0, tax: 0, rounding: 0, total: 10 },
    payments: [],
    serverOrderId: null,
    serverOrderNumber: null,
    ...extra,
  };
}
function seated(key: string, min: number, seatKey: string, table = "t1", total = 10, extra: Partial<OfflineOrderEntry> = {}): OfflineOrderEntry {
  const o = order(key, min, extra);
  return {
    ...o,
    where: "Table 4 (opened offline)",
    order: { ...o.order, order_type: "dine_in", seat: { table_id: table, table_number: "4", party_size: 2, seat_key: seatKey } },
    bill: { ...o.bill, total },
  };
}
const shift = (key: string, min: number, action: "open" | "close", extra: Partial<OfflineShiftEntry> = {}): OfflineShiftEntry => ({
  ...base(key, min),
  kind: "shift",
  action,
  amount: 50,
  notes: null,
  shiftId: null,
  openKey: null,
  serverShiftId: null,
  ...extra,
});
const expense = (key: string, min: number): OfflineExpenseEntry => ({
  ...base(key, min),
  kind: "expense",
  expense: { expense_date: "2026-12-06", category_id: "c1", category_name: "Supplies", description: "milk", amount: 4.5, paid_from: "drawer_cash" },
  serverExpenseId: null,
});
const payment = (key: string, min: number): OfflinePaymentEntry => ({
  ...base(key, min),
  kind: "payment",
  orderId: "o1",
  orderNumber: "A1",
  payment: { key, method: "cash", amount: 5, reference: null, at: at(min) },
});

describe("sync order: shift open, orders/payments, expenses, shift close", () => {
  it("orders each shift by kind, and a close always ends its shift", () => {
    const list: QueueEntry[] = [
      expense("e1", 1),
      order("o1", 2),
      shift("s-open", 3, "open"),
      payment("p1", 4),
      shift("s-close", 5, "close"),
      // a second shift on the same device
      expense("e2", 6),
      shift("s-open2", 7, "open"),
      order("o2", 8),
    ];
    expect(orderForSync(list).map((e) => e.key)).toEqual(["s-open", "o1", "p1", "e1", "s-close", "s-open2", "o2", "e2"]);
  });

  it("a close waits for anything earlier still unsent; others wait only for an unsent shift change", () => {
    const o = order("o1", 1);
    const close = shift("c", 2, "close");
    const open = shift("op", 0, "open");
    expect(mustWait(close, [o], () => true)).toBe(true);
    expect(mustWait(close, [o], () => false)).toBe(false);
    expect(mustWait(o, [expense("e", 0)], () => true)).toBe(false);
    expect(mustWait(o, [open], () => true)).toBe(true);
  });

  it("the close is NOT sent while a payment before it is still waiting (e.g. shift trouble); sent once that went", async () => {
    const store = memoryStore([shift("op", 0, "open"), order("o1", 1, { payments: [{ key: "pay-0001", method: "cash", amount: 10, reference: null, at: at(1) }] }), expense("e1", 2), shift("cl", 3, "close")]);
    const sent: string[] = [];
    let orderFails = true;
    const send = async (e: QueueEntry): Promise<SendOutcome> => {
      sent.push(e.key);
      if (e.key === "o1" && orderFails) return { type: "retry", error: "server busy" };
      return { type: "synced", shiftId: e.kind === "shift" ? "shift-1" : null };
    };
    const r1 = await syncQueue(store, RID, send);
    expect(sent).toEqual(["op", "o1", "e1"]);
    expect((await store.get("cl"))?.status).toBe("pending");
    expect((await store.get("cl"))?.lastError).toBe(WAITING);
    expect(r1.retry).toBe(2);
    orderFails = false;
    sent.length = 0;
    await syncQueue(store, RID, send);
    expect(sent).toEqual(["o1", "cl"]);
    expect((await store.get("cl"))?.status).toBe("synced");
    expect(((await store.get("op")) as OfflineShiftEntry).serverShiftId).toBe("shift-1");
  });

  it("an unsent shift open holds back what comes after it in the same shift", async () => {
    const store = memoryStore([shift("op", 0, "open"), order("o1", 1)]);
    const sent: string[] = [];
    await syncQueue(store, RID, async (e) => {
      sent.push(e.key);
      return { type: "retry", error: "server busy" };
    });
    expect(sent).toEqual(["op"]);
    expect((await store.get("o1"))?.lastError).toBe(WAITING);
  });

  it("a refused (not allowed) shift open does not block the orders after it", async () => {
    const store = memoryStore([shift("op", 0, "open"), order("o1", 1)]);
    const sent: string[] = [];
    await syncQueue(store, RID, async (e) => {
      sent.push(e.key);
      return e.kind === "shift" ? { type: "rejected", error: "not allowed" } : { type: "synced", orderId: "x" };
    });
    expect(sent).toEqual(["op", "o1"]);
  });
});

describe("device id and keys on every request (idempotency)", () => {
  const entries: QueueEntry[] = [order("o1", 1), seated("o2", 2, "seat-0001"), payment("pay-0002", 3), shift("s1", 4, "open"), shift("s2", 5, "close", { openKey: "s1" }), expense("e1", 6)];

  it("every request goes to offline-sync with the device id and the entry's own key", () => {
    for (const e of entries) {
      const r = requestFor(e);
      expect(r.url).toBe("/api/staff/offline-sync");
      expect(r.body.device_id).toBe(DEV);
      expect(r.body.client_key).toBe(e.key);
      expect(r.body.restaurant_id).toBe(RID);
    }
  });

  it("an older entry without a device id sends null (the server stores no device)", () => {
    const { deviceId: _drop, ...old } = order("old1", 1);
    void _drop;
    expect(requestFor(old as OfflineOrderEntry).body.device_id).toBeNull();
  });

  it("sending again after a network error uses the SAME keys (the server makes one order/payment)", () => {
    const e = order("o9", 1, { payments: [{ key: "pay-0009", method: "card", amount: 10, reference: null, at: at(1) }] });
    const a = requestFor(e);
    const b = requestFor(structuredClone(e));
    expect(a.body.client_key).toBe(b.body.client_key);
    expect(a.body.payments).toEqual(b.body.payments);
  });

  it("an offline seat goes beside the order (not inside it); a close names its open; expense has no display-only name", () => {
    const seat = requestFor(entries[1]).body;
    expect(seat.seat).toMatchObject({ table_id: "t1", seat_key: "seat-0001" });
    expect((seat.order as Record<string, unknown>).seat).toBeUndefined();
    const close = requestFor(entries[4]).body;
    expect(close).toMatchObject({ action: "shift", shift_action: "close", open_key: "s1", shift_id: null, amount: 50 });
    const ex = JSON.parse(JSON.stringify(requestFor(entries[5]).body));
    expect(ex.expense).toEqual({ expense_date: "2026-12-06", category_id: "c1", description: "milk", amount: 4.5, paid_from: "drawer_cash" });
  });

  it("nothing queued or sent mentions cost or profit", () => {
    for (const e of entries) expect(JSON.stringify(requestFor(e))).not.toMatch(/cost|profit/i);
  });

  it("server answers: wait = retry, a shift id is kept, a refused payment is refused (shown, not lost)", () => {
    const s = shift("s1", 1, "open");
    expect(outcomeFor(s, 409, { code: "wait", error: "x" })).toEqual({ type: "retry", error: WAITING });
    expect(outcomeFor(s, 201, { success: true, status: "synced", shift_id: "sh1" })).toMatchObject({ type: "synced", shiftId: "sh1" });
    expect(outcomeFor(s, 201, { success: true, status: "needs_review", review_reason: "already open", shift_id: "sh2" })).toMatchObject({ type: "needs_review", shiftId: "sh2" });
    expect(outcomeFor(payment("pay-1", 1), 409, { error: "payment not recorded: already paid", code: "payment_refused" })).toEqual({
      type: "rejected",
      error: "payment not recorded: already paid",
    });
    const c = shift("c1", 1, "close");
    expect(outcomeFor(c, 201, { success: true, status: "synced", shift_id: "sh1", expected_cash: 80, difference: -2.5 })).toMatchObject({ expectedCash: 80, difference: -2.5 });
  });
});

describe("this device's view: shift and tables", () => {
  it("shift: server copy, then unsent open/close on top", () => {
    expect(localShiftState(null, [])).toEqual({ open: false, shiftId: null, openKey: null, unsentChange: false });
    expect(localShiftState({ id: "sh1", openedAt: at(0) }, [])).toMatchObject({ open: true, shiftId: "sh1" });
    const opened = localShiftState(null, [shift("s1", 1, "open")]);
    expect(opened).toMatchObject({ open: true, shiftId: null, openKey: "s1", unsentChange: true });
    expect(localShiftState({ id: "sh1", openedAt: at(0) }, [shift("c", 1, "close")])).toMatchObject({ open: false });
    // Sent ones are in the server copy already: not applied twice.
    expect(localShiftState(null, [{ ...shift("s1", 1, "open"), status: "synced" }]).open).toBe(false);
  });

  it("require_shift blocks offline orders only while no shift is open here", () => {
    expect(shiftBlocksOrders(true, localShiftState(null, []))).toBe(true);
    expect(shiftBlocksOrders(true, localShiftState(null, [shift("s1", 1, "open")]))).toBe(false);
    expect(shiftBlocksOrders(false, localShiftState(null, []))).toBe(false);
  });

  it("tables opened on this device: label, bills, total; sent ones are no longer 'on this device'", () => {
    const list = [seated("a", 1, "seat-A", "t1", 10), seated("b", 2, "seat-A", "t1", 5.5), seated("c", 3, "seat-B", "t2", 7, { status: "synced" })];
    const map = localTableStates(list);
    expect([...map.keys()]).toEqual(["t1"]);
    expect(map.get("t1")).toMatchObject({ orders: 2, total: 15.5 });
    expect(localTableLabel(map.get("t1")!)).toBe("Open on this device · not synced · 2 bills");
  });

  it("more items join the newest unsent bill of that seating without a payment", () => {
    const paid = seated("a", 1, "seat-A", "t1", 10, { payments: [{ key: "pay-1111", method: "cash", amount: 10, reference: null, at: at(1) }] });
    expect(appendTarget([paid], "seat-A")).toBeNull();
    const open = seated("b", 2, "seat-A");
    expect(appendTarget([paid, open], "seat-A")?.key).toBe("b");
    expect(appendTarget([open], "seat-Z")).toBeNull();
  });
});

describe("conflict decision (another device opened the table)", () => {
  it("review codes", () => {
    expect(reviewCodeFor("table", true)).toBe("table_taken");
    expect(reviewCodeFor("table", false)).toBe("table_cleared");
    expect(reviewCodeFor("discount", false)).toBe("discount");
    expect(reviewCodeFor("menu", false)).toBe("menu");
  });

  it("table taken: add to its bill or another table; never 'create' silently on it; discard only for managers", () => {
    const f = { kind: "order" as const, code: "table_taken", hasOrder: false, tableOpen: true, dineIn: true };
    expect(reviewOptions(f, "manager")).toEqual(["add_to_table", "other_table", "discard"]);
    expect(reviewOptions(f, "staff")).toEqual(["add_to_table", "other_table"]);
    // Table cleared meanwhile (not open): only another (or the same, now free) table.
    expect(reviewOptions({ ...f, code: "table_cleared", tableOpen: false }, "staff")).toEqual(["other_table"]);
  });

  it("price change on a takeaway: create at today's price; a made order with a payment problem: checked", () => {
    expect(reviewOptions({ kind: "order", code: "price_changed", hasOrder: false, tableOpen: false, dineIn: false }, "staff")).toEqual(["create"]);
    expect(reviewOptions({ kind: "order", code: "price_changed", hasOrder: false, tableOpen: true, dineIn: true }, "staff")).toEqual(["add_to_table", "other_table", "create"]);
    // B9b: "checked" is owner/manager only (actor changed from staff to manager).
    expect(reviewOptions({ kind: "order", code: "payment", hasOrder: true, tableOpen: false, dineIn: false }, "manager")).toEqual(["checked"]);
  });

  it("shift and expense reviews: only the role that may do it marks it checked", () => {
    expect(reviewOptions({ kind: "shift_close", code: "shift_already_closed", hasOrder: false, tableOpen: false, dineIn: false }, "staff")).toEqual([]);
    expect(reviewOptions({ kind: "shift_close", code: "shift_already_closed", hasOrder: false, tableOpen: false, dineIn: false }, "manager")).toEqual(["checked"]);
    expect(reviewOptions({ kind: "expense", code: "category_gone", hasOrder: false, tableOpen: false, dineIn: false }, "manager")).toEqual([]);
    expect(reviewOptions({ kind: "expense", code: "category_gone", hasOrder: false, tableOpen: false, dineIn: false }, "owner")).toEqual(["checked"]);
  });

  it("add to the table's newest open, not fully paid bill; none = a new bill on that table", () => {
    const o = (id: string, status: string, payment_status: string, min: number) => ({ id, status, payment_status, created_at: at(min) });
    expect(pickAddTarget([o("a", "preparing", "unpaid", 1), o("b", "ready", "partial", 2), o("c", "new", "paid", 3)])).toBe("b");
    expect(pickAddTarget([o("a", "cancelled", "unpaid", 1), o("b", "merged", "unpaid", 2), o("c", "completed", "unpaid", 3)])).toBeNull();
    expect(pickAddTarget([])).toBeNull();
  });
});
