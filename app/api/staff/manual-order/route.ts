import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaff, restaurantMismatch } from "@/lib/staff-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { billForResponse } from "@/lib/order-pricing";
import { buildStaffOrder, staffOrderFields, withStaffOrderRules } from "@/lib/staff-order";

// Staff action: an order typed in by staff (the POS screen). Three kinds:
//   - dine_in (the default): added to a seated table. table_session_id is
//     required and the session must still be open.
//   - takeaway: a walk-in customer taking food away. No table needed.
//   - delivery: needs the customer name, phone and address. Stored as a
//     delivery order; the delivery fee comes from the restaurant settings.
//
// THE MONEY RULE still applies: staff send only item ids, sizes, options and
// quantities. Every price is calculated by the same shared pricing code the
// phone-order tool uses (lib/order-pricing.ts), from the menu tables. zod strips
// any "price"/"total" keys. The discount, delivery fee, service charge, tax and
// total are all worked out by computeBill (lib/staff-order.ts -> lib/order-pricing.ts); a discount
// is only a type + value + reason, and is rejected if it breaks the restaurant's
// limits. A dine-in order's source is copied from the table session.
// Offline orders sent later (/api/staff/offline-sync) use the very same buildStaffOrder.

const bodySchema = withStaffOrderRules(
  z.object({
    ...staffOrderFields,
    // Dine-in on a table that already has a running bill: staff chose a SEPARATE bill. Only used to write
    // the order_events row; it never blocks the order (QR table ordering will put several orders on a table).
    separate_from_order_id: z.guid().nullish(),
  }),
);

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

export async function POST(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(`invalid body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, 400);
  }
  const body = parsed.data;
  const mismatch = restaurantMismatch(body.restaurant_id, auth.staff);
  if (mismatch) return mismatch;

  const built = await buildStaffOrder(rid, body);
  if (!built.ok) return fail(built.error, built.status);
  const { bill, sessionId } = built;

  const { data: order, error: rpcError } = await supabaseAdmin.rpc("create_order_tx", { p_order: built.pOrder, p_items: built.pItems });
  if (rpcError || !order) {
    console.error("manual-order: create_order_tx failed", rpcError);
    return fail("order insert failed", 500);
  }
  const saved = order as { id: string; order_number: string; source: string };

  // "Separate bill" on a busy table: record who chose it and which running bill it stays apart from.
  // The existing order must be of this restaurant and on the same table session. A failed log never fails the order.
  if (sessionId && body.separate_from_order_id) {
    const { data: existing } = await supabaseAdmin
      .from("orders")
      .select("id, order_number")
      .eq("id", body.separate_from_order_id)
      .eq("restaurant_id", rid)
      .eq("table_session_id", sessionId)
      .maybeSingle();
    if (existing) {
      const { error: eventError } = await supabaseAdmin.from("order_events").insert({
        restaurant_id: rid,
        order_id: saved.id,
        staff_id: auth.staff.staffId,
        event: "separate_bill",
        detail: { table_session_id: sessionId, existing_order_id: existing.id, existing_order_number: existing.order_number },
      });
      if (eventError) console.error("manual-order: could not write separate_bill event", eventError);
    }
  }

  return NextResponse.json(
    {
      success: true,
      order_id: saved.id,
      order_number: saved.order_number,
      order_type: body.order_type,
      source: saved.source,
      table_session_id: sessionId,
      delivery_area: built.areaLabel,
      ...billForResponse(bill),
    },
    { status: 201 },
  );
}
