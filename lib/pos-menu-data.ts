import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { OPTION_SELECT } from "@/lib/order-pricing";
import { POS_CATEGORY_SELECT, buildPosCategories, buildPricingRows, type PosCategoryRow, type PosOptionRow } from "@/lib/pos-menu";

// Server loader for the POS menu (the POS page and the offline snapshot use the same rows).
// Two queries, run in parallel. Never reads menu_costs.

export async function loadPosMenu(rid: string) {
  const [categoriesRes, optionsRes] = await Promise.all([
    supabaseAdmin
      .from("menu_categories")
      .select(POS_CATEGORY_SELECT)
      .eq("restaurant_id", rid)
      .eq("is_active", true)
      .is("archived_at", null)
      .is("menu_items.archived_at", null)
      .order("sort_order")
      .order("sort_order", { referencedTable: "menu_items" })
      .order("sort_order", { referencedTable: "menu_items.item_sizes" }),
    supabaseAdmin.from("item_options").select(OPTION_SELECT).eq("restaurant_id", rid).order("group_name").order("price_delta"),
  ]);
  if (categoriesRes.error || optionsRes.error) return { ok: false as const, error: categoriesRes.error ?? optionsRes.error };
  const rows = (categoriesRes.data ?? []) as unknown as PosCategoryRow[];
  const options = (optionsRes.data ?? []) as unknown as PosOptionRow[];
  return { ok: true as const, categories: buildPosCategories(rows, options), pricing: buildPricingRows(rows, options) };
}
