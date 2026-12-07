import { RUN_MARKER, db } from "./helpers";

// B9b (test isolation): a throwaway "vitest-run-" restaurant with the SAME booking layout the old
// tests were written for (Napoli's seed: Europe/London, 16:00 opening hours, tables T1-T12 with
// one eight-seater). The values are FIXED here, never read from Napoli, so Napoli's live tables,
// sessions and settings can never change these tests, and these tests never touch Napoli.

export const NAPOLI_LIKE_HOURS = {
  mon: [{ open: "16:00", close: "23:00" }],
  tue: [{ open: "16:00", close: "23:00" }],
  wed: [{ open: "16:00", close: "23:00" }],
  thu: [{ open: "16:00", close: "23:00" }],
  fri: [{ open: "16:00", close: "00:00" }],
  sat: [{ open: "16:00", close: "00:00" }],
  sun: [{ open: "16:00", close: "22:30" }],
};

/** T1-T4 two-seaters, T5-T9 four-seaters, T10-T11 six-seaters, T12 the only eight-seater (seed_tables.sql). */
export const NAPOLI_LIKE_TABLES: [string, number][] = [
  ["T1", 2], ["T2", 2], ["T3", 2], ["T4", 2],
  ["T5", 4], ["T6", 4], ["T7", 4], ["T8", 4], ["T9", 4],
  ["T10", 6], ["T11", 6],
  ["T12", 8],
];

/** Creates the restaurant and its tables; returns its id and table ids by number. */
export async function createBookingRestaurant(label: string, extra: Record<string, unknown> = {}): Promise<{ id: string; tables: Record<string, string> }> {
  const r = await db
    .from("restaurants")
    .insert({
      name: `${RUN_MARKER}-${label}`,
      timezone: "Europe/London",
      currency: "GBP",
      is_accepting_orders: true,
      opening_hours: NAPOLI_LIKE_HOURS,
      ...extra,
    })
    .select("id")
    .single();
  if (r.error) throw r.error;
  const id = r.data.id as string;
  const t = await db
    .from("restaurant_tables")
    .insert(NAPOLI_LIKE_TABLES.map(([table_number, seats]) => ({ restaurant_id: id, table_number, seats })))
    .select("id, table_number");
  if (t.error) throw t.error;
  return { id, tables: Object.fromEntries((t.data ?? []).map((x) => [x.table_number as string, x.id as string])) };
}

/** Removes everything the throwaway restaurant holds (bookings do not cascade), then the restaurant. */
export async function deleteBookingRestaurant(id: string | undefined): Promise<void> {
  if (!id) return;
  await db.from("table_sessions").delete().eq("restaurant_id", id);
  await db.from("orders").delete().eq("restaurant_id", id);
  await db.from("bookings").delete().eq("restaurant_id", id);
  await db.from("restaurant_tables").delete().eq("restaurant_id", id);
  const { error } = await db.from("restaurants").delete().eq("id", id);
  if (error) throw error;
}
