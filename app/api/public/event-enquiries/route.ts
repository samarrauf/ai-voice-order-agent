import { NextResponse } from "next/server";
import { MAX_BODY_BYTES, checkOrigin, clientIp, hashIp, slugForRequest } from "@/lib/online-order";
import { eventEnquirySchema, publicEventMessage } from "@/lib/event-enquiry";
import { createEventEnquiry, loadSiteRestaurant } from "@/lib/event-enquiry-server";

// PUBLIC: an event enquiry from the website's Events page (D4b). No login, so everything is checked here:
//   - the restaurant comes from the HOST (olive-n-spice.vercel.app) or a slug, never from a restaurant_id in the body;
//   - the feature is OFF per restaurant by default (online_event_enquiries_enabled);
//   - name (2+ letters), Pakistani mobile number, event type from the list, date today..+1 year in the
//     restaurant's time zone, guests 1..500, message up to 1000 characters;
//   - limits: 3 per phone per 24 hours, 5 per IP per 10 minutes (both inside create_event_enquiry_tx), a hidden
//     "website" field that only bots fill, one enquiry per idempotency_key (a double tap returns the same
//     reference), a 16 KB body cap.
// The response holds only the reference and a message: no staff detail, no other enquiry.

const production = process.env.NODE_ENV === "production";

function respond(body: unknown, status: number, allowOrigin: string | null) {
  const res = NextResponse.json(body, { status });
  if (allowOrigin) {
    res.headers.set("Access-Control-Allow-Origin", allowOrigin);
    res.headers.set("Vary", "Origin");
  }
  res.headers.set("Cache-Control", "no-store");
  return res;
}

export async function OPTIONS(request: Request) {
  const origin = checkOrigin(request.headers.get("origin"), request.headers.get("host"), production);
  if (!origin.ok) return new NextResponse(null, { status: 403 });
  const res = new NextResponse(null, { status: 204 });
  if (origin.allowOrigin) {
    res.headers.set("Access-Control-Allow-Origin", origin.allowOrigin);
    res.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.headers.set("Access-Control-Allow-Headers", "Content-Type");
    res.headers.set("Access-Control-Max-Age", "600");
    res.headers.set("Vary", "Origin");
  }
  return res;
}

export async function POST(request: Request) {
  const origin = checkOrigin(request.headers.get("origin"), request.headers.get("host"), production);
  if (!origin.ok) return respond({ success: false, error: "origin not allowed" }, 403, null);
  const allow = origin.allowOrigin;
  const fail = (error: string, status: number) => respond({ success: false, error }, status, allow);

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return fail("request too large", 413);
  const raw = await request.text().catch(() => "");
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return fail("request too large", 413);
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail("invalid body", 400);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return fail("invalid body", 400);

  // Honeypot: a real visitor never sees this field. A bot that fills it gets a normal-looking answer and nothing is saved.
  const trap = (json as Record<string, unknown>).website;
  if (typeof trap === "string" ? trap.trim() !== "" : trap !== undefined && trap !== null && trap !== false) {
    return respond({ success: true, message: publicEventMessage("E-0000") }, 200, allow);
  }

  const parsed = eventEnquirySchema.safeParse(json);
  if (!parsed.success) {
    return fail(`invalid enquiry: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, 400);
  }
  const body = parsed.data;

  const slug = slugForRequest(request.headers.get("host"), body.slug);
  if (!slug) return fail("restaurant not found", 404);
  const loaded = await loadSiteRestaurant(slug);
  if (!loaded.ok) return fail(loaded.error, loaded.status);
  const restaurant = loaded.restaurant;
  if (!restaurant.enabled) return fail("event enquiries are not available online", 403);

  const ipHash = hashIp(clientIp(request.headers), process.env.SESSION_SECRET ?? "");
  const saved = await createEventEnquiry(restaurant, body, { ipHash, source: "website" });
  if (!saved.ok) return fail(saved.error, saved.status);

  const reference = saved.reference;
  return respond(
    { success: true, reference, duplicate: saved.duplicate, message: publicEventMessage(reference) },
    saved.duplicate ? 200 : 201,
    allow,
  );
}
