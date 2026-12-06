import "server-only";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase/server";
import {
  BILL_SETTINGS_SELECT,
  MENU_ITEM_SELECT,
  OPTION_SELECT,
  computeBill,
  discountSchema,
  itemSchema,
  pounds,
  priceLines,
  toOrderItemsPayload,
  type Bill,
  type BillSettingsRow,
  type DbItem,
  type DbOption,
} from "@/lib/order-pricing";
import { addressWithArea, type DeliveryAreaRow } from "@/lib/delivery";
import { activeDeliveryAreas, staffDeliveryCheck } from "@/lib/staff-delivery";

// An order typed in by staff on the POS: the body rules and the server-side pricing, shared by
// /api/staff/manual-order (online) and /api/staff/offline-sync (orders taken offline, sent later).
// THE MONEY RULE: only item ids, sizes, options and quantities come from the body. Every price is
// worked out here from the menu tables by priceLines + computeBill (lib/order-pricing.ts).

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const staffOrderFields = {
  // Optional: older dashboard tabs still send it. The restaurant itself comes from the login session.
  restaurant_id: z.guid().optional(),
  order_type: z.enum(["dine_in", "takeaway", "delivery"]).default("dine_in"),
  table_session_id: z.guid().nullish(),
  customer_name: optionalText(80),
  customer_phone: optionalText(30),
  delivery_address: optionalText(200),
  delivery_postcode: optionalText(12),
  // area_list restaurants (migration 0022): the area chosen on the POS.
  delivery_area: optionalText(80),
  notes: optionalText(300),
  discount: discountSchema.nullish(),
  items: z.array(itemSchema).min(1).max(30),
};

type OrderFields = {
  order_type: "dine_in" | "takeaway" | "delivery";
  table_session_id?: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  delivery_address: string | null;
  delivery_postcode: string | null;
  delivery_area: string | null;
};

/** The dine-in / delivery rules every staff order body must pass. */
export function withStaffOrderRules<T extends z.ZodType<OrderFields>>(schema: T) {
  return schema
    .refine((b) => b.order_type !== "dine_in" || !!b.table_session_id, {
      path: ["table_session_id"],
      message: "is required for a dine-in order",
    })
    .refine((b) => b.order_type !== "delivery" || !!b.customer_name, {
      path: ["customer_name"],
      message: "is required for a delivery order",
    })
    .refine((b) => b.order_type !== "delivery" || !!b.customer_phone, {
      path: ["customer_phone"],
      message: "is required for a delivery order",
    })
    // The driver has to be able to ring this number: at least 7 digits.
    .refine((b) => b.order_type !== "delivery" || (b.customer_phone ?? "").replace(/\D/g, "").length >= 7, {
      path: ["customer_phone"],
      message: "must be a real phone number (at least 7 digits)",
    })
    .refine((b) => b.order_type !== "delivery" || !!b.delivery_address, {
      path: ["delivery_address"],
      message: "is required for a delivery order",
    });
}

export const staffOrderSchema = withStaffOrderRules(z.object(staffOrderFields));
export type StaffOrderBody = z.infer<typeof staffOrderSchema>;

/** Why a staff order could not be priced; `kind` tells offline sync what it means. */
export type StaffOrderFailure = {
  ok: false;
  error: string;
  status: number;
  /** lookup = database trouble (try again later); table = the table is no longer seated; menu/discount/delivery = the order changed meaning. */
  kind: "lookup" | "table" | "menu" | "discount" | "delivery" | "restaurant";
};

export type StaffOrderBuilt = {
  ok: true;
  bill: Bill;
  sessionId: string | null;
  areaLabel: string | null;
  /** The two arguments of create_order_tx. */
  pOrder: Record<string, unknown>;
  pItems: ReturnType<typeof toOrderItemsPayload>;
};

/**
 * Prices a staff order from the database and builds the create_order_tx arguments.
 * Saves nothing. `rid` is always the login session's restaurant.
 */
export async function buildStaffOrder(
  rid: string,
  body: StaffOrderBody,
  /** P10b: a dine-in order whose table was seated offline: the session is made by the database later. */
  opts: { seatPending?: boolean } = {},
): Promise<StaffOrderBuilt | StaffOrderFailure> {
  // Only a dine-in order belongs to a table, even if a session id was sent.
  const sessionId = body.order_type === "dine_in" && !opts.seatPending ? body.table_session_id! : null;
  const isDelivery = body.order_type === "delivery";
  const itemIds = [...new Set(body.items.map((i) => i.menu_item_id))];
  const [sessionRes, itemsRes, optionsRes, settingsRes, areasRes] = await Promise.all([
    sessionId
      ? supabaseAdmin
          .from("table_sessions")
          .select("id, source, cleared_at")
          .eq("id", sessionId)
          .eq("restaurant_id", rid)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabaseAdmin.from("menu_items").select(MENU_ITEM_SELECT).eq("restaurant_id", rid).is("archived_at", null).in("id", itemIds),
    supabaseAdmin.from("item_options").select(OPTION_SELECT).eq("restaurant_id", rid),
    supabaseAdmin.from("restaurants").select(`${BILL_SETTINGS_SELECT}, delivery_mode`).eq("id", rid).maybeSingle(),
    isDelivery ? activeDeliveryAreas(rid) : Promise.resolve({ data: [] as DeliveryAreaRow[], error: null }),
  ]);
  if (sessionRes.error || itemsRes.error || optionsRes.error || settingsRes.error || areasRes.error) {
    console.error(
      "staff-order: lookup failed",
      sessionRes.error ?? itemsRes.error ?? optionsRes.error ?? settingsRes.error ?? areasRes.error,
    );
    return { ok: false, error: "database lookup failed", status: 500, kind: "lookup" };
  }
  const session = sessionRes.data as { id: string; source: string | null; cleared_at: string | null } | null;
  if (sessionId) {
    if (!session) return { ok: false, error: "table session not found for this restaurant", status: 404, kind: "table" };
    if (session.cleared_at) return { ok: false, error: "table is already cleared; seat the table first", status: 409, kind: "table" };
  }

  const menuById = new Map((itemsRes.data as unknown as DbItem[]).map((m) => [m.id, m]));
  const priced = priceLines(body.items, menuById, optionsRes.data as DbOption[]);
  if (!priced.ok) return { ok: false, error: priced.error, status: 400, kind: "menu" };
  const { lines, subtotalPence } = priced;
  if (!settingsRes.data) return { ok: false, error: "restaurant not found", status: 404, kind: "restaurant" };
  // Where we deliver, and the fee, by the same rules as the phone agent (lib/delivery.ts).
  const staffDelivery = staffDeliveryCheck(
    isDelivery,
    settingsRes.data as BillSettingsRow & { delivery_mode?: string | null },
    body.delivery_area,
    (areasRes.data ?? []) as DeliveryAreaRow[],
  );
  if (!staffDelivery.ok) return { ok: false, error: staffDelivery.error, status: 400, kind: "delivery" };
  const billed = computeBill(subtotalPence, body.order_type, staffDelivery.settings, body.discount);
  if (!billed.ok) return { ok: false, error: billed.error, status: 400, kind: "discount" };
  const { bill } = billed;
  const area = staffDelivery.area;

  return {
    ok: true,
    bill,
    sessionId: session?.id ?? null,
    areaLabel: area?.label ?? null,
    // Dine-in and takeaway are stored as 'pickup' (the orders table only allows
    // delivery/pickup); `source` + `table_session_id` is what marks an order dine-in.
    pOrder: {
      restaurant_id: rid,
      call_id: null,
      fulfilment_type: isDelivery ? "delivery" : "pickup",
      customer_name: body.customer_name,
      customer_phone: body.customer_phone,
      // An area_list order keeps its area in the address line, as the phone agent does.
      delivery_address: isDelivery ? addressWithArea(body.delivery_address!, area) : null,
      delivery_postcode: isDelivery ? body.delivery_postcode : null,
      subtotal: pounds(bill.subtotalPence),
      delivery_fee: pounds(bill.deliveryPence),
      discount_type: bill.discount.type,
      discount_value: bill.discount.value,
      discount_amount: pounds(bill.discountPence),
      discount_reason: bill.discount.reason,
      service_charge_amount: pounds(bill.serviceChargePence),
      tax_amount: pounds(bill.taxPence),
      rounding_amount: pounds(bill.roundingPence),
      total: pounds(bill.totalPence),
      payment_method: null,
      requested_time: null,
      notes: body.notes,
      // A delivery order is one staff took over the phone ('staff_phone'); dine-in keeps
      // the table session's source, takeaway stays 'walk_in'.
      source: isDelivery ? "staff_phone" : session?.source === "booking" ? "table_booking" : "walk_in",
      // Saved in the same insert as the order (create_order_tx, migration 0009). Null for takeaway.
      table_session_id: session?.id ?? null,
    },
    pItems: toOrderItemsPayload(lines),
  };
}
