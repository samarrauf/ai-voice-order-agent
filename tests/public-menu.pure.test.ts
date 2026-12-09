import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { menu as templateMenu, type MenuGroup } from "@/data/sites/olive-n-spice/menu";
import {
  PUBLIC_CATEGORY_SELECT,
  PUBLIC_OPTION_SELECT,
  buildPublicMenu,
  diffMenus,
  safeErrorMessage,
  withLastGood,
  type PublicCategoryRow,
  type PublicItemRow,
  type PublicOptionRow,
} from "@/lib/public-menu";

// D3: the website menu is built from POS rows. Network-free.

const item = (over: Partial<PublicItemRow> & { id: string; name: string }): PublicItemRow => ({
  category_id: "c1",
  description: null,
  base_price: 500,
  is_available: true,
  spice_level: null,
  image_url: null,
  item_sizes: [],
  ...over,
});
const category = (name: string, items: PublicItemRow[], id = "c1"): PublicCategoryRow => ({ id, name, menu_items: items });
const option = (over: Partial<PublicOptionRow>): PublicOptionRow => ({
  menu_item_id: null,
  category_id: null,
  group_name: "Side",
  name: "Fries",
  price_delta: 0,
  is_available: true,
  ...over,
});
const allItems = (menu: MenuGroup[]) => menu.flatMap((g) => g.categories.flatMap((c) => c.items));

describe("buildPublicMenu", () => {
  it("shows price, sizes and POS order; sold-out items and empty categories are hidden", () => {
    const rows = [
      category("Soup", [
        item({ id: "i1", name: "Hot Szechuan Soup", base_price: 990, item_sizes: [{ name: "Family", price: 1790, is_default: false, sort_order: 2 }, { name: "Double", price: 990, is_default: false, sort_order: 1 }] }),
        item({ id: "i2", name: "Sold Out Soup", is_available: false }),
      ]),
      category("Only Hidden", [item({ id: "i3", name: "Hidden", is_available: false })], "c2"),
    ];
    const out = buildPublicMenu(rows, [], templateMenu);
    expect(allItems(out).map((i) => i.name)).toEqual(["Hot Szechuan Soup"]);
    expect(out.flatMap((g) => g.categories).map((c) => c.name)).toEqual(["Soup"]);
    expect(allItems(out)[0].id).toBe("i1"); // the POS id, for the cart (D4)
    expect(allItems(out)[0].prices).toEqual([{ label: "Double", amount: 990 }, { label: "Family", amount: 1790 }]);
  });

  it("a plain item has one price; photo and POS description are used, and POS wins over the file", () => {
    const out = buildPublicMenu([category("Appetizer", [item({ id: "i1", name: "French Fries", base_price: "449.00", description: "New POS text", image_url: "https://x/y.jpg" })])], [], templateMenu);
    const fries = allItems(out)[0];
    expect(fries.prices).toEqual([{ amount: 449 }]);
    expect(fries.description).toBe("New POS text");
    expect(fries.imageUrl).toBe("https://x/y.jpg");
  });

  it("an item with no POS description keeps the file's, and Chef's Special / serving come from the file by name", () => {
    const out = buildPublicMenu([category("Appetizer", [item({ id: "i1", name: "Loaded Fries" }), item({ id: "i2", name: "honey mustard bites" })])], [], templateMenu);
    const [loaded, bites] = allItems(out);
    expect(loaded.description).toMatch(/cheese/i);
    expect(loaded.chefSpecial).toBe(true);
    expect(bites.serving).toBe("8 pcs");
  });

  it("groups come from the file; a category the file does not know lands in 'More'", () => {
    const out = buildPublicMenu([category("Appetizer", [item({ id: "i1", name: "A" })]), category("Brand New", [item({ id: "i2", name: "B", category_id: "c2" })], "c2")], [], templateMenu);
    expect(out.map((g) => g.name)).toEqual(["Starters", "More"]);
    expect(out[1].categories[0].id).toBe("brand-new");
  });

  it("extras: per-size add-ons, one-price add-ons and free side choices; unavailable options are ignored", () => {
    const rows = [category("Pizza", [item({ id: "p1", name: "Tikka Pizza" }), item({ id: "p2", name: "Fajita Pizza" })])];
    const options = [
      option({ menu_item_id: "p1", group_name: "Extra topping", name: "Extra topping - M", price_delta: 199 }),
      option({ menu_item_id: "p1", group_name: "Extra topping", name: "Extra topping - L", price_delta: 299 }),
      option({ menu_item_id: "p2", group_name: "Extra topping", name: "Extra topping - M", price_delta: 199 }),
      option({ category_id: "c1", group_name: "Side option", name: "Fish Crackers", price_delta: 390 }),
      option({ category_id: "c1", group_name: "Side", name: "Rice", price_delta: 0 }),
      option({ menu_item_id: "p1", group_name: "Spice level", name: "Spicy", price_delta: 0 }),
      option({ category_id: "c1", group_name: "Side option", name: "Hidden extra", price_delta: 50, is_available: false }),
    ];
    const cat = buildPublicMenu(rows, options, templateMenu).flatMap((g) => g.categories)[0];
    expect(cat.extras).toEqual([
      { label: "Side option", name: "Fish Crackers", prices: [{ amount: 390 }] },
      { name: "Extra topping", prices: [{ label: "M", amount: 199 }, { label: "L", amount: 299 }] },
    ]);
    expect(cat.sideOptions).toEqual(["Rice"]);
    expect(cat.items[0].options).toEqual(["Spicy"]);
  });

  it("changing a POS price changes the website menu (no static price survives)", () => {
    const rows = (price: number) => [category("Appetizer", [item({ id: "i1", name: "French Fries", base_price: price })])];
    expect(allItems(buildPublicMenu(rows(449), [], templateMenu))[0].prices[0].amount).toBe(449);
    expect(allItems(buildPublicMenu(rows(599), [], templateMenu))[0].prices[0].amount).toBe(599);
  });

  it("nothing about cost or profit is selected or returned", () => {
    expect(`${PUBLIC_CATEGORY_SELECT} ${PUBLIC_OPTION_SELECT}`).not.toMatch(/cost|profit|aliases|restaurant_id/i);
    const out = JSON.stringify(buildPublicMenu([category("Soup", [item({ id: "i1", name: "Soup" })])], [], templateMenu));
    expect(out).not.toMatch(/cost|profit|margin/i);
  });
});

describe("failure handling", () => {
  const groups: MenuGroup[] = [{ id: "g", name: "G", categories: [] }];

  it("serves the last good menu when the database fails, and logs without secrets", async () => {
    const logs: string[] = [];
    let fail = false;
    const load = withLastGood(async () => {
      if (fail) throw { message: "connection refused", details: "secret-should-not-matter".repeat(50) };
      return groups;
    }, (l) => logs.push(l));
    expect(await load()).toEqual({ ok: true, groups, stale: false });
    fail = true;
    expect(await load()).toEqual({ ok: true, groups, stale: true });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("connection refused");
    expect(logs[0]).not.toContain("secret-should-not-matter");
  });

  it("with no earlier copy it returns ok:false instead of throwing", async () => {
    const load = withLastGood(async () => { throw new Error("down"); }, () => {});
    expect(await load()).toEqual({ ok: false });
  });

  it("error messages are cut short", () => {
    expect(safeErrorMessage(new Error("x".repeat(1000))).length).toBeLessThanOrEqual(200);
    expect(safeErrorMessage(undefined)).toBe("unknown error");
  });
});

describe("menu page does not break when the database fails", () => {
  it("renders a plain message and the Reserve link", async () => {
    vi.resetModules();
    vi.doMock("@/app/olive-n-spice/_lib/site-menu", () => ({ getSiteMenu: async () => ({ ok: false }) }));
    vi.doMock("../app/olive-n-spice/_lib/site-menu", () => ({ getSiteMenu: async () => ({ ok: false }) }));
    const { default: MenuPage } = await import("@/app/olive-n-spice/menu/page");
    const html = renderToStaticMarkup(await MenuPage());
    expect(html).toContain("could not load the menu");
    expect(html).toContain("Reserve a table");
    expect(html).toContain("Service charges 7%");
  });
});

describe("diffMenus", () => {
  it("lists items only on one side and price differences", () => {
    const mk = (items: [string, number][]): MenuGroup[] => [
      { id: "g", name: "G", categories: [{ id: "c", name: "C", items: items.map(([n, p]) => ({ id: n, name: n, prices: [{ amount: p }], spiceLevel: 0, chefSpecial: false })) }] },
    ];
    const d = diffMenus(mk([["A", 1], ["B", 2]]), mk([["B", 3], ["C", 4]]));
    expect(d.onlyStatic).toEqual(["C / A"]);
    expect(d.onlyDb).toEqual(["C / C"]);
    expect(d.priceDiffs).toEqual([{ item: "C / B", staticPrice: "2", dbPrice: "3" }]);
  });
});
