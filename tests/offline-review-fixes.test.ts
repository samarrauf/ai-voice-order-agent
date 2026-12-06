import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { POST as syncRoute } from "@/app/api/staff/offline-sync/route";
import { POST as seatRoute } from "@/app/api/staff/seat-table/route";
import { BILL_SETTINGS_SELECT, computeBill, type BillSettingsRow } from "@/lib/order-pricing";
import { requestFor, type OfflineOrderEntry } from "@/lib/offline-queue";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// Phase B review: money taken offline must never vanish when a review is resolved or discarded.
// Live database, one throwaway "vitest-run-" restaurant (Napoli and Olive are never touched).

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let dishId: string;
const tables: Record<string, string> = {};
const ck: Record<string, string> = {};
const DEVICE = `vitest-dev-${randomUUID().slice(0, 8)}`;
let n = 0;

async function call(body: Record<string, unknown>, cookie: string) {
  const res = await syncRoute(new Request("http://localhost/api/staff/x", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) }));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
async function seatOnServer(table: string) {
  const res = await seatRoute(
    new Request("http://localhost/api/staff/seat-table", { method: "POST", headers: { "content-type": "application/json", cookie: ck.staff }, body: JSON.stringify({ table_id: tables[table], party_size: 2 }) }),
  );
  expect(res.status).toBe(201);
}
const dineTotal = async () => {
  const s = (await db.from("restaurants").select(BILL_SETTINGS_SELECT).eq("id", A).single()).data as unknown as BillSettingsRow;
  const b = computeBill(1250, "dine_in", s, null);
  if (!b.ok) throw new Error(b.error);
  return b.bill.totalPence / 100;
};
/** An offline dine-in order for `table` with a cash payment of the full bill. */
async function paidOfflineOrder(table: string): Promise<OfflineOrderEntry> {
  const total = await dineTotal();
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  return {
    key: `vitest-key-${randomUUID()}`,
    restaurantId: A,
    deviceId: DEVICE,
    createdAt: at,
    status: "pending",
    attempts: 0,
    lastError: null,
    syncedAt: null,
    kind: "order",
    localNumber: `OFF-${String(++n).padStart(4, "0")}`,
    where: "test",
    order: {
      order_type: "dine_in",
      table_session_id: null,
      seat: { table_id: tables[table], table_number: table, party_size: 2, seat_key: `vitest-seat-${randomUUID()}` },
      customer_name: null,
      customer_phone: null,
      discount: { type: "none", value: 0, reason: null },
      notes: RUN_MARKER,
      items: [{ menu_item_id: dishId, size_name: null, quantity: 1, options: [] }],
    },
    lines: [{ name: "Vitest Dish", sizeName: null, options: [], quantity: 1, lineTotal: 0 }],
    bill: { subtotal: 0, discount: 0, service_charge: 0, tax: 0, rounding: 0, total },
    payments: [{ key: `vitest-pay-${randomUUID()}`, method: "cash", amount: total, reference: null, at }],
    serverOrderId: null,
    serverOrderNumber: null,
  };
}
const sub = async (key: string) => (await db.from("offline_submissions").select("*").eq("restaurant_id", A).eq("client_key", key).maybeSingle()).data as any;

beforeAll(async () => {
  const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-offrev`, currency: "GBP", tax_rate_percent: 20, service_charge_percent: 10 }).select("id").single();
  if (r.error) throw r.error;
  A = r.data.id;
  const cat = await db.from("menu_categories").insert({ restaurant_id: A, name: "Vitest Mains" }).select("id").single();
  if (cat.error) throw cat.error;
  const m = await db.from("menu_items").insert({ restaurant_id: A, category_id: cat.data.id, name: "Vitest Dish", base_price: 12.5 }).select("id").single();
  if (m.error) throw m.error;
  dishId = m.data.id;
  for (const t of ["1", "2", "3", "4"]) {
    const x = await db.from("restaurant_tables").insert({ restaurant_id: A, table_number: t, seats: 4 }).select("id").single();
    if (x.error) throw x.error;
    tables[t] = x.data.id;
  }
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
});

afterAll(async () => {
  if (!A) return;
  await db.from("offline_submissions").delete().eq("restaurant_id", A);
  await db.from("orders").delete().eq("restaurant_id", A);
  await db.from("table_sessions").delete().eq("restaurant_id", A);
  await db.from("shifts").delete().eq("restaurant_id", A);
  await db.from("restaurants").delete().eq("id", A);
});

describe("a resolved review whose payment cannot be recorded goes back to review", () => {
  it("require_shift on and no shift open: the order is made, the cash is NOT lost - the row is 'needs_review' (payment) again", async () => {
    await seatOnServer("1");
    const offline = await paidOfflineOrder("1");
    const first = await call(requestFor(offline).body, ck.staff);
    expect(first.json.status).toBe("needs_review");
    expect(first.json.review_code).toBe("table_taken");

    await db.from("restaurants").update({ require_shift: true }).eq("id", A);
    try {
      const fix = await call({ action: "resolve", client_key: offline.key, decision: "other_table", table_id: tables["2"], party_size: 2 }, ck.staff);
      expect(fix.status).toBe(201);
      expect(fix.json.order_id).toBeTruthy();
      expect(fix.json.payments_not_recorded).toBeTruthy();
      const row = await sub(offline.key);
      expect(row.status).toBe("needs_review");
      expect(row.review_code).toBe("payment");
      expect(row.order_id).toBe(fix.json.order_id);
      expect((await db.from("order_payments").select("id").eq("order_id", fix.json.order_id)).data).toHaveLength(0);

      // Staff look at it and mark it checked (the order stays).
      const byManager = await call({ action: "resolve", client_key: offline.key, decision: "checked" }, ck.manager);
      expect(byManager.status).toBe(200);
      expect((await sub(offline.key)).status).toBe("resolved");
    } finally {
      await db.from("restaurants").update({ require_shift: false }).eq("id", A);
    }
  });
});

describe("discarding an offline order that already took money", () => {
  it("is refused while the offline payment would disappear; the row stays for review", async () => {
    await seatOnServer("3");
    const offline = await paidOfflineOrder("3");
    const first = await call(requestFor(offline).body, ck.staff);
    expect(first.json.status).toBe("needs_review");
    const discard = await call({ action: "resolve", client_key: offline.key, decision: "discard" }, ck.manager);
    expect(discard.status).toBe(409);
    expect((await sub(offline.key)).status).toBe("needs_review");
    // It can still be created on a free table, with its payment.
    const ok = await call({ action: "resolve", client_key: offline.key, decision: "other_table", table_id: tables["4"], party_size: 2 }, ck.staff);
    expect(ok.status).toBe(201);
    expect(ok.json.payments_not_recorded).toBeNull();
  });
});
