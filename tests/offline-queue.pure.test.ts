import { describe, expect, it } from "vitest";
import {
  bannerFor,
  formatLocalNumber,
  memoryStore,
  offlineReceiptText,
  outcomeFor,
  pendingCount,
  requestFor,
  SHIFT_BLOCKED,
  staleKeys,
  syncQueue,
  toQueueLines,
  type OfflineLine,
  type OfflineOrderEntry,
  type OfflinePaymentEntry,
  type QueueEntry,
  type SendOutcome,
} from "@/lib/offline-queue";

// P10: the device queue (network-free). The live server side is in tests/offline-sync.test.ts.

const RID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
let n = 0;

function order(extra: Partial<OfflineOrderEntry> = {}): OfflineOrderEntry {
  n++;
  return {
    kind: "order",
    key: `key-order-${String(n).padStart(4, "0")}`,
    restaurantId: RID,
    createdAt: `2026-12-05T10:${String(n).padStart(2, "0")}:00.000Z`,
    status: "pending",
    attempts: 0,
    lastError: null,
    syncedAt: null,
    localNumber: formatLocalNumber(n),
    where: "Takeaway",
    order: {
      order_type: "takeaway",
      table_session_id: null,
      customer_name: null,
      customer_phone: null,
      discount: { type: "none", value: 0, reason: null },
      notes: null,
      items: [{ menu_item_id: "11111111-1111-4111-8111-111111111111", size_name: null, quantity: 2, options: [] }],
    },
    lines: [{ name: "Margherita", sizeName: "Large", options: ["Extra cheese"], quantity: 2, lineTotal: 21.2 }],
    bill: { subtotal: 21.2, discount: 0, service_charge: 0, tax: 3.53, rounding: 0, total: 21.2 },
    payments: [],
    serverOrderId: null,
    serverOrderNumber: null,
    ...extra,
  };
}
function payment(extra: Partial<OfflinePaymentEntry> = {}): OfflinePaymentEntry {
  n++;
  const key = `key-pay-${String(n).padStart(4, "0")}`;
  return {
    kind: "payment",
    key,
    restaurantId: RID,
    createdAt: `2026-12-05T10:${String(n).padStart(2, "0")}:00.000Z`,
    status: "pending",
    attempts: 0,
    lastError: null,
    syncedAt: null,
    orderId: "22222222-2222-4222-8222-222222222222",
    orderNumber: "A100",
    payment: { key, method: "cash", amount: 5, reference: null, at: "2026-12-05T10:00:00.000Z" },
    ...extra,
  };
}

const COST = /cost|profit/i;
function costKeys(v: unknown, path = ""): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => costKeys(x, `${path}[${i}]`));
  if (v && typeof v === "object")
    return Object.entries(v).flatMap(([k, x]) => [...(COST.test(k) ? [`${path}.${k}`] : []), ...costKeys(x, `${path}.${k}`)]);
  return [];
}

describe("local numbers", () => {
  it("are OFF- plus four digits", () => {
    expect(formatLocalNumber(1)).toBe("OFF-0001");
    expect(formatLocalNumber(42)).toBe("OFF-0042");
    expect(formatLocalNumber(12345)).toBe("OFF-12345");
    expect(formatLocalNumber(0)).toBe("OFF-0001");
  });
});

describe("the queue", () => {
  it("counts only this restaurant's unsent entries", async () => {
    const entries: QueueEntry[] = [order(), order(), order({ status: "synced" }), order({ restaurantId: OTHER }), payment()];
    expect(pendingCount(entries, RID)).toBe(3);
    expect(pendingCount(entries, OTHER)).toBe(1);
  });

  it("each order carries its own key into the request, and every payment its own key", () => {
    const e = order({ payments: [{ key: "pay-key-001", method: "card", amount: 10, reference: "T1", at: "x" }] });
    const r = requestFor(e);
    expect(r.url).toBe("/api/staff/offline-sync");
    expect(r.body.client_key).toBe(e.key);
    expect(r.body.local_number).toBe(e.localNumber);
    expect(r.body.client_total).toBe(21.2);
    expect(r.body.payments).toEqual([{ key: "pay-key-001", method: "card", amount: 10, reference: "T1" }]);
    const p = payment();
    const rp = requestFor(p);
    // P10b: payments go through offline-sync too (device id in the audit); the payment key is the client key.
    expect(rp.url).toBe("/api/staff/offline-sync");
    expect(rp.body.action).toBe("payment");
    expect(rp.body.client_key).toBe(p.payment.key);
    expect((rp.body.payment as { key: string }).key).toBe(p.payment.key);
    expect(rp.body.order_id).toBe(p.orderId);
  });
});

describe("syncQueue", () => {
  it("sends one by one, oldest first, and a synced entry is never sent again (idempotent)", async () => {
    const a = order();
    const b = order();
    const store = memoryStore([b, a]);
    const seen: string[] = [];
    const send = async (e: QueueEntry): Promise<SendOutcome> => {
      seen.push(e.key);
      return { type: "synced", orderId: `id-${e.key}`, orderNumber: `N-${e.key.slice(-2)}` };
    };
    const r1 = await syncQueue(store, RID, send);
    expect(r1.synced).toBe(2);
    expect(seen).toEqual([a.key, b.key]);
    const after = (await store.get(a.key)) as OfflineOrderEntry;
    expect(after.status).toBe("synced");
    expect(after.serverOrderId).toBe(`id-${a.key}`);
    expect(after.serverOrderNumber).toBeTruthy();

    const r2 = await syncQueue(store, RID, send);
    expect(r2.synced).toBe(0);
    expect(seen).toHaveLength(2);
  });

  it("one failure does not stop the rest (partial failure)", async () => {
    const [a, b, c, d] = [order(), order(), order(), payment()];
    const store = memoryStore([a, b, c, d]);
    const send = async (e: QueueEntry): Promise<SendOutcome> => {
      if (e.key === a.key) return { type: "rejected", error: "invalid body" };
      if (e.key === b.key) return { type: "retry", error: "server answered 500" };
      if (e.key === c.key) return { type: "needs_review", reason: "price changed" };
      throw new Error("boom"); // an unexpected throw is a retry, not a crash
    };
    const r = await syncQueue(store, RID, send);
    expect(r).toMatchObject({ synced: 0, review: 1, rejected: 1, retry: 2, stopped: null });
    expect((await store.get(a.key))!.status).toBe("rejected");
    expect((await store.get(b.key))!.status).toBe("pending");
    expect((await store.get(b.key))!.lastError).toBe("server answered 500");
    expect((await store.get(c.key))!.status).toBe("needs_review");
    expect((await store.get(d.key))!.status).toBe("pending");
    expect((await store.get(d.key))!.attempts).toBe(1);
  });

  it("no network stops the run and keeps everything", async () => {
    const [a, b] = [order(), order()];
    const store = memoryStore([a, b]);
    let calls = 0;
    const r = await syncQueue(store, RID, async () => {
      calls++;
      return { type: "offline" };
    });
    expect(r.stopped).toBe("offline");
    expect(calls).toBe(1);
    expect((await store.list()).every((e) => e.status === "pending" && e.attempts === 0)).toBe(true);
  });

  it("an expired login stops the run; the data stays for after the next login", async () => {
    const [a, b] = [order(), order()];
    const store = memoryStore([a, b]);
    const r = await syncQueue(store, RID, async () => ({ type: "login" }));
    expect(r.stopped).toBe("login");
    expect(await store.list()).toHaveLength(2);
    expect(pendingCount(await store.list(), RID)).toBe(2);
  });

  it("never sends another restaurant's entries", async () => {
    const mine = order();
    const theirs = order({ restaurantId: OTHER });
    const store = memoryStore([mine, theirs]);
    const seen: string[] = [];
    await syncQueue(store, RID, async (e) => {
      seen.push(e.key);
      return { type: "synced" };
    });
    expect(seen).toEqual([mine.key]);
    expect((await store.get(theirs.key))!.status).toBe("pending");
  });

  it("a payment added while the order was being sent goes out on the next run", async () => {
    const a = order();
    const store = memoryStore([a]);
    let calls = 0;
    const send = async (e: QueueEntry): Promise<SendOutcome> => {
      calls++;
      if (calls === 1) {
        const latest = (await store.get(e.key)) as OfflineOrderEntry;
        await store.put({ ...latest, payments: [{ key: "pay-late-001", method: "cash", amount: 5, reference: null, at: "x" }] });
      }
      return { type: "synced", orderId: "order-1", orderNumber: "A1" };
    };
    await syncQueue(store, RID, send);
    const mid = (await store.get(a.key)) as OfflineOrderEntry;
    expect(mid.status).toBe("pending");
    expect(mid.payments).toHaveLength(1);
    expect(mid.serverOrderNumber).toBe("A1");
    await syncQueue(store, RID, send);
    expect((await store.get(a.key))!.status).toBe("synced");
    expect(calls).toBe(2);
  });

  it("reports a shift block so the banner can say so", async () => {
    const store = memoryStore([order()]);
    const r = await syncQueue(store, RID, async () => ({ type: "retry", error: SHIFT_BLOCKED }));
    expect(r.blocked).toBe(SHIFT_BLOCKED);
  });
});

describe("outcomeFor", () => {
  const e = order();
  const p = payment();
  it("maps the server's answers", () => {
    expect(outcomeFor(e, 401, { success: false })).toEqual({ type: "login" });
    expect(outcomeFor(e, 403, { error: "password_change_required" })).toEqual({ type: "login" });
    expect(outcomeFor(e, 403, { error: "this login belongs to a different restaurant" }).type).toBe("rejected");
    expect(outcomeFor(e, 409, { code: "shift_required", error: "x" })).toMatchObject({ type: "retry", error: SHIFT_BLOCKED });
    expect(outcomeFor(e, 500, { error: "db" })).toEqual({ type: "retry", error: "db" });
    expect(outcomeFor(e, 400, { error: "invalid body" })).toEqual({ type: "rejected", error: "invalid body" });
    expect(outcomeFor(e, 201, { success: true, status: "synced", order_id: "o1", order_number: "A7" })).toEqual({
      type: "synced",
      orderId: "o1",
      orderNumber: "A7",
      shiftId: null,
      expenseId: null,
      expectedCash: null,
      difference: null,
    });
    expect(outcomeFor(e, 200, { success: true, duplicate: true, status: "synced", order_id: "o1", order_number: "A7" }).type).toBe("synced");
    expect(outcomeFor(e, 201, { success: true, status: "needs_review", review_reason: "price changed" })).toMatchObject({
      type: "needs_review",
      reason: "price changed",
    });
    expect(outcomeFor(e, 200, { success: true, status: "discarded" }).type).toBe("rejected");
    expect(outcomeFor(p, 201, { success: true })).toEqual({ type: "synced" });
    expect(outcomeFor(p, 200, { success: true, duplicate: true })).toEqual({ type: "synced" });
    expect(outcomeFor(p, 409, { error: "this order is already fully paid" }).type).toBe("rejected");
  });
});

describe("offline banner", () => {
  const base = { online: true, pending: 0, review: 0, rejected: 0, needsLogin: false, syncing: false, blocked: null };
  it("is hidden when all is well", () => {
    expect(bannerFor(base)).toBeNull();
  });
  it("says Offline and counts the pending orders", () => {
    expect(bannerFor({ ...base, online: false })).toEqual({ tone: "offline", text: "Offline · new orders are saved on this device" });
    expect(bannerFor({ ...base, online: false, pending: 3 })?.text).toBe("Offline · new orders are saved on this device · 3 pending");
  });
  it("asks to log in again when the login ended offline", () => {
    expect(bannerFor({ ...base, pending: 2, needsLogin: true })).toMatchObject({
      tone: "warning",
      text: "2 pending · log in again to send them",
      action: { href: "/dashboard/login" },
    });
  });
  it("shows sending, shift block, review and refused states", () => {
    expect(bannerFor({ ...base, pending: 1, syncing: true })?.text).toBe("Sending 1 pending…");
    expect(bannerFor({ ...base, pending: 1, blocked: SHIFT_BLOCKED })?.text).toContain(SHIFT_BLOCKED);
    expect(bannerFor({ ...base, pending: 4 })?.text).toBe("4 pending · will be sent shortly");
    expect(bannerFor({ ...base, review: 1 })).toMatchObject({ text: "1 offline order needs review", action: { href: "/dashboard/pos#offline-review" } });
    expect(bannerFor({ ...base, review: 2 })?.text).toBe("2 offline orders need review");
    expect(bannerFor({ ...base, rejected: 1 })?.tone).toBe("warning");
  });
});

describe("no cost or profit on the device", () => {
  it("toQueueLines keeps only display fields", () => {
    const withCost = [{ name: "Dish", sizeName: null, options: [], quantity: 1, lineTotal: 10, cost: { unit_cost: 4 }, profit: 6, line_cost: 4 }];
    const lines = toQueueLines(withCost as unknown as OfflineLine[]);
    expect(lines).toEqual([{ name: "Dish", sizeName: null, options: [], quantity: 1, lineTotal: 10 }]);
    expect(costKeys(lines)).toEqual([]);
  });
  it("queue entries and requests have no cost/profit keys", () => {
    const e = order({ payments: [{ key: "pay-key-002", method: "cash", amount: 5, reference: null, at: "x" }] });
    expect(costKeys(e)).toEqual([]);
    expect(costKeys(requestFor(e))).toEqual([]);
    expect(costKeys(requestFor(payment()))).toEqual([]);
  });
});

describe("80mm provisional receipt", () => {
  it("is plain text from the queued data, 42 characters wide", () => {
    const e = order({ localNumber: "OFF-0007", payments: [{ key: "pay-key-003", method: "cash", amount: 20, reference: null, at: "x" }] });
    const text = offlineReceiptText(e, "Napoli Test", "GBP", "Europe/London");
    expect(text).toContain("PROVISIONAL RECEIPT (OFFLINE)");
    expect(text).toContain("OFF-0007");
    expect(text).toContain("2 x Margherita (Large)");
    expect(text).toContain("+ Extra cheese");
    expect(text).toMatch(/TOTAL\s+£21\.20/);
    expect(text).toMatch(/Paid \(cash\)\s+£20\.00/);
    expect(text).toMatch(/Balance\s+£1\.20/);
    expect(text).toContain("Final bill will be printed");
    expect(text).not.toMatch(/cost|profit/i);
    for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(42);
  });
});

describe("staleKeys", () => {
  it("forgets old sent entries but never a pending one", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    const old = "2026-12-05T10:00:00.000Z";
    const entries: QueueEntry[] = [
      order({ status: "pending", createdAt: "2026-11-01T00:00:00.000Z" }),
      order({ status: "synced", syncedAt: old }),
      order({ status: "synced", syncedAt: "2026-12-07T11:00:00.000Z" }),
      order({ status: "rejected", createdAt: old }),
    ];
    const stale = staleKeys(entries, now);
    expect(stale).toEqual([entries[1].key]);
  });
});
