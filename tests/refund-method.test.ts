import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as shiftsGet, POST as shiftsPost } from "@/app/api/staff/shifts/route";
import { POST as payRoute } from "@/app/api/staff/record-payment/route";
import { POST as refundRoute } from "@/app/api/staff/refund/route";
import { POST as cancelRoute } from "@/app/api/staff/cancel-order/route";
import { pence } from "@/lib/order-pricing";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// B9b: a refund goes back the way the money came in, per method, never above what that
// method paid; only a cash refund comes out of the drawer; with require_shift on a cash
// refund needs an open shift; without a shift the refund event is marked no_shift.
// Needs migration 0038. Only throwaway "vitest-run-" restaurants.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
const ck: Record<string, string> = {};

type Route = (r: Request) => Promise<Response>;
async function call(route: Route, body: Record<string, unknown> | null, cookie: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body === null ? { headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const res = await route(new Request("http://localhost/api/staff/x", init));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const key = () => `vitest-key-${Math.random().toString(36).slice(2)}`;
const REASON = "Customer complaint";

/** An order paid with the given payments, e.g. [["cash", 5], ["card", 8.5]]. */
async function paidOrder(payments: [string, number][]) {
  const total = payments.reduce((n, [, a]) => n + pence(a), 0) / 100;
  const r = await db
    .from("orders")
    .insert({ restaurant_id: A, fulfilment_type: "pickup", source: "walk_in", status: "new", notes: RUN_MARKER, subtotal: total, total })
    .select("id")
    .single();
  if (r.error) throw r.error;
  for (const [method, amount] of payments) {
    const p = await call(payRoute, { order_id: r.data.id, method, amount, idempotency_key: key() }, ck.staff);
    expect(p.status).toBe(201);
  }
  return r.data.id as string;
}
const refund = (id: string, method: string, amount: number, k = key(), cookie = ck.manager) =>
  call(refundRoute, { order_id: id, method, amount, reason: REASON, idempotency_key: k }, cookie);
const refunds = async (id: string) =>
  ((await db.from("order_payments").select("*").eq("order_id", id).eq("kind", "refund").order("method")).data ?? []) as any[];
const refundEvents = async (id: string) =>
  ((await db.from("order_events").select("detail").eq("order_id", id).eq("event", "refunded")).data ?? []).map((e: any) => e.detail);
const orderRow = async (id: string) => (await db.from("orders").select("*").eq("id", id).single()).data as any;
const setRequireShift = async (on: boolean) => {
  const r = await db.from("restaurants").update({ require_shift: on }).eq("id", A);
  if (r.error) throw r.error;
};
async function closeOpenShift() {
  const g = await call(shiftsGet, null, ck.manager);
  if (g.json.shift) {
    const c = await call(shiftsPost, { action: "close", shift_id: g.json.shift.id, counted_cash: 0 }, ck.manager);
    expect(c.status).toBe(200);
  }
}

beforeAll(async () => {
  const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-refund-method`, currency: "GBP" }).select("id").single();
  if (r.error) throw r.error;
  A = r.data.id;
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
});

afterAll(async () => {
  if (!A) return;
  await db.from("orders").delete().eq("restaurant_id", A);
  await db.from("shifts").delete().eq("restaurant_id", A);
  await db.from("restaurants").delete().eq("id", A);
});

describe("refund method follows the payment", () => {
  it("a card order cannot be refunded in cash (409), and nothing is recorded", async () => {
    const id = await paidOrder([["card", 12]]);
    const r = await refund(id, "cash", 2);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("method_mismatch");
    expect(r.json.error).toMatch(/card/i);
    expect(await refunds(id)).toHaveLength(0);
    expect((await refund(id, "card", 2)).status).toBe(201);
    expect((await refunds(id)).map((p) => p.method)).toEqual(["card"]);
  });

  it("split payment: each method up to its own amount, then nothing more", async () => {
    const id = await paidOrder([["cash", 5], ["card", 8.5]]);
    const tooMuchCash = await refund(id, "cash", 6);
    expect(tooMuchCash.status).toBe(400);
    expect(tooMuchCash.json.code).toBe("method_overrefund");
    expect((await refund(id, "cash", 5)).status).toBe(201);
    expect((await refund(id, "cash", 0.01)).status).toBe(409); // cash is used up
    expect((await refund(id, "card", 8.51)).status).toBe(400);
    expect((await refund(id, "card", 8.5)).status).toBe(201);
    const row = await orderRow(id);
    expect(row.payment_status).toBe("refunded");
    expect(Number(row.refunded_amount)).toBe(13.5);
  });

  it("race: four cash refunds at once never go above the cash that was paid", async () => {
    const id = await paidOrder([["cash", 5], ["card", 10]]);
    const results = await Promise.all([0, 1, 2, 3].map(() => refund(id, "cash", 3)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const cash = (await refunds(id)).filter((p) => p.method === "cash").reduce((n, p) => n + pence(p.amount), 0);
    expect(cash).toBe(300);
  });

  it("idempotency: the same key refunds once", async () => {
    const id = await paidOrder([["card", 9]]);
    const k = key();
    const results = await Promise.all([refund(id, "card", 4, k), refund(id, "card", 4, k)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await refunds(id)).toHaveLength(1);
  });

  it("only a cash refund lowers the drawer's expected cash", async () => {
    await closeOpenShift();
    await setRequireShift(false);
    const open = await call(shiftsPost, { action: "open", opening_float: 20 }, ck.manager);
    expect(open.status).toBe(201);
    const cardId = await paidOrder([["card", 10]]);
    const cashId = await paidOrder([["cash", 10]]);
    const before = Number((await call(shiftsGet, null, ck.manager)).json.totals.expected_cash);
    expect(before).toBe(30);
    expect((await refund(cardId, "card", 4)).status).toBe(201);
    expect((await refund(cardId, "cash", 4)).status).toBe(409);
    expect(Number((await call(shiftsGet, null, ck.manager)).json.totals.expected_cash)).toBe(30);
    expect((await refund(cashId, "cash", 4)).status).toBe(201);
    expect(Number((await call(shiftsGet, null, ck.manager)).json.totals.expected_cash)).toBe(26);
    expect((await refundEvents(cashId))[0]).toMatchObject({ method: "cash", no_shift: false });
    await closeOpenShift();
  });
});

describe("cancel and refund", () => {
  it("a split order: one method is refused, 'original' refunds each payment its own way", async () => {
    const id = await paidOrder([["cash", 5], ["card", 8.5]]);
    const wrong = await call(cancelRoute, { order_id: id, reason: REASON, refund_method: "cash", idempotency_key: key() }, ck.manager);
    expect(wrong.status).toBe(409);
    expect(wrong.json.code).toBe("method_mismatch");
    expect((await orderRow(id)).status).toBe("new");
    const ok = await call(cancelRoute, { order_id: id, reason: REASON, refund_method: "original", idempotency_key: key() }, ck.manager);
    expect(ok.status).toBe(200);
    expect(ok.json.refunded).toBe(13.5);
    const rows = await refunds(id);
    expect(rows.map((p) => [p.method, Number(p.amount)])).toEqual([["card", 8.5], ["cash", 5]]);
    const row = await orderRow(id);
    expect(row).toMatchObject({ status: "cancelled", payment_status: "refunded" });
    expect(Number(row.paid_amount)).toBe(0);
  });

  it("a single-method order: the same method works, another one does not", async () => {
    const id = await paidOrder([["card", 7]]);
    expect((await call(cancelRoute, { order_id: id, reason: REASON, refund_method: "cash", idempotency_key: key() }, ck.owner)).status).toBe(409);
    const ok = await call(cancelRoute, { order_id: id, reason: REASON, refund_method: "card", idempotency_key: key() }, ck.owner);
    expect(ok.status).toBe(200);
    expect((await refunds(id)).map((p) => p.method)).toEqual(["card"]);
  });
});

describe("cash refund and the shift", () => {
  it("require_shift on, no open shift: a cash refund is refused with a clear message", async () => {
    await closeOpenShift();
    const id = await paidOrder([["cash", 6], ["card", 6]]);
    await setRequireShift(true);
    try {
      const r = await refund(id, "cash", 2);
      expect(r.status).toBe(409);
      expect(r.json.code).toBe("shift_required");
      expect(r.json.error).toMatch(/open a shift/i);
      const c = await call(cancelRoute, { order_id: id, reason: REASON, refund_method: "original", idempotency_key: key() }, ck.manager);
      expect(c.status).toBe(409);
      expect(c.json.code).toBe("shift_required");
      expect((await orderRow(id)).status).toBe("new");
      expect(await refunds(id)).toHaveLength(0);
      // A card refund does not touch the drawer: allowed, marked no_shift.
      expect((await refund(id, "card", 2)).status).toBe(201);
      expect((await refundEvents(id))[0]).toMatchObject({ method: "card", no_shift: true });
    } finally {
      await setRequireShift(false);
    }
  });

  it("require_shift off, no open shift: the cash refund goes through, marked no_shift", async () => {
    await closeOpenShift();
    const id = await paidOrder([["cash", 6]]);
    const r = await refund(id, "cash", 2);
    expect(r.status).toBe(201);
    expect((await refunds(id))[0].shift_id).toBeNull();
    expect((await refundEvents(id))[0]).toMatchObject({ method: "cash", no_shift: true });
  });
});
