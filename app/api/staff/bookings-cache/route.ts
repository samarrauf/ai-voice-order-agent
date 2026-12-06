import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/staff-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import type { CachedBooking } from "@/lib/offline-read-cache";

// GET /api/staff/bookings-cache (P10c): today's and the coming bookings, for the offline copy of the
// Bookings page (read only). Same fields the Bookings page shows to every staff login.
// The restaurant comes from the login session ONLY: a restaurant_id in the query is refused (403).

const DAYS_AHEAD = 60;

const londonToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  if (new URL(request.url).searchParams.has("restaurant_id")) {
    return NextResponse.json({ success: false, error: "forbidden" }, { status: 403 });
  }
  const today = londonToday();
  const { data, error } = await supabaseAdmin
    .from("bookings")
    .select("id, booking_reference, booking_date, booking_time, customer_name, customer_phone, party_size, menu_preferences, status, restaurant_tables ( table_number )")
    .eq("restaurant_id", auth.staff.restaurantId)
    .gte("booking_date", today)
    .lte("booking_date", addDays(today, DAYS_AHEAD))
    .order("booking_date", { ascending: true })
    .order("booking_time", { ascending: true })
    .limit(300);
  if (error) {
    console.error("bookings-cache: failed to load", error);
    return NextResponse.json({ success: false, error: "could not load bookings" }, { status: 500 });
  }
  const bookings: CachedBooking[] = (data ?? []).map((b) => {
    const table = Array.isArray(b.restaurant_tables) ? b.restaurant_tables[0] : b.restaurant_tables;
    return {
      id: b.id,
      reference: b.booking_reference,
      date: b.booking_date,
      time: String(b.booking_time).slice(0, 5),
      name: b.customer_name,
      phone: b.customer_phone,
      party_size: b.party_size,
      table_number: table?.table_number ?? null,
      menu_preferences: b.menu_preferences,
      status: b.status,
    };
  });
  return NextResponse.json({ success: true, today, bookings });
}
