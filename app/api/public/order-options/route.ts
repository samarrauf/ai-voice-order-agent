import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { DELIVERY_AREA_SELECT, deliveryModeOf, type DeliveryAreaRow } from "@/lib/delivery";
import { checkOpen } from "@/lib/opening-hours";
import { deliveryFeePence, pence, pounds } from "@/lib/order-pricing";
import { checkOrigin, slugForRequest } from "@/lib/online-order";
import { activeTables, loadRestaurantBySlug } from "@/lib/online-order-server";

// PUBLIC (D1): what the website checkout may offer right now: the enabled order types, the tables, the delivery
// areas and fee, the minimum order. The restaurant is found from the host (or ?slug= on other hosts).
// Nothing private: no cost, no staff, no ids except table ids.

const production = process.env.NODE_ENV === "production";

export async function GET(request: Request) {
  const origin = checkOrigin(request.headers.get("origin"), request.headers.get("host"), production);
  if (!origin.ok) return NextResponse.json({ success: false, error: "origin not allowed" }, { status: 403 });
  const reply = (body: unknown, status = 200) => {
    const res = NextResponse.json(body, { status });
    res.headers.set("Cache-Control", "no-store");
    if (origin.allowOrigin) {
      res.headers.set("Access-Control-Allow-Origin", origin.allowOrigin);
      res.headers.set("Vary", "Origin");
    }
    return res;
  };

  const url = new URL(request.url);
  const slug = slugForRequest(request.headers.get("host"), url.searchParams.get("slug"));
  if (!slug) return reply({ success: false, error: "restaurant not found" }, 404);
  const loaded = await loadRestaurantBySlug(slug);
  if (!loaded.ok) return reply({ success: false, error: loaded.error }, loaded.status);
  const r = loaded.restaurant;

  if (!r.online_ordering_enabled) return reply({ success: true, enabled: false });

  const types = [
    r.online_dine_in_enabled && "dine_in",
    r.online_pickup_enabled && "pickup",
    r.online_delivery_enabled && "delivery",
  ].filter(Boolean) as string[];

  const mode = deliveryModeOf(r.delivery_mode);
  const [tables, areas] = await Promise.all([
    r.online_dine_in_enabled ? activeTables(r.id) : Promise.resolve({ data: [], error: null }),
    r.online_delivery_enabled && mode === "area_list"
      ? supabaseAdmin.from("delivery_areas").select(DELIVERY_AREA_SELECT).eq("restaurant_id", r.id).eq("is_active", true).order("label")
      : Promise.resolve({ data: [] as DeliveryAreaRow[], error: null }),
  ]);
  if (tables.error || areas.error) {
    console.error("order-options: lookup failed", tables.error ?? areas.error);
    return reply({ success: false, error: "something went wrong, please try again" }, 500);
  }

  const baseFee = deliveryFeePence(r.delivery_fee);
  const feeFor = (a: DeliveryAreaRow) => {
    const f = deliveryFeePence(a.fee_override ?? r.delivery_fee);
    return f.ok ? pounds(f.pence) : null;
  };

  return reply({
    success: true,
    enabled: true,
    restaurant: { name: r.name, currency: r.currency ?? null },
    open_now: r.is_accepting_orders && checkOpen(r.opening_hours, r.timezone).open,
    order_types: types,
    min_order: pounds(pence(r.online_min_order ?? 0)),
    tables: ((tables.data ?? []) as { id: string; table_number: string; seats: number }[]).map((t) => ({
      id: t.id,
      number: t.table_number,
      seats: t.seats,
    })),
    delivery: r.online_delivery_enabled
      ? {
          mode,
          fee: baseFee.ok ? pounds(baseFee.pence) : null,
          areas: ((areas.data ?? []) as DeliveryAreaRow[]).map((a) => ({ label: a.label, fee: feeFor(a) })),
        }
      : null,
    // The bill rules (no secrets): the checkout runs the same computeBill as the server to show a summary.
    bill: {
      delivery_fee: 0,
      tax_rate_percent: Number(r.tax_rate_percent),
      service_charge_percent: Number(r.service_charge_percent),
      service_charge_applies_to: r.service_charge_applies_to,
      max_discount_percent: Number(r.max_discount_percent),
      rounding_step: r.rounding_step === null || r.rounding_step === undefined ? null : Number(r.rounding_step),
      currency: r.currency ?? null,
    },
    payment: "Pay at the restaurant (dine-in, pickup) or cash on delivery",
  });
}
