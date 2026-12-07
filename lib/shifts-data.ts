import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { parseShiftTotals, type ShiftTotals } from "@/lib/shifts";

// B6: server-side reads for shifts. The restaurant id always comes from the
// caller's login session; every query is filtered by it.

export const SHIFT_COLUMNS =
  "id, restaurant_id, opened_by, opened_at, opening_float, closed_by, closed_at, counted_cash, expected_cash, difference, notes, status, totals";

export type ShiftRow = {
  id: string;
  restaurant_id: string;
  opened_by: string | null;
  opened_at: string;
  opening_float: number;
  closed_by: string | null;
  closed_at: string | null;
  counted_cash: number | null;
  expected_cash: number | null;
  difference: number | null;
  notes: string | null;
  status: "open" | "closed";
  totals: unknown;
};

const toNum = (v: unknown) => (v === null || v === undefined ? null : Number(v));

function normalize(row: Record<string, unknown>): ShiftRow {
  return {
    ...(row as unknown as ShiftRow),
    opening_float: Number(row.opening_float),
    counted_cash: toNum(row.counted_cash),
    expected_cash: toNum(row.expected_cash),
    difference: toNum(row.difference),
  };
}

/** The restaurant's open shift, or null. Throws when the database cannot be read. */
export async function loadOpenShift(restaurantId: string): Promise<ShiftRow | null> {
  const { data, error } = await supabaseAdmin
    .from("shifts")
    .select(SHIFT_COLUMNS)
    .eq("restaurant_id", restaurantId)
    .eq("status", "open")
    .maybeSingle();
  if (error) throw new Error(`shifts: could not load the open shift: ${error.message}`);
  return data ? normalize(data) : null;
}

/** One shift of THIS restaurant, or null (another restaurant's shift is null too). */
export async function loadShift(restaurantId: string, shiftId: string): Promise<ShiftRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(shiftId)) return null;
  const { data, error } = await supabaseAdmin
    .from("shifts")
    .select(SHIFT_COLUMNS)
    .eq("restaurant_id", restaurantId)
    .eq("id", shiftId)
    .maybeSingle();
  if (error) throw new Error(`shifts: could not load the shift: ${error.message}`);
  return data ? normalize(data) : null;
}

/** Live totals from the database (shift_totals, migration 0034). A closed shift uses its saved snapshot. */
export async function loadShiftTotals(restaurantId: string, shift: ShiftRow): Promise<ShiftTotals | null> {
  if (shift.status === "closed" && shift.totals) return parseShiftTotals(shift.totals);
  const { data, error } = await supabaseAdmin.rpc("shift_totals", { p_restaurant_id: restaurantId, p_shift_id: shift.id });
  if (error) throw new Error(`shifts: could not work out the totals: ${error.message}`);
  return parseShiftTotals(data);
}

/** B9b: one drawer expense of a shift, for owner/manager only (staff never get these). */
export type DrawerExpenseLine = { id: string; at: string; category: string; note: string; amount: number };

/**
 * B9b: the drawer expenses counted in a shift's expected cash, one by one. The SAME rule as
 * shift_totals (migration 0034): paid_from drawer_cash, not voided, created between opened_at
 * and closed_at (now while open). Callers must check close_shift first.
 */
export async function loadDrawerExpenseLines(restaurantId: string, shift: ShiftRow): Promise<DrawerExpenseLine[]> {
  let q = supabaseAdmin
    .from("expenses")
    .select("id, amount, description, created_at, expense_categories ( name )")
    .eq("restaurant_id", restaurantId)
    .eq("paid_from", "drawer_cash")
    .is("voided_at", null)
    .gte("created_at", shift.opened_at)
    .order("created_at", { ascending: true })
    .limit(500);
  if (shift.closed_at) q = q.lte("created_at", shift.closed_at);
  const { data, error } = await q;
  if (error) throw new Error(`shifts: could not load the drawer expenses: ${error.message}`);
  return (data ?? []).map((e) => {
    const cat = e.expense_categories as { name: string } | { name: string }[] | null;
    const name = Array.isArray(cat) ? cat[0]?.name : cat?.name;
    return { id: e.id as string, at: e.created_at as string, category: name ?? "-", note: (e.description as string) ?? "", amount: Number(e.amount) };
  });
}

/** B9b: what a role without close_shift may see of the open shift (no expected cash, count or totals: blind count). */
export function shiftForStaff(s: ShiftRow) {
  return { id: s.id, restaurant_id: s.restaurant_id, opened_by: s.opened_by, opened_at: s.opened_at, opening_float: s.opening_float, notes: s.notes, status: s.status };
}

/** Latest shifts (newest first) for the owner/manager list. */
export async function listShifts(restaurantId: string, limit = 50): Promise<ShiftRow[]> {
  const { data, error } = await supabaseAdmin
    .from("shifts")
    .select(SHIFT_COLUMNS)
    .eq("restaurant_id", restaurantId)
    .order("opened_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`shifts: could not list shifts: ${error.message}`);
  return (data ?? []).map(normalize);
}

/** Usernames for opened_by / closed_by (one query). */
export async function staffNames(restaurantId: string, ids: (string | null)[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (unique.length === 0) return {};
  const { data, error } = await supabaseAdmin
    .from("staff_accounts")
    .select("id, username")
    .eq("restaurant_id", restaurantId)
    .in("id", unique);
  if (error) return {};
  return Object.fromEntries((data ?? []).map((s) => [s.id as string, s.username as string]));
}

/** Does this restaurant require an open shift before a payment? Fails closed (true) only on a real read error. */
export async function shiftRequirement(restaurantId: string): Promise<{ required: boolean; open: boolean }> {
  const [r, s] = await Promise.all([
    supabaseAdmin.from("restaurants").select("require_shift").eq("id", restaurantId).maybeSingle(),
    supabaseAdmin.from("shifts").select("id").eq("restaurant_id", restaurantId).eq("status", "open").maybeSingle(),
  ]);
  if (r.error || s.error) throw new Error(`shifts: could not check the shift rule: ${(r.error ?? s.error)?.message}`);
  return { required: Boolean(r.data?.require_shift), open: Boolean(s.data) };
}
