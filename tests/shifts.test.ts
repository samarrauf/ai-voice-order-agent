import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as shiftsGet, POST as shiftsPost } from "@/app/api/staff/shifts/route";
import { POST as payRoute } from "@/app/api/staff/record-payment/route";
import { POST as refundRoute } from "@/app/api/staff/refund/route";
import { POST as settingsRoute } from "@/app/api/staff/settings/route";
import { loadShift } from "@/lib/shifts-data";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// B6: shifts and cash drawer, against the live database. Needs migration 0034.
// Only throwaway "vitest-run-" restaurants; Napoli and Olive are never touched.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let B: string;
let C: string;
const ck: Record<string, string> = {};
let shiftA: string;
let category: string;

type Route = (r: Request) => Promise<Response>;
async function call(route: Route, body: Record<string, unknown> | null, cookie: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  const init: RequestInit = body === null ? { headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const res = await route(new Request("http://localhost/api/staff/x", init));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const get = (cookie: string | null) => call(shiftsGet, null, cookie);
const key = () => `vitest-key-${Math.random().toString(36).slice(2)}`;

async function order(rid: string, total: number): Promise<string> {
  const r = await db
    .from("orders")
    .insert({ restaurant_id: rid, fulfilment_type: "pickup", source: "walk_in", status: "new", notes: RUN_MARKER, subtotal: total, total })
    .select("id")
    .single();
  if (r.error) throw r.error;
  return r.data.id;
}
async function pay(rid: string, cookie: string, method: string, amount: number) {
  const id = await order(rid, amount);
  const r = await call(payRoute, { order_id: id, method, amount, idempotency_key: key() }, cookie);
  return { id, ...r };
}
const payRow = async (orderId: string) =>
  (await db.from("order_payments").select("*").eq("order_id", orderId).eq("kind", "payment").single()).data as any;
async function expense(rid: string, amount: number, paid_from: string, extra: Record<string, unknown> = {}) {
  const r = await db
    .from("expenses")
    .insert({ restaurant_id: rid, expense_date: new Date().toISOString().slice(0, 10), category_id: category, description: RUN_MARKER, amount, paid_from, ...extra });
  if (r.error) throw r.error;
}

beforeAll(async () => {
  const ids: string[] = [];
  for (const label of ["a", "b", "c"]) {
    const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-shifts-${label}`, currency: "GBP" }).select("id").single();
    if (r.error) throw r.error;
    ids.push(r.data.id);
  }
  [A, B, C] = ids;
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
  ck.ownerB = await staffCookie(B, "owner");
  ck.staffC = await staffCookie(C, "staff");
  ck.managerC = await staffCookie(C, "manager");
  expect((await db.rpc("ensure_default_expense_categories", { p_restaurant_id: A })).error).toBeNull();
  const cat = await db.from("expense_categories").select("id").eq("restaurant_id", A).limit(1).single();
  if (cat.error) throw cat.error;
  category = cat.data.id;
});

afterAll(async () => {
  for (const rid of [A, B, C]) {
    if (!rid) continue;
    await db.from("orders").delete().eq("restaurant_id", rid); // payments go with them
    await db.from("expenses").delete().eq("restaurant_id", rid);
    await db.from("shifts").delete().eq("restaurant_id", rid);
    await db.from("settings_audit").delete().eq("restaurant_id", rid);
    await db.from("restaurants").delete().eq("id", rid);
  }
});

describe("opening a shift", () => {
  it("needs a login; no shift yet", async () => {
    expect((await get(null)).status).toBe(401);
    expect((await call(shiftsPost, { action: "open", opening_float: 10 }, null)).status).toBe(401);
    const g = await get(ck.staff);
    expect(g.status).toBe(200);
    expect(g.json.shift).toBeNull();
  });

  it("refuses a bad float, and a restaurant_id of another restaurant", async () => {
    expect((await call(shiftsPost, { action: "open", opening_float: -5 }, ck.staff)).status).toBe(400);
    expect((await call(shiftsPost, { action: "open", opening_float: 1.234 }, ck.staff)).status).toBe(400);
    expect((await call(shiftsPost, { action: "open", opening_float: 10, restaurant_id: B }, ck.staff)).status).toBe(403);
  });

  it("staff can open a shift; a second open shift is refused", async () => {
    const r = await call(shiftsPost, { action: "open", opening_float: 50, notes: "morning" }, ck.staff);
    expect(r.status).toBe(201);
    shiftA = r.json.shift_id;
    const again = await call(shiftsPost, { action: "open", opening_float: 5 }, ck.manager);
    expect(again.status).toBe(409);
    expect(again.json.code).toBe("already_open");
    const rows = await db.from("shifts").select("status, opening_float, opened_by, notes").eq("restaurant_id", A);
    expect(rows.data).toHaveLength(1);
    expect(rows.data![0]).toMatchObject({ status: "open", notes: "morning" });
    expect(Number(rows.data![0].opening_float)).toBe(50);
    expect(rows.data![0].opened_by).toBeTruthy();
  });

  it("two shifts opened at the same moment: exactly one wins", async () => {
    const results = await Promise.all(
      [0, 1, 2, 3, 4].map((i) => call(shiftsPost, { action: "open", opening_float: 10 + i }, i % 2 ? ck.staffC : ck.managerC)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409 && r.json.code === "already_open")).toHaveLength(4);
    const open = await db.from("shifts").select("id").eq("restaurant_id", C).eq("status", "open");
    expect(open.data).toHaveLength(1);
  });
});

describe("expected cash", () => {
  const orders: Record<string, string> = {};

  beforeAll(async () => {
    // Before the shift: an earlier drawer expense must NOT count.
    await expense(A, 99, "drawer_cash", { created_at: new Date(Date.now() - 3 * 3600_000).toISOString() });
    const cash1 = await pay(A, ck.staff, "cash", 30);
    const card = await pay(A, ck.staff, "card", 20.1);
    const cash2 = await pay(A, ck.staff, "cash", 15);
    const online = await pay(A, ck.manager, "online", 10.2);
    for (const p of [cash1, card, cash2, online]) expect(p.status).toBe(201);
    orders.cash1 = cash1.id;
    orders.card = card.id;
    const refund = await call(refundRoute, { order_id: cash2.id, method: "cash", amount: 5, reason: "Cold food", idempotency_key: key() }, ck.manager);
    expect(refund.status).toBe(201);
    await expense(A, 7, "drawer_cash");
    await expense(A, 100, "bank"); // not from the drawer
    await expense(A, 3, "drawer_cash", { voided_at: new Date().toISOString(), void_reason: "mistake" }); // voided
  });

  it("every payment and refund during the shift is on the shift", async () => {
    const rows = await db.from("order_payments").select("kind, shift_id").eq("restaurant_id", A);
    expect(rows.data).toHaveLength(5);
    for (const r of rows.data!) expect(r.shift_id).toBe(shiftA);
  });

  it("= float + cash payments - cash refunds - drawer expenses; card/online apart", async () => {
    const g = await get(ck.manager);
    expect(g.status).toBe(200);
    expect(g.json.shift.id).toBe(shiftA);
    const t = g.json.totals;
    expect(Number(t.opening_float)).toBe(50);
    expect(Number(t.cash_payments)).toBe(45);
    expect(Number(t.cash_refunds)).toBe(5);
    expect(Number(t.drawer_expenses)).toBe(7);
    expect(Number(t.expected_cash)).toBe(83); // 50 + 45 - 5 - 7
    expect(Number(t.methods.card.net)).toBe(20.1);
    expect(Number(t.methods.online.net)).toBe(10.2);
    expect(Number(t.methods.cash.net)).toBe(40);
    expect(Number(t.payment_count)).toBe(4);
    expect(Number(t.refund_count)).toBe(1);
  });

  it("staff see the open shift but not the expected cash", async () => {
    const g = await get(ck.staff);
    expect(g.json.shift.id).toBe(shiftA);
    expect(g.json.totals).toBeNull();
  });
});

describe("closing a shift", () => {
  it("staff cannot close; another restaurant cannot close it", async () => {
    expect((await call(shiftsPost, { action: "close", shift_id: shiftA, counted_cash: 80 }, ck.staff)).status).toBe(403);
    const b = await call(shiftsPost, { action: "close", shift_id: shiftA, counted_cash: 80 }, ck.ownerB);
    expect(b.status).toBe(404);
    expect((await db.from("shifts").select("status").eq("id", shiftA).single()).data?.status).toBe("open");
  });

  it("manager closes with the real count: expected, counted and difference (short) are saved", async () => {
    const r = await call(shiftsPost, { action: "close", shift_id: shiftA, counted_cash: 80, notes: "3 short" }, ck.manager);
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ success: true, expected_cash: 83, counted_cash: 80, difference: -3 });
    const row = (await db.from("shifts").select("*").eq("id", shiftA).single()).data as any;
    expect(row.status).toBe("closed");
    expect(row.closed_by).toBeTruthy();
    expect(row.closed_at).toBeTruthy();
    expect(Number(row.expected_cash)).toBe(83);
    expect(Number(row.difference)).toBe(-3);
    expect(row.notes).toBe("3 short");
    expect(Number(row.totals.expected_cash)).toBe(83);
  });

  it("a closed shift cannot be closed again or changed", async () => {
    const again = await call(shiftsPost, { action: "close", shift_id: shiftA, counted_cash: 83 }, ck.owner);
    expect(again.status).toBe(409);
    expect(again.json.code).toBe("already_closed");
    const upd = await db.from("shifts").update({ counted_cash: 83 }).eq("id", shiftA);
    expect(upd.error?.message).toMatch(/shift_closed/);
  });

  it("no new payment lands on the closed shift", async () => {
    const p = await pay(A, ck.staff, "cash", 4);
    expect(p.status).toBe(201); // require_shift is off: allowed, but on no shift
    expect((await payRow(p.id)).shift_id).toBeNull();
    // Even written straight to the table, a closed shift is refused.
    const o = await order(A, 2);
    const direct = await db.from("order_payments").insert({ restaurant_id: A, order_id: o, method: "cash", amount: 2, shift_id: shiftA });
    expect(direct.error?.message).toMatch(/shift_closed/);
    const totals = (await db.from("shifts").select("expected_cash").eq("id", shiftA).single()).data;
    expect(Number(totals?.expected_cash)).toBe(83);
  });
});

describe("require_shift", () => {
  it("only the owner can switch it on (with an audit row)", async () => {
    const body = { section: "shifts", values: { require_shift: true } };
    expect((await call(settingsRoute, body, ck.manager)).status).toBe(403);
    expect((await call(settingsRoute, body, ck.staff)).status).toBe(403);
    expect((await call(settingsRoute, body, ck.owner)).status).toBe(200);
    expect((await db.from("restaurants").select("require_shift").eq("id", A).single()).data?.require_shift).toBe(true);
    const audit = await db.from("settings_audit").select("changes").eq("restaurant_id", A).eq("section", "shifts");
    expect(audit.data).toHaveLength(1);
  });

  it("no open shift: payment refused with a clear message, nothing recorded", async () => {
    const p = await pay(A, ck.staff, "card", 9);
    expect(p.status).toBe(409);
    expect(p.json.code).toBe("shift_required");
    expect(p.json.error).toMatch(/open a shift/i);
    const rows = await db.from("order_payments").select("id").eq("order_id", p.id);
    expect(rows.data).toHaveLength(0);
    expect((await db.from("orders").select("payment_status").eq("id", p.id).single()).data?.payment_status).toBe("unpaid");
  });

  it("the database refuses it too (a shift closed a moment before the check)", async () => {
    const o = await order(A, 3);
    const direct = await db.from("order_payments").insert({ restaurant_id: A, order_id: o, method: "cash", amount: 3 });
    expect(direct.error?.message).toMatch(/shift_required/);
  });

  // B9b (owner's decision): cash comes out of the drawer, so with require_shift on a cash refund needs an open shift.
  it("a cash refund without a shift is refused with a clear message, nothing recorded", async () => {
    const id = (await db.from("order_payments").select("order_id").eq("restaurant_id", A).eq("amount", 4).single()).data!.order_id;
    const r = await call(refundRoute, { order_id: id, method: "cash", amount: 1, reason: "Price fix", idempotency_key: key() }, ck.owner);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("shift_required");
    expect(r.json.error).toMatch(/open a shift/i);
    expect((await db.from("order_payments").select("id").eq("order_id", id).eq("kind", "refund")).data).toHaveLength(0);
  });

  it("after opening a shift the payment goes through and is on the new shift", async () => {
    const open = await call(shiftsPost, { action: "open", opening_float: 0 }, ck.staff);
    expect(open.status).toBe(201);
    const p = await pay(A, ck.staff, "card", 9);
    expect(p.status).toBe(201);
    expect((await payRow(p.id)).shift_id).toBe(open.json.shift_id);
  });
});

describe("tenant isolation", () => {
  it("restaurant B sees none of A's shifts and its payments never land on them", async () => {
    const g = await get(ck.ownerB);
    expect(g.json.shift).toBeNull();
    expect(await loadShift(B, shiftA)).toBeNull();
    expect((await loadShift(A, shiftA))?.id).toBe(shiftA);
    const p = await pay(B, ck.ownerB, "cash", 6);
    expect(p.status).toBe(201);
    expect((await payRow(p.id)).shift_id).toBeNull();
    const openA = (await db.from("shifts").select("id").eq("restaurant_id", A).eq("status", "open").single()).data!.id;
    const o = await order(B, 2);
    const direct = await db.from("order_payments").insert({ restaurant_id: B, order_id: o, method: "cash", amount: 2, shift_id: openA });
    expect(direct.error?.message).toMatch(/shift_closed/);
  });

  it("the public (anon) key cannot read shifts or run the shift functions", async () => {
    const { createClient } = await import("@supabase/supabase-js");
    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
    const read = await anon.from("shifts").select("id").eq("restaurant_id", A);
    expect(read.data ?? []).toHaveLength(0);
    const rpc = await anon.rpc("shift_totals", { p_restaurant_id: A, p_shift_id: shiftA });
    expect(rpc.error?.code).toBe("42501");
    const open = await anon.rpc("open_shift_tx", { p_restaurant_id: B, p_staff_id: A, p_opening_float: 1, p_notes: null });
    expect(open.error?.code).toBe("42501");
  });
});
