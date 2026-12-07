// The POS menu, in two shapes, built from the SAME rows:
//   - `categories` (PosCategory[]) for the screen: tiles, sizes, option groups (display prices).
//   - `pricing` (DbItem[] + DbOption[]) exactly as lib/order-pricing.ts priceLines wants them, so an
//     offline POS can work out a provisional bill with the shared computeBill.
// Pure module (no server imports): the server loader lives in lib/pos-menu-data.ts.
// Never any cost or profit column here (menu_costs is a separate, owner-only table).

import type { DbItem, DbOption } from "@/lib/order-pricing";
import type { PosCategory, PosItem, PosOptionGroup } from "@/app/dashboard/pos/pos-types";

export type PosSizeRow = { name: string; price: number | string; is_default: boolean; sort_order: number };
export type PosItemRow = {
  id: string;
  category_id: string | null;
  name: string;
  base_price: number | string;
  is_available: boolean;
  aliases: string[] | null;
  image_url?: string | null;
  item_sizes: PosSizeRow[];
};
export type PosCategoryRow = { id: string; name: string; menu_items: PosItemRow[] };
/** item_options columns (OPTION_SELECT in lib/order-pricing.ts). */
export type PosOptionRow = DbOption & { max_select: number; is_available: boolean };

export const POS_CATEGORY_SELECT = `id, name,
         menu_items ( id, category_id, name, base_price, is_available, aliases, image_url,
           item_sizes ( name, price, is_default, sort_order ) )`;

/** Display categories. Only AVAILABLE options are offered on screen (as before). */
export function buildPosCategories(rows: PosCategoryRow[], optionRows: PosOptionRow[]): PosCategory[] {
  const options = optionRows.filter((o) => o.is_available !== false);
  // An option applies to an item if it targets that item, the item's category,
  // or neither (restaurant-wide): the same rule as lib/order-pricing.ts.
  const groupsFor = (item: PosItemRow): PosOptionGroup[] => {
    const groups = new Map<string, PosOptionGroup>();
    for (const o of options) {
      const applies =
        o.menu_item_id === item.id ||
        (o.menu_item_id === null && o.category_id === item.category_id) ||
        (o.menu_item_id === null && o.category_id === null);
      if (!applies) continue;
      const g = groups.get(o.group_name) ?? { name: o.group_name, maxSelect: o.max_select, options: [] };
      g.maxSelect = Math.min(g.maxSelect, o.max_select);
      g.options.push({ name: o.name, priceDelta: Number(o.price_delta) });
      groups.set(o.group_name, g);
    }
    return [...groups.values()];
  };

  return rows
    .map((c) => ({
      id: c.id,
      name: c.name,
      items: c.menu_items.map((item): PosItem => {
        const sizes = item.item_sizes.map((s) => ({ name: s.name, price: Number(s.price), isDefault: s.is_default }));
        const shown = sizes.find((s) => s.isDefault) ?? sizes[0];
        return {
          id: item.id,
          name: item.name,
          price: shown ? shown.price : Number(item.base_price),
          available: item.is_available,
          sizes,
          optionGroups: groupsFor(item),
          search: [item.name, ...(item.aliases ?? [])].join(" ").toLowerCase(),
          ...(item.image_url ? { imageUrl: item.image_url } : {}),
        };
      }),
    }))
    .filter((c) => c.items.length > 0);
}

/** The pricing rows (same columns the server's priceLines reads). */
export function buildPricingRows(rows: PosCategoryRow[], optionRows: PosOptionRow[]): { items: DbItem[]; options: DbOption[] } {
  const items: DbItem[] = rows.flatMap((c) =>
    c.menu_items.map((i) => ({
      id: i.id,
      name: i.name,
      category_id: i.category_id,
      base_price: i.base_price,
      is_available: i.is_available,
      item_sizes: i.item_sizes.map((s) => ({ name: s.name, price: s.price, is_default: s.is_default })),
    })),
  );
  const options: DbOption[] = optionRows.map((o) => ({
    id: o.id,
    menu_item_id: o.menu_item_id,
    category_id: o.category_id,
    group_name: o.group_name,
    name: o.name,
    price_delta: o.price_delta,
    max_select: o.max_select,
    is_available: o.is_available,
  }));
  return { items, options };
}
