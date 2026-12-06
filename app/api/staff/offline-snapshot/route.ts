import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/staff-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { BILL_SETTINGS_SELECT, type BillSettingsRow } from "@/lib/order-pricing";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { loadPosMenu } from "@/lib/pos-menu-data";
import { loadFloor } from "@/lib/tables-data";
import { SNAPSHOT_VERSION, type OfflineSnapshot } from "@/lib/offline-pricing";
import { can } from "@/lib/permissions";

// P10: the copy of the POS menu and bill settings the device keeps in IndexedDB, so the POS can
// show the menu and a provisional bill while the internet is down. Refreshed often while online.
// Only what every staff member already sees on the POS: names, display prices, sizes, options,
// tax/service/discount settings and which tables are seated. NEVER cost or profit (menu_costs
// is not read; tests/offline-sync.test.ts checks every key). The restaurant comes from the session.

export async function GET(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;
  if (new URL(request.url).searchParams.has("restaurant_id")) return NextResponse.json({ success: false, error: "forbidden" }, { status: 403 });

  const role = auth.staff.role;
  const [restaurantRes, menu, floor, shiftRes, catRes] = await Promise.all([
    supabaseAdmin.from("restaurants").select(`name, timezone, require_shift, ${BILL_SETTINGS_SELECT}`).eq("id", rid).maybeSingle(),
    loadPosMenu(rid),
    loadFloor(rid).catch((e) => ({ error: e as unknown })),
    supabaseAdmin.from("shifts").select("id, opened_at").eq("restaurant_id", rid).eq("status", "open").maybeSingle(),
    can(role, "manage_expenses")
      ? supabaseAdmin.from("expense_categories").select("id, name").eq("restaurant_id", rid).eq("is_active", true).order("name")
      : Promise.resolve({ data: [] as { id: string; name: string }[], error: null }),
  ]);
  if (restaurantRes.error || !restaurantRes.data || !menu.ok || "error" in floor || shiftRes.error || catRes.error) {
    console.error(
      "offline-snapshot: load failed",
      restaurantRes.error ?? (menu.ok ? null : menu.error) ?? ("error" in floor ? floor.error : null) ?? shiftRes.error ?? catRes.error,
    );
    return NextResponse.json({ success: false, error: "could not load the menu" }, { status: 500 });
  }
  const r = restaurantRes.data as unknown as BillSettingsRow & { name: string; timezone: string | null; require_shift: boolean | null };
  const activeSections = new Set(floor.sections.filter((x) => x.is_active).map((x) => x.id));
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
      .map((t) => ({
        id: t.id,
        number: t.number,
        seats: t.seats,
        sessionId: t.session?.id ?? null,
        partySize: t.session?.partySize ?? null,
        sectionId: t.sectionId && activeSections.has(t.sectionId) ? t.sectionId : null,
      })),
    sections: floor.sections.filter((x) => x.is_active).map((x) => ({ id: x.id, name: x.name })),
    shift: shiftRes.data ? { id: shiftRes.data.id as string, openedAt: shiftRes.data.opened_at as string } : null,
    requireShift: Boolean(r.require_shift),
    role,
    expenseCategories: (catRes.data ?? []).map((c) => ({ id: c.id, name: c.name })),
  };
  return NextResponse.json({ success: true, snapshot }, { headers: { "cache-control": "no-store" } });
}
