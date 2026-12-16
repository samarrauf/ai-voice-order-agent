import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import {
  BILL_SETTINGS_SELECT,
  MENU_ITEM_SELECT,
  OPTION_SELECT,
  computeBill,
  pence,
  pounds,
  priceLines,
  toOrderItemsPayload,
  type Bill,
  type BillSettingsRow,
  type DbItem,
  type DbOption,
} from "@/lib/order-pricing";
import {
  DELIVERY_AREA_SELECT,
  DELIVERY_REFUSAL_ERROR,
  addressWithArea,
  decideDelivery,
  deliveryModeOf,
  type DeliveryAreaRow,
} from "@/lib/delivery";
import { checkOpen, type OpeningHours } from "@/lib/opening-hours";
import { normalizeOnlinePhone, type OnlineOrderBody, type OnlineOrderType } from "@/lib/online-order";

// D1 server half: find the restaurant, check it takes website orders right now, and price the order.
// Nothing here trusts the browser: the restaurant comes from the host or slug, every price from the menu tables.

const RESTAURANT_SELECT = `id, name, timezone, is_accepting_orders, opening_hours, delivery_mode, public_slug,
  online_ordering_enabled, online_dine_in_enabled, online_pickup_enabled, online_delivery_enabled, online_min_order,
  ${BILL_SETTINGS_SELECT}`;

export type OnlineRestaurant = BillSettingsRow & {
  id: string;
  name: string;
  timezone: string;
  is_accepting_orders: boolean;
  opening_hours: OpeningHours | null;
  delivery_mode: string | null;
  public_slug: string | null;
  online_ordering_enabled: boolean;
  online_dine_in_enabled: boolean;
  online_pickup_enabled: boolean;
  online_delivery_enabled: boolean;
  online_min_order: number | string;
};

/** `code` is a short machine word for callers that want to word the refusal themselves (the WhatsApp agent). */
export type Failure = { ok: false; status: number; error: string; code?: string };
const fail = (status: number, error: string, code?: string): Failure => ({ ok: false, status, error, ...(code ? { code } : {}) });

export async function loadRestaurantBySlug(slug: string): Promise<{ ok: true; restaurant: OnlineRestaurant } | Failure> {
  const { data, error } = await supabaseAdmin.from("restaurants").select(RESTAURANT_SELECT).eq("public_slug", slug).maybeSingle();
  if (error) {
    console.error("online-order: restaurant lookup failed", error);
    return fail(500, "something went wrong, please try again", "system");
  }
  if (!data) return fail(404, "restaurant not found");
  return { ok: true, restaurant: data as unknown as OnlineRestaurant };
}

export const typeEnabled = (r: OnlineRestaurant, type: OnlineOrderType) =>
  type === "dine_in" ? r.online_dine_in_enabled : type === "pickup" ? r.online_pickup_enabled : r.online_delivery_enabled;

/** Switch on, restaurant taking orders, and open now. `type` = null checks only the master switch. */
export function checkOrderable(r: OnlineRestaurant, type: OnlineOrderType | null, now = new Date()): Failure | null {
  if (!r.online_ordering_enabled) return fail(403, "online ordering is not available", "ordering_off");
  if (type && !typeEnabled(r, type)) return fail(403, "this order type is not available", "type_off");
  if (!r.is_accepting_orders) return fail(409, "the restaurant is not taking orders right now", "not_accepting");
  if (!checkOpen(r.opening_hours, r.timezone, now).open) return fail(409, "the restaurant is closed right now", "closed");
  return null;
}

export type OnlineTable = { id: string; table_number: string; seats: number };

export async function activeTables(rid: string): Promise<{ data: OnlineTable[]; error: unknown }> {
  const res = await supabaseAdmin
    .from("restaurant_tables")
    .select("id, table_number, seats")
    .eq("restaurant_id", rid)
    .eq("is_active", true)
    .order("table_number");
  return { data: (res.data ?? []) as OnlineTable[], error: res.error };
}

const tableKey = (s: string) => s.trim().toLowerCase().replace(/^table\s*/, "");

export type OnlineOrderBuilt = {
  ok: true;
  bill: Bill;
  pOrder: Record<string, unknown>;
};

/** Prices the order and checks everything about it. Saves nothing. `rid` comes from the host/slug lookup. */
export async function buildOnlineOrder(
  r: OnlineRestaurant,
  body: OnlineOrderBody,
  phone: string,
  ipHash: string | null,
): Promise<OnlineOrderBuilt | Failure> {
  const rid = r.id;
  const isDelivery = body.order_type === "delivery";
  const itemIds = [...new Set(body.items.map((i) => i.menu_item_id))];
  const [itemsRes, optionsRes, tablesRes, areasRes] = await Promise.all([
    supabaseAdmin.from("menu_items").select(MENU_ITEM_SELECT).eq("restaurant_id", rid).is("archived_at", null).in("id", itemIds),
    supabaseAdmin.from("item_options").select(OPTION_SELECT).eq("restaurant_id", rid),
    body.order_type === "dine_in" ? activeTables(rid) : Promise.resolve({ data: [] as OnlineTable[], error: null }),
    isDelivery
      ? supabaseAdmin.from("delivery_areas").select(DELIVERY_AREA_SELECT).eq("restaurant_id", rid).eq("is_active", true)
      : Promise.resolve({ data: [] as DeliveryAreaRow[], error: null }),
  ]);
  if (itemsRes.error || optionsRes.error || tablesRes.error || areasRes.error) {
    console.error("online-order: lookup failed", itemsRes.error ?? optionsRes.error ?? tablesRes.error ?? areasRes.error);
    return fail(500, "something went wrong, please try again", "system");
  }

  // Dine-in: the customer picks a table; it must be one of THIS restaurant's active tables.
  let table: OnlineTable | null = null;
  if (body.order_type === "dine_in") {
    const wanted = tableKey(body.table!);
    table = tablesRes.data.find((t) => t.id === body.table || tableKey(t.table_number) === wanted) ?? null;
    if (!table) return fail(400, "that table is not available");
  }

  const priced = priceLines(
    body.items,
    new Map((itemsRes.data as unknown as DbItem[]).map((m) => [m.id, m])),
    optionsRes.data as DbOption[],
  );
  if (!priced.ok) return fail(400, priced.error, "item_problem");
  const { lines, subtotalPence } = priced;

  const minPence = pence(r.online_min_order ?? 0);
  if (minPence > 0 && subtotalPence < minPence) return fail(400, "the order is below the minimum order amount", "below_minimum");

  // Delivery: the area/postcode must be one we deliver to, and the fee comes from the settings (or the area).
  let settings: BillSettingsRow = r;
  let area: DeliveryAreaRow | null = null;
  if (isDelivery) {
    const decision = decideDelivery(
      deliveryModeOf(r.delivery_mode),
      { area: body.delivery_area, postcode: body.delivery_postcode },
      (areasRes.data ?? []) as DeliveryAreaRow[],
      r.delivery_fee,
    );
    if (!decision.ok) return fail(400, DELIVERY_REFUSAL_ERROR[decision.reason], `delivery_${decision.reason}`);
    area = decision.area;
    settings = { ...r, delivery_fee: decision.fee };
  }

  // Service charge is the restaurant's own rule for dine-in only; delivery fee never carries one.
  const kind = body.order_type === "dine_in" ? "dine_in" : body.order_type === "pickup" ? "takeaway" : "delivery";
  const billed = computeBill(subtotalPence, kind, settings, null);
  if (!billed.ok) {
    console.error("online-order: bill failed", billed.error);
    return fail(500, "something went wrong, please try again", "system");
  }
  const { bill } = billed;

  return {
    ok: true,
    bill,
    pOrder: {
      restaurant_id: rid,
      order_type: body.order_type,
      table_id: table?.id ?? null,
      table_number: table?.table_number ?? null,
      customer_name: body.customer_name,
      customer_phone: phone,
      delivery_address: isDelivery ? addressWithArea(body.delivery_address!, area) : null,
      delivery_area: area?.label ?? null,
      notes: body.notes,
      items: toOrderItemsPayload(lines),
      subtotal: pounds(bill.subtotalPence),
      delivery_fee: pounds(bill.deliveryPence),
      service_charge_amount: pounds(bill.serviceChargePence),
      tax_amount: pounds(bill.taxPence),
      rounding_amount: pounds(bill.roundingPence),
      total: pounds(bill.totalPence),
      idempotency_key: body.idempotency_key,
      ip_hash: ipHash,
    },
  };
}

export type SubmitOptions = {
  ipHash?: string | null;
  /** Default "website". "whatsapp" is used by the WhatsApp agent (W2). */
  channel?: "website" | "whatsapp";
  waMessageId?: string | null;
  /** The chat's phone as whatsapp_chats.contact_phone (digits), saved so the request links to its chat. */
  waContactPhone?: string | null;
  /** Refuses (before anything is saved) an order whose total is above this many pence/paisa. Website: not set. */
  maxTotalPence?: number;
  now?: Date;
};

export type SubmittedOrder = { id: string; order_number: string; total: number | string; order_type: string };
export type SubmitResult = { ok: true; duplicate: boolean; order: SubmittedOrder } | Failure;

/**
 * The ONE way an online order request is made, for the website (D1) and for WhatsApp (W2).
 * Same rules in the same order: restaurant switches + hours -> phone -> prices/sizes/extras/delivery from the
 * menu tables (nothing in `body` carries a price) -> one database transaction (idempotency + limits).
 * It saves a pending request only: the real order is made when staff Accept (D2).
 */
export async function submitOnlineOrder(
  restaurant: OnlineRestaurant,
  body: OnlineOrderBody,
  opts: SubmitOptions = {},
): Promise<SubmitResult> {
  const blocked = checkOrderable(restaurant, body.order_type, opts.now);
  if (blocked) return blocked;

  const phone = normalizeOnlinePhone(body.customer_phone);
  if (!phone) return fail(400, "invalid order: customer_phone must be a Pakistani mobile number (03xx... or +92...)", "invalid_phone");

  const built = await buildOnlineOrder(restaurant, body, phone, opts.ipHash ?? null);
  if (!built.ok) return built;
  if (opts.maxTotalPence !== undefined && built.bill.totalPence > opts.maxTotalPence) {
    return fail(400, "the order total is above the allowed maximum", "total_too_large");
  }

  const channel = opts.channel ?? "website";
  const { data, error } = await supabaseAdmin.rpc("create_online_order_tx", {
    p_order: {
      ...built.pOrder,
      channel,
      wa_message_id: channel === "whatsapp" ? (opts.waMessageId ?? null) : null,
      wa_contact_phone: channel === "whatsapp" ? (opts.waContactPhone ?? null) : null,
    },
  });
  if (error || !data) {
    console.error("online-order: create_online_order_tx failed", error);
    return fail(500, "something went wrong, please try again", "system");
  }
  const result = data as { ok: boolean; error?: string; duplicate?: boolean; order?: SubmittedOrder };
  if (!result.ok || !result.order) {
    if (result.error === "rate_limited") return fail(429, "too many orders, please wait a few minutes", "rate_limited");
    if (result.error === "too_many_pending") return fail(429, "you already have orders waiting for the restaurant", "too_many_pending");
    return fail(500, "something went wrong, please try again", "system");
  }
  return { ok: true, duplicate: result.duplicate === true, order: result.order };
}

const RESTAURANT_BY_ID_SELECT = `${RESTAURANT_SELECT}, whatsapp_agent_enabled, address_line, city`;

export type AgentRestaurant = OnlineRestaurant & {
  whatsapp_agent_enabled: boolean;
  address_line: string | null;
  city: string | null;
};

/** W2: the restaurant by its id (the id comes from the webhook's number mapping, never from a customer or the model). */
export async function loadRestaurantById(rid: string): Promise<{ ok: true; restaurant: AgentRestaurant } | Failure> {
  const { data, error } = await supabaseAdmin.from("restaurants").select(RESTAURANT_BY_ID_SELECT).eq("id", rid).maybeSingle();
  if (error) {
    console.error("online-order: restaurant lookup failed", error);
    return fail(500, "something went wrong, please try again", "system");
  }
  if (!data) return fail(404, "restaurant not found", "not_found");
  return { ok: true, restaurant: data as unknown as AgentRestaurant };
}
