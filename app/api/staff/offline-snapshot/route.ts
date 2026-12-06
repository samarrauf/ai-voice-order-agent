import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/staff-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { BILL_SETTINGS_SELECT, type BillSettingsRow } from "@/lib/order-pricing";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { loadPosMenu } from "@/lib/pos-menu-data";
import { loadFloor } from "@/lib/tables-data";
import { SNAPSHOT_VERSION, type OfflineSnapshot } from "@/lib/offline-pricing";

// P10: the copy of the POS menu and bill settings the device keeps in IndexedDB, so the POS can
// show the menu and a provisional bill while the internet is down. Refreshed often while online.
// Only what every staff member already sees on the POS: names, display prices, sizes, options,
// tax/service/discount settings and which tables are seated. NEVER cost or profit (menu_costs
// is not read; tests/offline-sync.test.ts checks every key). The restaurant comes from the session.

export async function GET(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;

  const [restaurantRes, menu, floor] = await Promise.all([
    supabaseAdmin.from("restaurants").select(`name, timezone, ${BILL_SETTINGS_SELECT}`).eq("id", rid).maybeSingle(),
    loadPosMenu(rid),
    loadFloor(rid).catch((e) => ({ error: e as unknown })),
  ]);
  if (restaurantRes.error || !restaurantRes.data || !menu.ok || "error" in floor) {
    console.error("offline-snapshot: load failed", restaurantRes.error ?? (menu.ok ? null : menu.error) ?? ("error" in floor ? floor.error : null));
    return NextResponse.json({ success: false, error: "could not load the menu" }, { status: 500 });
  }
  const r = restaurantRes.data as unknown as BillSettingsRow & { name: string; timezone: string | null };
  const snapshot: OfflineSnapshot = {
    version: SNAPSHOT_VERSION,
    restaurantId: rid,
    restaurantName: r.name,
    currency: r.currency ?? DEFAULT_CURRENCY,
    timeZone: r.timezone ?? null,
    fetchedAt: new Date().toISOString(),
    settings: {
      delivery_fee: r.delivery_fee,
      tax_rate_percent: r.tax_rate_percent,
      service_charge_percent: r.service_charge_percent,
      service_charge_applies_to: r.service_charge_applies_to,
      max_discount_percent: r.max_discount_percent,
      rounding_step: r.rounding_step,
      currency: r.currency,
    },
    pricing: menu.pricing,
    categories: menu.categories,
    tables: floor.tables
      .filter((t) => t.isActive)
      .map((t) => ({ id: t.id, number: t.number, seats: t.seats, sessionId: t.session?.id ?? null, partySize: t.session?.partySize ?? null })),
  };
  return NextResponse.json({ success: true, snapshot }, { headers: { "cache-control": "no-store" } });
}
