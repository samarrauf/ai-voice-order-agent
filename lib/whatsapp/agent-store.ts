import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { loadRestaurantById, type AgentRestaurant } from "@/lib/online-order-server";
import { DELIVERY_AREA_SELECT } from "@/lib/delivery";
import type { MenuCategoryRow, MenuOptionRow } from "./agent-rules";

// W2: every database READ the agent's tools make. Each query names the restaurant (`restaurantId` comes from
// the webhook's number mapping) and, where it is about a customer, that customer's phone. A query that fails
// throws: the tool turns it into the "system problem" answer and a handoff. Nothing here writes.

export type HistoryOrder = {
  id: string;
  order_number: string;
  created_at: string;
  order_type: string;
  status: string;
  total: number;
  items: { name: string; size: string | null; quantity: number }[];
};

export type OrderStatusRow = {
  order_number: string;
  /** online_orders.status: pending_approval | accepted | rejected | expired */
  status: string;
  order_type: string;
  total: number;
  created_at: string;
  /** The POS order's own status (new, preparing, ready, completed...) once staff accepted it. */
  kitchen_status: string | null;
};

export interface AgentStore {
  restaurant(restaurantId: string): Promise<AgentRestaurant | null>;
  menu(restaurantId: string): Promise<{ categories: MenuCategoryRow[]; options: MenuOptionRow[] }>;
  deliveryAreas(restaurantId: string): Promise<{ label: string; fee_override: number | string | null }[]>;
  /** The customer's last orders (newest first, cancelled left out). `phoneKey` = last 10 digits. */
  history(restaurantId: string, phoneKey: string, limit: number): Promise<{ orders: HistoryOrder[]; lastAddress: string | null }>;
  /** Online order requests of this phone, newest first; one number when given. */
  orderStatuses(restaurantId: string, e164: string, orderNumber: string | null): Promise<OrderStatusRow[]>;
  /** How many WhatsApp order requests this phone made since `sinceIso`. */
  recentOrderRequests(restaurantId: string, e164: string, sinceIso: string): Promise<number>;
}

const phoneKeyOf = (raw: string | null | undefined) => (raw ?? "").replace(/\D/g, "").slice(-10);

export const supabaseAgentStore: AgentStore = {
  async restaurant(restaurantId) {
    const loaded = await loadRestaurantById(restaurantId);
    if (loaded.ok) return loaded.restaurant;
    if (loaded.status === 404) return null;
    throw new Error("restaurant lookup failed");
  },

  async menu(restaurantId) {
    const [categories, options] = await Promise.all([
      supabaseAdmin
        .from("menu_categories")
        .select("id, name, menu_items ( id, category_id, name, base_price, is_available, item_sizes ( name, price, is_default, sort_order ) )")
        .eq("restaurant_id", restaurantId)
        .eq("is_active", true)
        .is("archived_at", null)
        .is("menu_items.archived_at", null)
        .eq("menu_items.is_available", true)
        .order("sort_order")
        .order("sort_order", { referencedTable: "menu_items" }),
      supabaseAdmin
        .from("item_options")
        .select("menu_item_id, category_id, group_name, name, price_delta")
        .eq("restaurant_id", restaurantId)
        .eq("is_available", true)
        .order("group_name")
        .order("price_delta"),
    ]);
    if (categories.error || options.error) throw new Error("menu load failed");
    return {
      categories: ((categories.data ?? []) as unknown as MenuCategoryRow[]).filter((c) => c.menu_items.length > 0),
      options: (options.data ?? []) as unknown as MenuOptionRow[],
    };
  },

  async deliveryAreas(restaurantId) {
    const { data, error } = await supabaseAdmin
      .from("delivery_areas")
      .select(DELIVERY_AREA_SELECT)
      .eq("restaurant_id", restaurantId)
      .eq("is_active", true);
    if (error) throw new Error("delivery areas load failed");
    return (data ?? []) as { label: string; fee_override: number | string | null }[];
  },

  async history(restaurantId, key, limit) {
    if (key.length < 10) return { orders: [], lastAddress: null };
    const { data, error } = await supabaseAdmin
      .from("orders")
      .select("id, order_number, created_at, status, total, fulfilment_type, customer_phone, delivery_address")
      .eq("restaurant_id", restaurantId)
      .neq("status", "cancelled")
      // Wildcards between the digits, because numbers are stored with spaces or dashes too.
      .ilike("customer_phone", `%${key.split("").join("%")}%`)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error("history load failed");
    const mine = (data ?? []).filter((o) => phoneKeyOf(o.customer_phone as string) === key);
    const recent = mine.slice(0, limit);
    const lastAddress = (mine.find((o) => typeof o.delivery_address === "string" && o.delivery_address.trim())?.delivery_address as string | undefined) ?? null;
    if (!recent.length) return { orders: [], lastAddress };

    const items = await supabaseAdmin
      .from("order_items")
      .select("order_id, item_name, size_name, quantity")
      .in("order_id", recent.map((o) => o.id as string));
    if (items.error) throw new Error("history items load failed");
    return {
      orders: recent.map((o) => ({
        id: o.id as string,
        order_number: o.order_number as string,
        created_at: o.created_at as string,
        order_type: o.fulfilment_type as string,
        status: o.status as string,
        total: Number(o.total),
        items: (items.data ?? [])
          .filter((i) => i.order_id === o.id)
          .map((i) => ({ name: i.item_name as string, size: (i.size_name as string | null) ?? null, quantity: Number(i.quantity) })),
      })),
      lastAddress,
    };
  },

  async orderStatuses(restaurantId, e164, orderNumber) {
    let q = supabaseAdmin
      .from("online_orders")
      .select("order_number, status, order_type, total, created_at, order_id")
      .eq("restaurant_id", restaurantId)
      .eq("customer_phone", e164);
    if (orderNumber) q = q.eq("order_number", orderNumber.toUpperCase());
    const { data, error } = await q.order("created_at", { ascending: false }).limit(orderNumber ? 1 : 3);
    if (error) throw new Error("order status load failed");
    const rows = data ?? [];
    const linked = rows.map((r) => r.order_id as string | null).filter((v): v is string => !!v);
    const kitchen = new Map<string, string>();
    if (linked.length) {
      const orders = await supabaseAdmin.from("orders").select("id, status").eq("restaurant_id", restaurantId).in("id", linked);
      if (orders.error) throw new Error("order status load failed");
      for (const o of orders.data ?? []) kitchen.set(o.id as string, o.status as string);
    }
    return rows.map((r) => ({
      order_number: r.order_number as string,
      status: r.status as string,
      order_type: r.order_type as string,
      total: Number(r.total),
      created_at: r.created_at as string,
      kitchen_status: r.order_id ? (kitchen.get(r.order_id as string) ?? null) : null,
    }));
  },

  async recentOrderRequests(restaurantId, e164, sinceIso) {
    const { data, error } = await supabaseAdmin
      .from("online_orders")
      .select("id")
      .eq("restaurant_id", restaurantId)
      .eq("channel", "whatsapp")
      .eq("customer_phone", e164)
      .gte("created_at", sinceIso)
      .limit(100);
    if (error) throw new Error("order request count failed");
    return (data ?? []).length;
  },
};
