import { describe, expect, it } from "vitest";
import { DELIVERY_NEEDS_INTERNET, SNAPSHOT_VERSION, priceOffline, type OfflineSnapshot } from "@/lib/offline-pricing";
import { buildPosCategories, buildPricingRows, type PosCategoryRow, type PosOptionRow } from "@/lib/pos-menu";
import { computeBill } from "@/lib/order-pricing";

// P10: the provisional offline bill uses the SAME shared pricing code as the server.

const PIZZA = "11111111-1111-4111-8111-111111111111";
const DRINK = "22222222-2222-4222-8222-222222222222";
const OFF = "33333333-3333-4333-8333-333333333333";

const rows: PosCategoryRow[] = [
  {
    id: "c1",
    name: "Pizza",
    menu_items: [
      {
        id: PIZZA,
        category_id: "c1",
        name: "Margherita",
        base_price: 9,
        is_available: true,
        aliases: ["marg"],
        item_sizes: [
          { name: "Medium", price: 9, is_default: true, sort_order: 1 },
          { name: "Large", price: 11.5, is_default: false, sort_order: 2 },
        ],
      },
      { id: DRINK, category_id: "c1", name: "Cola", base_price: 2.25, is_available: true, aliases: null, item_sizes: [] },
      { id: OFF, category_id: "c1", name: "Calzone", base_price: 12, is_available: false, aliases: null, item_sizes: [] },
    ],
  },
];
const options: PosOptionRow[] = [
  { id: "o1", menu_item_id: PIZZA, category_id: null, group_name: "Extras", name: "Extra cheese", price_delta: 1.25, max_select: 3, is_available: true },
  { id: "o2", menu_item_id: PIZZA, category_id: null, group_name: "Extras", name: "Truffle", price_delta: 4, max_select: 3, is_available: false },
];
const settings = {
  delivery_fee: 2.5,
  tax_rate_percent: 20,
  service_charge_percent: 10,
  service_charge_applies_to: "dine_in",
  max_discount_percent: 25,
  rounding_step: 0.01,
  currency: "GBP",
};
const snapshot: OfflineSnapshot = {
  version: SNAPSHOT_VERSION,
  restaurantId: "r1",
  restaurantName: "Test",
  currency: "GBP",
  timeZone: "Europe/London",
  fetchedAt: "2026-12-05T10:00:00.000Z",
  settings,
  pricing: buildPricingRows(rows, options),
  categories: buildPosCategories(rows, options),
  tables: [],
  sections: [],
  shift: null,
  requireShift: false,
  role: "staff",
  expenseCategories: [],
};

const COST = /cost|profit/i;
const costKeys = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.flatMap(costKeys)
    : v && typeof v === "object"
      ? Object.entries(v).flatMap(([k, x]) => [...(COST.test(k) ? [k] : []), ...costKeys(x)])
      : [];

describe("priceOffline", () => {
  it("gives exactly what computeBill gives for the same lines", () => {
    const items = [
      { menu_item_id: PIZZA, size_name: "Large", quantity: 2, options: ["Extra cheese"] },
      { menu_item_id: DRINK, size_name: null, quantity: 3, options: [] },
    ];
    const subtotalPence = (1150 + 125) * 2 + 225 * 3;
    for (const kind of ["dine_in", "takeaway"] as const) {
      const discount = { type: "percent" as const, value: 10, reason: "regular" };
      const r = priceOffline(snapshot, { order_type: kind, discount, items });
      const expected = computeBill(subtotalPence, kind, settings, discount);
      if (!r.ok || !expected.ok) throw new Error("should price");
      expect(Math.round(r.bill.total * 100)).toBe(expected.bill.totalPence);
      expect(Math.round(r.bill.tax * 100)).toBe(expected.bill.taxPence);
      expect(Math.round(r.bill.service_charge * 100)).toBe(expected.bill.serviceChargePence);
      expect(r.lines).toEqual([
        { name: "Margherita", sizeName: "Large", options: ["Extra cheese"], quantity: 2, lineTotal: 25.5 },
        { name: "Cola", sizeName: null, options: [], quantity: 3, lineTotal: 6.75 },
      ]);
    }
  });

  it("refuses what the server would refuse", () => {
    const one = (extra: object) => [{ menu_item_id: PIZZA, size_name: null, quantity: 1, options: [], ...extra }];
    expect(priceOffline(snapshot, { order_type: "takeaway", discount: null, items: [{ menu_item_id: OFF, size_name: null, quantity: 1, options: [] }] }).ok).toBe(false);
    expect(priceOffline(snapshot, { order_type: "takeaway", discount: null, items: one({ options: ["Truffle"] }) }).ok).toBe(false);
    expect(priceOffline(snapshot, { order_type: "takeaway", discount: { type: "percent", value: 60, reason: null }, items: one({}) })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Discount not allowed"),
    });
  });

  it("has no delivery and needs a saved menu", () => {
    const items = [{ menu_item_id: DRINK, size_name: null, quantity: 1, options: [] }];
    expect(priceOffline(snapshot, { order_type: "delivery", discount: null, items })).toEqual({ ok: false, error: DELIVERY_NEEDS_INTERNET });
    expect(priceOffline(null, { order_type: "takeaway", discount: null, items }).ok).toBe(false);
  });

  it("the snapshot and the priced result carry no cost or profit", () => {
    const r = priceOffline(snapshot, { order_type: "takeaway", discount: null, items: [{ menu_item_id: PIZZA, size_name: null, quantity: 1, options: [] }] });
    expect(costKeys(snapshot)).toEqual([]);
    expect(costKeys(r)).toEqual([]);
  });

  it("the screen offers only available options", () => {
    const pizza = snapshot.categories[0].items.find((i) => i.id === PIZZA)!;
    expect(pizza.optionGroups[0].options.map((o) => o.name)).toEqual(["Extra cheese"]);
    expect(pizza.search).toContain("marg");
  });
});
