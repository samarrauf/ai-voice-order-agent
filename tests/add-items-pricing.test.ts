import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { POST as addItems } from "@/app/api/staff/add-items/route";
import { POST as syncRoute } from "@/app/api/staff/offline-sync/route";
import { BILL_SETTINGS_SELECT, computeBill, type BillSettingsRow } from "@/lib/order-pricing";
import { requestFor, type OfflineOrderEntry } from "@/lib/offline-queue";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// Phase B review 0l: adding items to a running bill. The route and the offline path share ONE
// pricing function (lib/order-addition.ts), and a discount that is now above the cap is clamped
// (like void) instead of blocking the addition. Live database, throwaway restaurant only.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let dishId: string;
const tableIds: Record<string, string> = {};
let cookie: string;
let n = 0;

async function post(route: (r: Request) => Promise<Response>, body: Record<string, unknown>) {
  const res = await route(new Request("http://localhost/api/staff/x", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) }));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const settings = async () => (await db.from("restaurants").select(BILL_SETTINGS_SELECT).eq("id", A).single()).data as unknown as BillSettingsRow;
const dineTotal = async (qty: number, discount: { type: "none" | "percent"; value: number } | null = null) => {
  const b = computeBill(1250 * qty, "dine_in", await settings(), discount ? { ...discount, reason: null } : null);
  if (!b.ok) throw new Error(b.error);
  return b.bill.totalPence / 100;
};
/** A dine-in order of one dish on a table seated offline, made through the sync route. */
async function openOrder(table: string): Promise<string> {
  const at = new Date(Date.now() - 60_000).toISOString();
  const entry: OfflineOrderEntry = {
    key: `vitest-key-${randomUUID()}`, restaurantId: A, deviceId: "vitest-dev", createdAt: at, status: "pending", attempts: 0, lastError: null, syncedAt: null,
    kind: "order", localNumber: `OFF-${String(++n).padStart(4, "0")}`, where: "test",
    order: {
      order_type: "dine_in", table_session_id: null,
      seat: { table_id: tableIds[table], table_number: table, party_size: 2, seat_key: `vitest-seat-${randomUUID()}` },
      customer_name: null, customer_phone: null, discount: { type: "none", value: 0, reason: null }, notes: RUN_MARKER,
      items: [{ menu_item_id: dishId, size_name: null, quantity: 1, options: [] }],
    },
    lines: [{ name: "Vitest Dish", sizeName: null, options: [], quantity: 1, lineTotal: 0 }],
    bill: { subtotal: 0, discount: 0, service_charge: 0, tax: 0, rounding: 0, total: await dineTotal(1) },
    payments: [], serverOrderId: null, serverOrderNumber: null,
  };
  const r = await post(syncRoute, requestFor(entry).body);
  expect(r.json.status).toBe("synced");
  return r.json.order_id;
}
const totalOf = async (id: string) => Number(((await db.from("orders").select("total").eq("id", id).single()).data as any).total);

beforeAll(async () => {
  const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-additems`, currency: "GBP", tax_rate_percent: 20, service_charge_percent: 10, max_discount_percent: 50 }).select("id").single();
  if (r.error) throw r.error;
  A = r.data.id;
  const cat = await db.from("menu_categories").insert({ restaurant_id: A, name: "Vitest Mains" }).select("id").single();
  if (cat.error) throw cat.error;
  const m = await db.from("menu_items").insert({ restaurant_id: A, category_id: cat.data.id, name: "Vitest Dish", base_price: 12.5 }).select("id").single();
  if (m.error) throw m.error;
  dishId = m.data.id;
  for (const num of ["1", "2"]) {
    const t = await db.from("restaurant_tables").insert({ restaurant_id: A, table_number: num, seats: 4 }).select("id").single();
    if (t.error) throw t.error;
    tableIds[num] = t.data.id;
  }
  cookie = await staffCookie(A, "staff");
});

afterAll(async () => {
  if (!A) return;
  await db.from("offline_submissions").delete().eq("restaurant_id", A);
  await db.from("orders").delete().eq("restaurant_id", A);
  await db.from("table_sessions").delete().eq("restaurant_id", A);
  await db.from("restaurants").delete().eq("id", A);
});

describe("add-items", () => {
  it("the new total is today's dine-in bill over the whole order (service charge, tax, rounding)", async () => {
    const id = await openOrder("1");
    const r = await post(addItems, { order_id: id, items: [{ menu_item_id: dishId, quantity: 2 }] });
    expect(r.status).toBe(201);
    expect(await totalOf(id)).toBe(await dineTotal(3));
    expect(r.json.total).toBe(await dineTotal(3));
  });

  it("an order discount that is now above the cap is clamped to the cap; the addition still works", async () => {
    const id = await openOrder("2");
    await db.from("orders").update({ discount_type: "percent", discount_value: 40, discount_reason: "vitest" }).eq("id", id);
    await db.from("restaurants").update({ max_discount_percent: 10 }).eq("id", A);
    try {
      const r = await post(addItems, { order_id: id, items: [{ menu_item_id: dishId, quantity: 1 }] });
      expect(r.status).toBe(201);
      expect(await totalOf(id)).toBe(await dineTotal(2, { type: "percent", value: 10 }));
    } finally {
      await db.from("restaurants").update({ max_discount_percent: 50 }).eq("id", A);
    }
  });
});
