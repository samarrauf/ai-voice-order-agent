import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { menu as templateMenu, type MenuGroup } from "@/data/sites/olive-n-spice/menu";
import { PUBLIC_CATEGORY_SELECT, PUBLIC_OPTION_SELECT, buildPublicMenu, type PublicCategoryRow, type PublicOptionRow } from "@/lib/public-menu";

// Server loader for the public website menu. Reads ONE restaurant (found by restaurants.public_slug),
// only active, non-archived categories and available, non-archived items, in the POS order.
// Three small queries; the page caches the result for 60 seconds (app/olive-n-spice/_lib/site-menu.ts).
// Throws on any database error so the caller can fall back. Never reads menu_costs.

export async function fetchPublicMenu(slug: string): Promise<MenuGroup[]> {
  const restaurant = await supabaseAdmin.from("restaurants").select("id").eq("public_slug", slug).maybeSingle();
  if (restaurant.error) throw restaurant.error;
  if (!restaurant.data) throw new Error(`no restaurant with public_slug "${slug}"`);
  const rid = restaurant.data.id as string;

  const [categories, options] = await Promise.all([
    supabaseAdmin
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
    supabaseAdmin.from("item_options").select(PUBLIC_OPTION_SELECT).eq("restaurant_id", rid).eq("is_available", true).order("group_name").order("price_delta"),
  ]);
  if (categories.error) throw categories.error;
  if (options.error) throw options.error;
  return buildPublicMenu((categories.data ?? []) as unknown as PublicCategoryRow[], (options.data ?? []) as unknown as PublicOptionRow[], templateMenu);
}
