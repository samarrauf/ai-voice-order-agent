import { NextResponse } from "next/server";
import { can } from "@/lib/permissions";
import { maxAmountFor } from "@/lib/money";
import { pounds, pence } from "@/lib/order-pricing";
import { requireCapability, restaurantMismatch } from "@/lib/staff-auth";
import { SHIFT_ERRORS, shiftActionSchema } from "@/lib/shifts";
import { loadDrawerExpenseLines, loadOpenShift, loadShiftTotals, shiftForStaff } from "@/lib/shifts-data";
import { supabaseAdmin } from "@/lib/supabase/server";

// B6: shifts and cash drawer.
//
// GET  -> { shift: open shift or null, totals: live totals (close_shift roles only),
//          drawer_expense_lines: each drawer expense of the shift (close_shift roles only, B9b) }
// POST { action: "open", opening_float, notes? }              capability take_payment (every role)
// POST { action: "close", shift_id, counted_cash, notes? }    capability close_shift (owner/manager)
//
// The restaurant always comes from the login session. Opening and closing are done by
// the database functions open_shift_tx / close_shift_tx (migration 0034): one open shift
// per restaurant (unique index, so two people opening at once cannot both win) and the
// expected cash / difference are worked out there from the saved payments, never from
// the request. A closed shift can never change again.

const fail = (error: string, status: number, code?: string) =>
  NextResponse.json({ success: false, error, ...(code ? { code } : {}) }, { status });

const RPC_ERRORS: Record<string, [string, number]> = {
  already_open: [SHIFT_ERRORS.already_open, 409],
  already_closed: [SHIFT_ERRORS.already_closed, 409],
  shift_not_found: [SHIFT_ERRORS.shift_not_found, 404],
  not_allowed: [SHIFT_ERRORS.not_allowed, 403],
  bad_float: ["opening float must be 0 or more", 400],
  bad_counted: ["counted cash must be 0 or more", 400],
};

export async function GET(request: Request) {
  const auth = await requireCapability(request, "take_payment");
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;
  try {
    const shift = await loadOpenShift(rid);
    // Expected cash is for the people who count the drawer (owner/manager), not for everyone.
    if (!shift || !can(auth.staff.role, "close_shift")) {
      // B9b: staff get the shift itself only: no expected cash, no expense lines, no category or note.
      return NextResponse.json({ success: true, shift: shift ? shiftForStaff(shift) : null, totals: null });
    }
    const [totals, lines] = await Promise.all([loadShiftTotals(rid, shift), loadDrawerExpenseLines(rid, shift)]);
    return NextResponse.json({ success: true, shift, totals, drawer_expense_lines: lines });
  } catch (e) {
    console.error("shifts GET:", e);
    return fail("could not load the shift", 500);
  }
}

export async function POST(request: Request) {
  const parsed = shiftActionSchema.safeParse(await request.json().catch(() => null));
  // Check the login before saying anything about the body.
  const capability = parsed.success && parsed.data.action === "close" ? "close_shift" : "take_payment";
  const auth = await requireCapability(request, capability);
  if (!auth.ok) return auth.response;
  const { restaurantId: rid, staffId } = auth.staff;

  if (!parsed.success) {
    return fail(`invalid body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, 400);
  }
  const body = parsed.data;
  const mismatch = restaurantMismatch(body.restaurant_id, auth.staff);
  if (mismatch) return mismatch;

  const cur = await supabaseAdmin.from("restaurants").select("currency").eq("id", rid).maybeSingle();
  if (cur.error || !cur.data) {
    console.error("shifts: could not read the restaurant currency", cur.error);
    return fail("could not save the shift", 500);
  }
  const amount = body.action === "open" ? body.opening_float : body.counted_cash;
  if (amount > maxAmountFor(cur.data.currency)) return fail("amount is more than the limit for this currency", 400);

  const { data, error } =
    body.action === "open"
      ? await supabaseAdmin.rpc("open_shift_tx", {
          p_restaurant_id: rid,
          p_staff_id: staffId,
          p_opening_float: pounds(pence(amount)),
          p_notes: body.notes,
        })
      : await supabaseAdmin.rpc("close_shift_tx", {
          p_restaurant_id: rid,
          p_staff_id: staffId,
          p_shift_id: body.shift_id,
          p_counted_cash: pounds(pence(amount)),
          p_notes: body.notes,
        });
  if (error || !data) {
    console.error(`shifts: ${body.action} failed`, error);
    return fail("could not save the shift", 500);
  }
  const result = data as { ok: boolean; error?: string; shift_id?: string; expected_cash?: number; counted_cash?: number; difference?: number };
  if (!result.ok) {
    const [message, status] = RPC_ERRORS[result.error ?? ""] ?? ["could not save the shift", 500];
    return fail(message, status, result.error);
  }

  if (body.action === "open") {
    return NextResponse.json({ success: true, shift_id: result.shift_id }, { status: 201 });
  }
  return NextResponse.json({
    success: true,
    shift_id: result.shift_id,
    expected_cash: Number(result.expected_cash),
    counted_cash: Number(result.counted_cash),
    difference: Number(result.difference),
  });
}
