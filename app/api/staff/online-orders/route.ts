import { NextResponse } from "next/server";
import { requireCapability, restaurantMismatch } from "@/lib/staff-auth";
import { inboxActionSchema } from "@/lib/online-inbox";
import { acceptOnlineOrder, loadInbox, loadInboxSummary, rejectOnlineOrder } from "@/lib/online-inbox-server";

// D2: the POS inbox for website orders (capability handle_online_orders: owner, manager, staff).
//   GET                 the inbox: pending, today's accepted, today's rejected/expired, tables
//   GET ?view=summary   only { pending, enabled } for the nav badge (polled by every dashboard page)
//   POST { action: "accept", id, table_id?, add_to_order_id?, acknowledge_unavailable? }
//   POST { action: "reject", id, reason, note? }  ('other' needs a note)
// The restaurant ALWAYS comes from the login session; a different restaurant_id in the body is a 403.
// Accept/Reject are single database functions (migration 0040), so two staff pressing Accept together
// make ONE order: the second gets 409 "already handled". Never cached (live data).

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });
const noStore = { "cache-control": "no-store" };

export async function GET(request: Request) {
  const auth = await requireCapability(request, "handle_online_orders");
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;
  const view = new URL(request.url).searchParams.get("view");
  try {
    if (view === "summary") {
      return NextResponse.json({ success: true, ...(await loadInboxSummary(rid)) }, { headers: noStore });
    }
    return NextResponse.json({ success: true, ...(await loadInbox(rid)) }, { headers: noStore });
  } catch (error) {
    console.error("online-orders: load failed", error);
    return fail("could not load online orders", 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireCapability(request, "handle_online_orders");
  if (!auth.ok) return auth.response;
  const { restaurantId: rid, staffId } = auth.staff;

  const parsed = inboxActionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(`invalid body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, 400);
  }
  const body = parsed.data;
  const mismatch = restaurantMismatch(body.restaurant_id, auth.staff);
  if (mismatch) return mismatch;

  const result = body.action === "accept" ? await acceptOnlineOrder(rid, staffId, body) : await rejectOnlineOrder(rid, staffId, body);
  return NextResponse.json(result.body, { status: result.status, headers: noStore });
}
