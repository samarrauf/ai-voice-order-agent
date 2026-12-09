// The public website menu, built from the POS menu rows (D3). Pure module: no server imports,
// so scripts and tests can use it. Type imports only (erased at run time).
//
// Source of truth for NAMES, PRICES, SIZES, EXTRAS, PHOTOS and ORDER is the POS database.
// The static file data/sites/olive-n-spice/menu.ts is only a "template" for things the database
// has no column for: which group a category sits in (Starters, Main Course...), the Chef's Special
// mark, serving text ("8 pcs"), a category note, and a description / spice level when the POS
// item has none yet. An item or category that exists only in the template is NOT shown.
// Never any cost or profit column here (menu_costs is a separate, owner-only table).

import type { MenuCategory, MenuExtra, MenuGroup, MenuItem, MenuPrice, SpiceLevel } from "@/data/sites/olive-n-spice/menu";

export type PublicSizeRow = { name: string; price: number | string; is_default: boolean; sort_order: number };
export type PublicItemRow = {
  id: string;
  category_id: string | null;
  name: string;
  description: string | null;
  base_price: number | string;
  is_available: boolean;
  spice_level: number | null;
  image_url: string | null;
  item_sizes: PublicSizeRow[];
};
export type PublicCategoryRow = { id: string; name: string; menu_items: PublicItemRow[] };
export type PublicOptionRow = {
  menu_item_id: string | null;
  category_id: string | null;
  group_name: string;
  name: string;
  price_delta: number | string;
  is_available: boolean;
};

/** Exactly the public columns. No cost, profit, aliases or staff-only column. */
export const PUBLIC_CATEGORY_SELECT = `id, name,
  menu_items ( id, category_id, name, description, base_price, is_available, spice_level, image_url,
    item_sizes ( name, price, is_default, sort_order ) )`;
export const PUBLIC_OPTION_SELECT = "menu_item_id, category_id, group_name, name, price_delta, is_available";

/** Categories the template does not know yet land here. */
export const FALLBACK_GROUP = { id: "more", name: "More" };

/** "Honey Mustard  Wings!" -> "honey mustard wings" (matching only, never shown). */
export function norm(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function slug(text: string): string {
  return norm(text).replace(/ /g, "-") || "category";
}

function spice(value: number | null | undefined): SpiceLevel | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(3, Math.round(value))) as SpiceLevel;
}

function pricesFor(row: PublicItemRow): MenuPrice[] {
  const sizes = [...row.item_sizes].sort((a, b) => a.sort_order - b.sort_order);
  if (sizes.length === 0) return [{ amount: Number(row.base_price) }];
  return sizes.map((s) => ({ label: s.name, amount: Number(s.price) }));
}

type OptionView = { group: string; name: string; delta: number };

/** Paid add-ons for one category, from the category's own options and its items' options (deduplicated). */
function extrasFor(options: OptionView[]): MenuExtra[] {
  const out: MenuExtra[] = [];
  const grouped = new Map<string, MenuExtra>();
  for (const o of options.filter((x) => x.delta > 0)) {
    const prefix = `${o.group} - `;
    if (o.name.startsWith(prefix)) {
      // "Extra topping - M" is one add-on "Extra topping" priced per size.
      const label = o.name.slice(prefix.length);
      let extra = grouped.get(o.group);
      if (!extra) {
        extra = { name: o.group, prices: [] };
        grouped.set(o.group, extra);
        out.push(extra);
      }
      if (!extra.prices.some((p) => p.label === label)) extra.prices.push({ label, amount: o.delta });
    } else {
      const key = `${o.group}|${o.name}`;
      if (grouped.has(key)) continue;
      const extra: MenuExtra = { label: o.group, name: o.name, prices: [{ amount: o.delta }] };
      grouped.set(key, extra);
      out.push(extra);
    }
  }
  return out;
}

/** Hidden (sold-out) items, empty categories and anything archived never reach the site. */
export function buildPublicMenu(rows: PublicCategoryRow[], optionRows: PublicOptionRow[], template: MenuGroup[]): MenuGroup[] {
  const options = optionRows.filter((o) => o.is_available !== false);
  const templateCats = template.flatMap((group) => group.categories.map((category) => ({ group, category })));
  const usedTemplate = new Set<MenuCategory>();
  const usedIds = new Set<string>();
  const groups = new Map<string, MenuGroup>();

  for (const row of rows) {
    const items = row.menu_items.filter((i) => i.is_available);
    if (items.length === 0) continue;

    const tpl = templateCats.find((t) => !usedTemplate.has(t.category) && norm(t.category.name) === norm(row.name));
    if (tpl) usedTemplate.add(tpl.category);
    const tplItems = new Map((tpl?.category.items ?? []).map((i) => [norm(i.name), i]));

    const catOptions = options.filter((o) => o.menu_item_id === null && o.category_id === row.id);
    const itemIds = new Set(items.map((i) => i.id));
    const itemOptions = options.filter((o) => o.menu_item_id !== null && itemIds.has(o.menu_item_id));
    const view = (o: PublicOptionRow): OptionView => ({ group: o.group_name, name: o.name, delta: Number(o.price_delta) });

    let id = tpl?.category.id ?? slug(row.name);
    while (usedIds.has(id)) id = `${id}-2`;
    usedIds.add(id);

    const sideOptions = catOptions.filter((o) => Number(o.price_delta) === 0).map((o) => o.name);
    const extras = extrasFor([...catOptions, ...itemOptions].map(view));

    const category: MenuCategory = {
      id,
      name: row.name,
      ...(tpl?.category.shortName ? { shortName: tpl.category.shortName } : {}),
      ...(tpl?.category.note ? { note: tpl.category.note } : {}),
      ...(sideOptions.length ? { sideOptions } : {}),
      ...(extras.length ? { extras } : {}),
      ...(tpl?.category.priceLabels ? { priceLabels: tpl.category.priceLabels } : {}),
      items: items.map((item): MenuItem => {
        const t = tplItems.get(norm(item.name));
        const choices = itemOptions.filter((o) => o.menu_item_id === item.id && Number(o.price_delta) === 0).map((o) => o.name);
        const description = item.description?.trim() || t?.description;
        return {
          id: item.id,
          name: item.name,
          ...(description ? { description } : {}),
          prices: pricesFor(item),
          spiceLevel: spice(item.spice_level) ?? t?.spiceLevel ?? 0,
          chefSpecial: t?.chefSpecial ?? false,
          ...(t?.serving ? { serving: t.serving } : {}),
          ...(choices.length ? { options: choices } : {}),
          ...(item.image_url ? { imageUrl: item.image_url } : {}),
        };
      }),
    };

    const g = tpl?.group ?? FALLBACK_GROUP;
    const existing = groups.get(g.id) ?? { id: g.id, name: g.name, categories: [] };
    existing.categories.push(category);
    groups.set(g.id, existing);
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------------
// Failure handling: never break the page when the database is down.
// ---------------------------------------------------------------------

export type SiteMenuResult = { ok: true; groups: MenuGroup[]; stale: boolean } | { ok: false };

/** Message only (no headers, keys or URLs), cut short, safe for logs. */
export function safeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "object" && error && "message" in error ? String((error as { message: unknown }).message) : "unknown error";
  return message.slice(0, 200);
}

/** Wraps a loader: on failure serves the last good menu (stale = true) or { ok: false }, and logs the reason. */
export function withLastGood(load: () => Promise<MenuGroup[]>, log: (line: string) => void): () => Promise<SiteMenuResult> {
  let last: MenuGroup[] | null = null;
  return async () => {
    try {
      const groups = await load();
      last = groups;
      return { ok: true, groups, stale: false };
    } catch (error) {
      log(`website menu: database read failed (${safeErrorMessage(error)})`);
      return last ? { ok: true, groups: last, stale: true } : { ok: false };
    }
  };
}

// ---------------------------------------------------------------------
// Read-only comparison (static file vs database), for the D3 report.
// ---------------------------------------------------------------------

export type MenuDiff = {
  staticItems: number;
  dbItems: number;
  onlyStatic: string[];
  onlyDb: string[];
  priceDiffs: { item: string; staticPrice: string; dbPrice: string }[];
  categoriesOnlyStatic: string[];
  categoriesOnlyDb: string[];
};

const priceText = (prices: MenuPrice[]) => prices.map((p) => (p.label ? `${p.label} ${p.amount}` : String(p.amount))).join(" / ");

export function diffMenus(staticMenu: MenuGroup[], dbMenu: MenuGroup[]): MenuDiff {
  const flat = (menu: MenuGroup[]) => new Map(menu.flatMap((g) => g.categories.flatMap((c) => c.items.map((i) => [`${c.name} / ${i.name}`, i] as const))));
  const cats = (menu: MenuGroup[]) => new Set(menu.flatMap((g) => g.categories.map((c) => c.name)));
  const a = flat(staticMenu);
  const b = flat(dbMenu);
  const aCats = cats(staticMenu);
  const bCats = cats(dbMenu);
  const priceDiffs: MenuDiff["priceDiffs"] = [];
  for (const [key, item] of a) {
    const other = b.get(key);
    if (other && priceText(item.prices) !== priceText(other.prices)) priceDiffs.push({ item: key, staticPrice: priceText(item.prices), dbPrice: priceText(other.prices) });
  }
  return {
    staticItems: a.size,
    dbItems: b.size,
    onlyStatic: [...a.keys()].filter((k) => !b.has(k)),
    onlyDb: [...b.keys()].filter((k) => !a.has(k)),
    priceDiffs,
    categoriesOnlyStatic: [...aCats].filter((c) => !bCats.has(c)),
    categoriesOnlyDb: [...bCats].filter((c) => !aCats.has(c)),
  };
}
