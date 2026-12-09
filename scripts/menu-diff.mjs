// Read-only: compares the website's static menu file with what the website now shows (built from the POS database).
// Usage: node --env-file=.env.local scripts/menu-diff.mjs
// Only GET requests; nothing is written. Needs Node 22.6+ (runs the .ts files directly).
import { menu as staticMenu } from "../data/sites/olive-n-spice/menu.ts";
import { PUBLIC_CATEGORY_SELECT, PUBLIC_OPTION_SELECT, buildPublicMenu, diffMenus } from "../lib/public-menu.ts";

import { createClient } from "@supabase/supabase-js";

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const must = (r) => {
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

const restaurant = must(await db.from("restaurants").select("id, name").eq("public_slug", "olive-n-spice").single());
const rid = restaurant.id;
// Same query as lib/public-menu-data.ts.
const cats = must(
  await db
    .from("menu_categories")
    .select(PUBLIC_CATEGORY_SELECT)
    .eq("restaurant_id", rid)
    .eq("is_active", true)
    .is("archived_at", null)
    .is("menu_items.archived_at", null)
    .eq("menu_items.is_available", true)
    .order("sort_order")
    .order("sort_order", { referencedTable: "menu_items" })
    .order("sort_order", { referencedTable: "menu_items.item_sizes" }),
);
const options = must(await db.from("item_options").select(PUBLIC_OPTION_SELECT).eq("restaurant_id", rid).eq("is_available", true));
const after = buildPublicMenu(cats, options, staticMenu);
const d = diffMenus(staticMenu, after);

console.log(`${restaurant.name}: static ${d.staticItems} items, database ${d.dbItems} items`);
console.log(`Categories only in static: ${d.categoriesOnlyStatic.join(", ") || "none"}`);
console.log(`Categories only in database: ${d.categoriesOnlyDb.join(", ") || "none"}`);
console.log(`Items only in static (will disappear): ${d.onlyStatic.length}`);
d.onlyStatic.forEach((x) => console.log("  - " + x));
console.log(`Items only in database (new): ${d.onlyDb.length}`);
d.onlyDb.forEach((x) => console.log("  + " + x));
console.log(`Price differences: ${d.priceDiffs.length}`);
d.priceDiffs.forEach((p) => console.log(`  ~ ${p.item}: static ${p.staticPrice} -> database ${p.dbPrice}`));
console.log(`Groups: ${after.map((g) => `${g.name}(${g.categories.length})`).join(", ")}`);
const specials = after.flatMap((g) => g.categories.flatMap((c) => c.items.filter((i) => i.chefSpecial)));
console.log(`Chef specials kept: ${specials.length} (static ${staticMenu.flatMap((g) => g.categories.flatMap((c) => c.items.filter((i) => i.chefSpecial))).length})`);
const noDesc = after.flatMap((g) => g.categories.flatMap((c) => c.items.filter((i) => !i.description).map((i) => i.name)));
console.log(`Items without description: ${noDesc.length}`);
const extras = after.flatMap((g) => g.categories.filter((c) => c.extras || c.sideOptions).map((c) => `${c.name}: side=${(c.sideOptions ?? []).join("|")} extras=${(c.extras ?? []).map((e) => `${e.name} ${e.prices.map((p) => (p.label ?? "") + " " + p.amount).join("/")}`).join(";")}`));
extras.forEach((e) => console.log("  " + e));
