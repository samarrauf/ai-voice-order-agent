import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { clampDiscount } from "@/lib/order-adjust";
import {
  BILL_SETTINGS_SELECT,
  MENU_ITEM_SELECT,
  OPTION_SELECT,
  computeBill,
  pence,
  pounds,
  priceLines,
  toOrderItemsPayload,
  type BillSettingsRow,
  type DbItem,
  type DbOption,
} from "@/lib/order-pricing";

// P10b: the arguments of add_items_to_order_tx for adding items to a running dine-in bill, priced
// by the same rules as /api/staff/add-items: item prices from the menu tables (priceLines), the
// whole bill again by computeBill with the order's own discount. Saves nothing. The database
// function refuses ('changed') if the bill changed after this was read; callers read again.

export type Addition =
  | {
      ok: true;
      pItems: ReturnType<typeof toOrderItemsPayload>;
      expectedSubtotal: number;
      bill: Record<string, number>;
      /** The bill in pence, for the response (billForResponse). */
      computed: Extract<ReturnType<typeof computeBill>, { ok: true }>["bill"];
      /** The new item lines (name, quantity, prices) the caller may need. */
      lines: Extract<ReturnType<typeof priceLines>, { ok: true }>["lines"];
    }
  | { ok: false; kind: "lookup" | "order" | "menu" | "discount"; error: string };

type Item = { menu_item_id: string; size_name?: string | null; quantity: number; options?: string[] };

export async function priceAddition(rid: string, orderId: string, items: Item[]): Promise<Addition> {
  const itemIds = [...new Set(items.map((i) => i.menu_item_id))];
  const [orderRes, itemsRes, optionsRes, settingsRes] = await Promise.all([
    supabaseAdmin
      .from("orders")
      .select("id, discount_type, discount_value, discount_reason, order_items ( line_total, voided_at )")
      .eq("id", orderId)
      .eq("restaurant_id", rid)
      .maybeSingle(),
    supabaseAdmin.from("menu_items").select(MENU_ITEM_SELECT).eq("restaurant_id", rid).is("archived_at", null).in("id", itemIds),
    supabaseAdmin.from("item_options").select(OPTION_SELECT).eq("restaurant_id", rid),
    supabaseAdmin.from("restaurants").select(BILL_SETTINGS_SELECT).eq("id", rid).maybeSingle(),
  ]);
  const err = orderRes.error ?? itemsRes.error ?? optionsRes.error ?? settingsRes.error;
  if (err) {
    console.error("order-addition: lookup failed", err);
    return { ok: false, kind: "lookup", error: "database lookup failed" };
  }
  const order = orderRes.data as unknown as OrderRow | null;
  if (!order) return { ok: false, kind: "order", error: "order not found" };
  if (!settingsRes.data) return { ok: false, kind: "lookup", error: "restaurant not found" };

  const menuById = new Map((itemsRes.data as unknown as DbItem[]).map((m) => [m.id, m]));
  const priced = priceLines(
    items.map((i) => ({ menu_item_id: i.menu_item_id, size_name: i.size_name ?? null, quantity: i.quantity, options: i.options ?? [] })),
    menuById,
    optionsRes.data as DbOption[],
  );
  if (!priced.ok) return { ok: false, kind: "menu", error: priced.error };

  const billed = billAfter(order, settingsRes.data as unknown as BillSettingsRow, priced.subtotalPence);
  if (!billed.ok) return { ok: false, kind: "discount", error: billed.error };
  return { ok: true, pItems: toOrderItemsPayload(priced.lines), lines: priced.lines, ...billed.result };
}

type OrderRow = {
  discount_type: string;
  discount_value: number | string;
  discount_reason: string | null;
  order_items: { line_total: number | string; voided_at: string | null }[];
};

/** The whole running bill again with `addedPence` more food (the order keeps its own discount). */
function billAfter(order: OrderRow, settings: BillSettingsRow, addedPence: number) {
  // Voided lines are not part of the bill.
  const oldPence = order.order_items.reduce((n, i) => (i.voided_at ? n : n + pence(i.line_total)), 0);
  // A discount saved earlier may now be above the cap (settings changed): it shrinks to fit, like a void does, instead of blocking the addition.
  const newSubtotal = oldPence + addedPence;
  const { discount } = clampDiscount(newSubtotal, settings, {
    type: order.discount_type as "none" | "percent" | "fixed",
    value: Number(order.discount_value),
    reason: order.discount_reason,
  });
  const billed = computeBill(newSubtotal, "dine_in", settings, discount);
  if (!billed.ok) return { ok: false as const, error: billed.error };
  const b = billed.bill;
  return {
    ok: true as const,
    result: {
      computed: b,
      expectedSubtotal: pounds(oldPence),
      bill: {
        subtotal: pounds(b.subtotalPence),
        discount_amount: pounds(b.discountPence),
        service_charge_amount: pounds(b.serviceChargePence),
        tax_amount: pounds(b.taxPence),
        rounding_amount: pounds(b.roundingPence),
        total: pounds(b.totalPence),
      },
    },
  };
}

/**
 * D2: the same bill for lines that are ALREADY priced (a website order snapshot: the customer keeps
 * the prices they were shown). Only the running order and the bill settings are read.
 */
export async function billForPricedAddition(
  rid: string,
  orderId: string,
  addedPence: number,
): Promise<
  | { ok: true; expectedSubtotal: number; bill: Record<string, number> }
  | { ok: false; kind: "lookup" | "order" | "discount"; error: string }
> {
  const [orderRes, settingsRes] = await Promise.all([
    supabaseAdmin
      .from("orders")
      .select("id, discount_type, discount_value, discount_reason, order_items ( line_total, voided_at )")
      .eq("id", orderId)
      .eq("restaurant_id", rid)
      .maybeSingle(),
    supabaseAdmin.from("restaurants").select(BILL_SETTINGS_SELECT).eq("id", rid).maybeSingle(),
  ]);
  if (orderRes.error || settingsRes.error) {
    console.error("order-addition: lookup failed", orderRes.error ?? settingsRes.error);
    return { ok: false, kind: "lookup", error: "database lookup failed" };
  }
  if (!orderRes.data) return { ok: false, kind: "order", error: "order not found" };
  if (!settingsRes.data) return { ok: false, kind: "lookup", error: "restaurant not found" };
  const billed = billAfter(orderRes.data as unknown as OrderRow, settingsRes.data as unknown as BillSettingsRow, addedPence);
  if (!billed.ok) return { ok: false, kind: "discount", error: billed.error };
  return { ok: true, expectedSubtotal: billed.result.expectedSubtotal, bill: billed.result.bill };
}
