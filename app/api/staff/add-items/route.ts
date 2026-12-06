import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaff, restaurantMismatch } from "@/lib/staff-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { billForResponse, itemSchema } from "@/lib/order-pricing";
import { priceAddition } from "@/lib/order-addition";

// Staff action: add more items to the RUNNING bill of a dine-in table (the guests keep
// ordering). Same capability as creating an order (any logged-in staff role).
//
// THE MONEY RULE: staff send only item ids, sizes, options and quantities. Prices come
// from the menu tables through the same priceLines() the order route uses; zod strips any
// "price"/"total" keys. Earlier items keep their saved (snapshot) prices: the new subtotal
// is the sum of the old items' saved line totals plus the new priced lines, and the whole
// bill is worked out again by computeBill (the order's own discount is kept). The cost
// snapshot of the new items is written by the database function (add_items_to_order_tx,
// migration 0028) exactly as create_order_tx does it; cost never appears in a response.
//
// The database function locks the order and refuses a cancelled, merged or completed
// order and an order that already has a payment. If another staff member added items
// between our read and the lock it answers "changed" and we read again.

const bodySchema = z.object({
  // Optional: older dashboard tabs still send it. The restaurant itself comes from the login session.
  restaurant_id: z.guid().optional(),
  order_id: z.guid(),
  items: z.array(itemSchema).min(1).max(30),
});

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });

const RPC_ERRORS: Record<string, [string, number]> = {
  order_not_found: ["order not found", 404],
  not_dine_in: ["items can only be added to a dine-in order on a table", 409],
  order_closed: ["this order is already closed, cancelled or merged, or the table was cleared: start a new order", 409],
  already_paid: ["a payment is already recorded on this order: create a new order", 409],
  bad_bill: ["could not work out the new bill", 500],
};

const MAX_ATTEMPTS = 6;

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

  // An order of another restaurant (or none) is a 404 before anything else is looked at.
  const exists = await supabaseAdmin.from("orders").select("id").eq("id", body.order_id).eq("restaurant_id", rid).maybeSingle();
  if (exists.error) {
    console.error("add-items: order lookup failed", exists.error);
    return fail("database lookup failed", 500);
  }
  if (!exists.data) return fail("order not found", 404);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    // ONE pricing function for this route and the offline sync (lib/order-addition.ts): menu prices
    // from the database, the whole bill again by computeBill, an over-cap discount clamped.
    const addition = await priceAddition(rid, body.order_id, body.items);
    if (!addition.ok) {
      if (addition.kind === "order") return fail("order not found", 404);
      if (addition.kind === "menu") return fail(addition.error, 400);
      if (addition.kind === "discount") return fail(`cannot add items: ${addition.error}`, 409);
      return fail(addition.error === "restaurant not found" ? "restaurant not found" : "database lookup failed", addition.error === "restaurant not found" ? 404 : 500);
    }
    const b = addition.computed;

    const { data, error } = await supabaseAdmin.rpc("add_items_to_order_tx", {
      p_restaurant_id: rid,
      p_staff_id: auth.staff.staffId,
      p_order_id: body.order_id,
      p_items: addition.pItems,
      p_expected_subtotal: addition.expectedSubtotal,
      p_bill: addition.bill,
    });    if (error || !data) {
      console.error("add-items: add_items_to_order_tx failed", error);
      return fail("could not add the items", 500);
    }
    const result = data as {
      ok: boolean;
      error?: string;
      order_id?: string;
      event_id?: string;
      order_number?: string;
      item_ids?: string[];
      added_subtotal?: number;
      status?: string;
      status_before?: string;
    };
    if (result.ok) {
      return NextResponse.json(
        {
          success: true,
          order_id: result.order_id,
          order_number: result.order_number,
          item_ids: result.item_ids ?? [],
          event_id: result.event_id ?? null,
          added_subtotal: Number(result.added_subtotal),
          status: result.status,
          back_to_kitchen: result.status_before !== result.status,
          ...billForResponse(b),
        },
        { status: 201 },
      );
    }
    if (result.error === "changed") {
      // Someone else added items at the same moment: wait a moment, read the order again.
      await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 80)));
      continue;
    }
    const [message, status] = RPC_ERRORS[result.error ?? ""] ?? ["could not add the items", 500];
    return fail(message, status);
  }
  return fail("the order kept changing; try again", 409);
}
