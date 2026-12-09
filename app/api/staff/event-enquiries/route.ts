import { NextResponse } from "next/server";
import { requireCapability, restaurantMismatch } from "@/lib/staff-auth";
import { can } from "@/lib/permissions";
import { enquiryActionSchema } from "@/lib/event-enquiry";
import { changeEnquiry, loadEnquirySummary, loadEnquiries } from "@/lib/event-enquiry-server";

// D4b: the POS side of event enquiries.
//   GET                 the list (every enquiry of this restaurant) + today's date in its time zone
//   GET ?view=summary   only { pending, enabled } for the nav badge (polled by every dashboard page)
//   POST { action: "contacted" | "confirm" | "decline" | "cancel", id, note?, reason? }
// Seeing the list and marking "contacted" is for every role (handle_event_enquiries); confirm, decline and
// cancel need decide_event_enquiries (owner, manager). Both names live in lib/permissions.ts.
// The restaurant ALWAYS comes from the login session; a different restaurant_id in the body is a 403.

const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status });
const noStore = { "cache-control": "no-store" };

export async function GET(request: Request) {
  const auth = await requireCapability(request, "handle_event_enquiries");
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;
  const view = new URL(request.url).searchParams.get("view");
  try {
    if (view === "summary") return NextResponse.json({ success: true, ...(await loadEnquirySummary(rid)) }, { headers: noStore });
    return NextResponse.json({ success: true, ...(await loadEnquiries(rid)) }, { headers: noStore });
  } catch (error) {
    console.error("event-enquiries: load failed", error);
    return fail("could not load event enquiries", 500);
  }
}

export async function POST(request: Request) {
  const auth = await requireCapability(request, "handle_event_enquiries");
  if (!auth.ok) return auth.response;
  const { restaurantId: rid, staffId, role } = auth.staff;

  const parsed = enquiryActionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(`invalid body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, 400);
  }
  const body = parsed.data;
  const mismatch = restaurantMismatch(body.restaurant_id, auth.staff);
  if (mismatch) return mismatch;
  if (body.action !== "contacted" && !can(role, "decide_event_enquiries")) return fail("forbidden", 403);

  const result = await changeEnquiry(rid, staffId, body.id, body.action, body.note, body.reason);
  return NextResponse.json(result.body, { status: result.status, headers: noStore });
}
