import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as menuRoute } from "@/app/api/staff/menu/route";
import { POST as expensesRoute } from "@/app/api/staff/expenses/route";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// B9b (point 7): editors for things that had no screen yet.
//   - The cost of SHARED extras (a category's extras, or restaurant-wide extras: item_options
//     without a menu_item_id) is set from the menu editor. Owner only (view_cost), like every cost.
//   - Expense categories can be renamed and switched off/on (owner, manage_expenses).
// Only throwaway "vitest-run-" restaurants.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let B: string;
let catOption: string; // a category's extra
let wideOption: string; // restaurant-wide extra
let itemOption: string; // an extra of one dish (set from the dish editor, not here)
let otherOption: string; // restaurant B's extra
let expCat: string;
let expCat2: string;
const ck: Record<string, string> = {};

async function post(route: (r: Request) => Promise<Response>, cookie: string, body: unknown) {
  const res = await route(
    new Request("http://localhost/api/staff/x", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) }),
  );
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const costOf = async (optionId: string) => {
  const r = await db.from("menu_costs").select("cost_price, restaurant_id").eq("item_option_id", optionId);
  if (r.error) throw r.error;
  return r.data;
};

beforeAll(async () => {
  const ra = await db.from("restaurants").insert({ name: `${RUN_MARKER}-shared-cost-a`, currency: "GBP" }).select("id").single();
  const rb = await db.from("restaurants").insert({ name: `${RUN_MARKER}-shared-cost-b`, currency: "GBP" }).select("id").single();
  if (ra.error || rb.error) throw ra.error ?? rb.error;
  A = ra.data.id;
  B = rb.data.id;
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
  const cat = await db.from("menu_categories").insert({ restaurant_id: A, name: "Pizzas", sort_order: 10 }).select("id").single();
  if (cat.error) throw cat.error;
  const item = await db.from("menu_items").insert({ restaurant_id: A, category_id: cat.data.id, name: "Margherita", base_price: 8 }).select("id").single();
  if (item.error) throw item.error;
  const opt = async (row: Record<string, unknown>) => {
    const r = await db.from("item_options").insert({ group_name: "Extras", price_delta: 1, max_select: 3, ...row }).select("id").single();
    if (r.error) throw r.error;
    return r.data.id as string;
  };
  catOption = await opt({ restaurant_id: A, category_id: cat.data.id, name: "Extra cheese" });
  wideOption = await opt({ restaurant_id: A, name: "Dip" });
  itemOption = await opt({ restaurant_id: A, menu_item_id: item.data.id, name: "Olives" });
  otherOption = await opt({ restaurant_id: B, name: "Other dip" });
  const e1 = await db.from("expense_categories").insert({ restaurant_id: A, name: "Vitest Rent" }).select("id").single();
  const e2 = await db.from("expense_categories").insert({ restaurant_id: A, name: "Vitest Gas" }).select("id").single();
  if (e1.error || e2.error) throw e1.error ?? e2.error;
  expCat = e1.data.id;
  expCat2 = e2.data.id;
});

afterAll(async () => {
  for (const id of [A, B]) {
    if (!id) continue;
    await db.from("menu_costs").delete().eq("restaurant_id", id);
    await db.from("expenses").delete().eq("restaurant_id", id);
    await db.from("restaurants").delete().eq("id", id);
  }
});

describe("shared extras cost (owner only)", () => {
  it("the owner sets, changes and clears the cost of a category extra", async () => {
    let r = await post(menuRoute, ck.owner, { action: "option_cost", option_id: catOption, cost_price: 0.35 });
    expect(r.status).toBe(200);
    expect(await costOf(catOption)).toEqual([{ cost_price: 0.35, restaurant_id: A }]);
    r = await post(menuRoute, ck.owner, { action: "option_cost", option_id: catOption, cost_price: 0.4 });
    expect(r.status).toBe(200);
    expect((await costOf(catOption)).map((c) => Number(c.cost_price))).toEqual([0.4]);
    r = await post(menuRoute, ck.owner, { action: "option_cost", option_id: catOption, cost_price: null });
    expect(r.status).toBe(200);
    expect(await costOf(catOption)).toEqual([]);
  });

  it("the owner sets the cost of a restaurant-wide extra", async () => {
    const r = await post(menuRoute, ck.owner, { action: "option_cost", option_id: wideOption, cost_price: 0.1 });
    expect(r.status).toBe(200);
    expect((await costOf(wideOption)).map((c) => Number(c.cost_price))).toEqual([0.1]);
  });

  it("a manager (menu_edit but no view_cost) and staff are refused; nothing is saved", async () => {
    expect((await post(menuRoute, ck.manager, { action: "option_cost", option_id: catOption, cost_price: 0.5 })).status).toBe(403);
    expect((await post(menuRoute, ck.staff, { action: "option_cost", option_id: catOption, cost_price: 0.5 })).status).toBe(403);
    expect(await costOf(catOption)).toEqual([]);
  });

  it("another restaurant's extra, and a dish's own extra (set in the dish editor), are not found here", async () => {
    expect((await post(menuRoute, ck.owner, { action: "option_cost", option_id: otherOption, cost_price: 0.2 })).status).toBe(404);
    expect((await post(menuRoute, ck.owner, { action: "option_cost", option_id: itemOption, cost_price: 0.2 })).status).toBe(404);
    expect(await costOf(otherOption)).toEqual([]);
    expect(await costOf(itemOption)).toEqual([]);
  });

  it("a negative cost or one with three decimals is refused", async () => {
    expect((await post(menuRoute, ck.owner, { action: "option_cost", option_id: wideOption, cost_price: -1 })).status).toBe(400);
    expect((await post(menuRoute, ck.owner, { action: "option_cost", option_id: wideOption, cost_price: 0.123 })).status).toBe(400);
  });
});

describe("expense categories: rename and switch off (owner only)", () => {
  it("the owner renames a category; a name already used is refused", async () => {
    let r = await post(expensesRoute, ck.owner, { action: "category_rename", id: expCat, name: "Vitest Shop rent" });
    expect(r.status).toBe(200);
    const row = await db.from("expense_categories").select("name").eq("id", expCat).single();
    expect(row.data?.name).toBe("Vitest Shop rent");
    r = await post(expensesRoute, ck.owner, { action: "category_rename", id: expCat, name: "vitest gas" });
    expect(r.status).toBe(409);
  });

  it("a switched-off category cannot take new expenses; switched on again it can", async () => {
    let r = await post(expensesRoute, ck.owner, { action: "category_active", id: expCat2, active: false });
    expect(r.status).toBe(200);
    const add = () =>
      post(expensesRoute, ck.owner, { action: "add", expense_date: "2026-12-01", category_id: expCat2, description: "", amount: 5, paid_from: "bank" });
    expect((await add()).status).toBe(404);
    r = await post(expensesRoute, ck.owner, { action: "category_active", id: expCat2, active: true });
    expect(r.status).toBe(200);
    expect((await add()).status).toBe(201);
  });

  it("a manager is refused, and another restaurant's category is not found", async () => {
    expect((await post(expensesRoute, ck.manager, { action: "category_rename", id: expCat, name: "X" })).status).toBe(403);
    const other = await db.from("expense_categories").insert({ restaurant_id: B, name: "Vitest B cat" }).select("id").single();
    if (other.error) throw other.error;
    expect((await post(expensesRoute, ck.owner, { action: "category_active", id: other.data.id, active: false })).status).toBe(404);
    expect((await post(expensesRoute, ck.owner, { action: "category_rename", id: other.data.id, name: "Mine now" })).status).toBe(404);
  });
});
