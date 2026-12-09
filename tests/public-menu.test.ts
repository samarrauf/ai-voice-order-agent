import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchPublicMenu } from "@/lib/public-menu-data";
import { menu as templateMenu } from "@/data/sites/olive-n-spice/menu";
import { RUN_MARKER, db } from "./helpers/helpers";

// D3: the public website menu loader against the live database. Only throwaway "vitest-run-" restaurants
// are written; Olive is only READ (its menu is compared with the file, nothing is changed).

const slugOf = (label: string) => `${RUN_MARKER}-${label}`.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 55);
const ids: Record<string, string> = {};
let itemIdA = "";

async function makeRestaurant(label: string) {
  const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-pm-${label}`, public_slug: slugOf(label), currency: "PKR" }).select("id").single();
  if (r.error) throw r.error;
  ids[label] = r.data.id;
  return r.data.id as string;
}

beforeAll(async () => {
  const a = await makeRestaurant("a");
  const b = await makeRestaurant("b");

  const cats = await db.from("menu_categories").insert([
    { restaurant_id: a, name: "Mains", sort_order: 2, is_active: true },
    { restaurant_id: a, name: "Starters", sort_order: 1, is_active: true },
    { restaurant_id: a, name: "Hidden category", sort_order: 3, is_active: false },
    { restaurant_id: a, name: "Archived category", sort_order: 4, is_active: true, archived_at: new Date().toISOString() },
    { restaurant_id: b, name: "B only", sort_order: 1, is_active: true },
  ]).select("id, name");
  if (cats.error) throw cats.error;
  const cat = (n: string) => cats.data.find((c) => c.name === n)!.id as string;

  const items = await db.from("menu_items").insert([
    { restaurant_id: a, category_id: cat("Starters"), name: "Fries", description: "Crisp", base_price: 450, sort_order: 1, is_available: true, archived_at: null },
    { restaurant_id: a, category_id: cat("Mains"), name: "Pizza", base_price: 1000, sort_order: 1, is_available: true, archived_at: null, description: null },
    { restaurant_id: a, category_id: cat("Mains"), name: "Sold out dish", base_price: 100, is_available: false, sort_order: 2, archived_at: null, description: null },
    { restaurant_id: a, category_id: cat("Mains"), name: "Archived dish", base_price: 100, archived_at: new Date().toISOString(), sort_order: 3, is_available: true, description: null },
    { restaurant_id: a, category_id: cat("Hidden category"), name: "In hidden category", base_price: 100, is_available: true, archived_at: null, sort_order: 9, description: null },
    { restaurant_id: a, category_id: cat("Archived category"), name: "In archived category", base_price: 100, is_available: true, archived_at: null, sort_order: 9, description: null },
    { restaurant_id: b, category_id: cat("B only"), name: "Other restaurant dish", base_price: 123, is_available: true, archived_at: null, sort_order: 9, description: null },
  ]).select("id, name");
  if (items.error) throw items.error;
  itemIdA = items.data.find((i) => i.name === "Pizza")!.id;

  const sizes = await db.from("item_sizes").insert([
    { menu_item_id: itemIdA, name: "L", price: 1500, is_default: false, sort_order: 2 },
    { menu_item_id: itemIdA, name: "M", price: 1000, is_default: false, sort_order: 1 },
  ]);
  if (sizes.error) throw sizes.error;
  const opts = await db.from("item_options").insert([
    { restaurant_id: a, menu_item_id: itemIdA, group_name: "Extra topping", name: "Extra topping - M", price_delta: 199, max_select: 5, is_available: true },
    { restaurant_id: a, menu_item_id: itemIdA, group_name: "Extra topping", name: "Extra topping - L", price_delta: 299, max_select: 5, is_available: false },
  ]);
  if (opts.error) throw opts.error;
});

afterAll(async () => {
  for (const id of Object.values(ids)) await db.from("restaurants").delete().eq("id", id);
});

const flat = (menu: Awaited<ReturnType<typeof fetchPublicMenu>>) => menu.flatMap((g) => g.categories.flatMap((c) => c.items.map((i) => ({ category: c.name, ...i }))));

describe("fetchPublicMenu (live database)", () => {
  it("only this restaurant's active, available items, in POS category order", async () => {
    const menu = await fetchPublicMenu(slugOf("a"));
    expect(menu.flatMap((g) => g.categories.map((c) => c.name))).toEqual(["Starters", "Mains"]);
    expect(flat(menu).map((i) => i.name)).toEqual(["Fries", "Pizza"]);
    expect(JSON.stringify(menu)).not.toContain("Other restaurant dish");
    const b = await fetchPublicMenu(slugOf("b"));
    expect(flat(b).map((i) => i.name)).toEqual(["Other restaurant dish"]);
  });

  it("sizes, price, id and available extras are right", async () => {
    const pizza = flat(await fetchPublicMenu(slugOf("a"))).find((i) => i.name === "Pizza")!;
    expect(pizza.id).toBe(itemIdA);
    expect(pizza.prices).toEqual([{ label: "M", amount: 1000 }, { label: "L", amount: 1500 }]);
    const mains = (await fetchPublicMenu(slugOf("a"))).flatMap((g) => g.categories).find((c) => c.name === "Mains")!;
    expect(mains.extras).toEqual([{ name: "Extra topping", prices: [{ label: "M", amount: 199 }] }]);
  });

  it("a POS change shows up on the next (uncached) read; the page's 60 s cache is the only delay", async () => {
    const r = await db.from("menu_items").update({ base_price: 1111 }).eq("restaurant_id", ids.a).eq("name", "Fries");
    expect(r.error).toBeNull();
    expect(flat(await fetchPublicMenu(slugOf("a"))).find((i) => i.name === "Fries")!.prices).toEqual([{ amount: 1111 }]);
    const hide = await db.from("menu_items").update({ is_available: false }).eq("restaurant_id", ids.a).eq("name", "Fries");
    expect(hide.error).toBeNull();
    expect(flat(await fetchPublicMenu(slugOf("a"))).map((i) => i.name)).toEqual(["Pizza"]);
  });

  it("an unknown slug throws (the page then falls back), and the response has no cost or profit", async () => {
    await expect(fetchPublicMenu("vitest-run-no-such-restaurant")).rejects.toThrow(/public_slug/);
    expect(JSON.stringify(await fetchPublicMenu(slugOf("a")))).not.toMatch(/cost|profit/i);
  });
});

describe("Olive's website menu from the database (read-only)", () => {
  it("matches the live POS menu: same items and prices, no cost", async () => {
    const menu = await fetchPublicMenu("olive-n-spice");
    const shown = flat(menu);
    const olive = "22222222-2222-2222-2222-222222222222";
    const live = await db.from("menu_items").select("id, name, base_price").eq("restaurant_id", olive).eq("is_available", true).is("archived_at", null);
    if (live.error) throw live.error;
    expect(shown.map((i) => i.id).sort()).toEqual(live.data.map((i) => i.id).sort());
    expect(shown).toHaveLength(templateMenu.reduce((n, g) => n + g.categories.reduce((m, c) => m + c.items.length, 0), 0));
    expect(JSON.stringify(menu)).not.toMatch(/cost|profit/i);
  });
});
