import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/server";
import { formatMoney } from "@/lib/money";
import {
  MAX_BODY_BYTES,
  PUBLIC_ORDER_MESSAGE,
  checkOrigin,
  clientIp,
  hashIp,
  normalizeOnlinePhone,
  onlineOrderSchema,
  slugForRequest,
} from "@/lib/online-order";
import { buildOnlineOrder, checkOrderable, loadRestaurantBySlug } from "@/lib/online-order-server";

// PUBLIC: a customer's order from the restaurant website (D1). No login, so everything is checked here:
//   - the restaurant comes from the HOST (olive-n-spice.vercel.app) or a slug, never from a restaurant_id in the body;
//   - the feature is OFF per restaurant by default (online_ordering_enabled + one switch per order type);
//   - prices, fees and totals are always worked out on the server (computeBill); the body only names items;
//   - the order is saved as 'pending_approval' in online_orders. It is NOT a POS order until staff accept it (D2),
//     so the kitchen, shift totals, reports and tables never see it;
//   - limits: 15 orders per IP in 10 minutes (0042; one restaurant wifi carries many real customers), 3 pending per phone, a hidden "website" field that only bots fill,
//     one order per idempotency_key (a double tap returns the same order), a 16 KB body cap.
// The response holds the order number, an id, the total and a message: no cost, profit or staff detail.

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

  // Body size: the header first (cheap), then the real text.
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
    return respond({ success: true, message: PUBLIC_ORDER_MESSAGE }, 200, allow);
  }

  const parsed = onlineOrderSchema.safeParse(json);
  if (!parsed.success) {
    return fail(`invalid order: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, 400);
  }
  const body = parsed.data;

  const slug = slugForRequest(request.headers.get("host"), body.slug);
  if (!slug) return fail("restaurant not found", 404);
  const loaded = await loadRestaurantBySlug(slug);
  if (!loaded.ok) return fail(loaded.error, loaded.status);
  const restaurant = loaded.restaurant;

  const blocked = checkOrderable(restaurant, body.order_type);
  if (blocked) return fail(blocked.error, blocked.status);

  const phone = normalizeOnlinePhone(body.customer_phone);
  if (!phone) return fail("invalid order: customer_phone must be a Pakistani mobile number (03xx... or +92...)", 400);

  const ipHash = hashIp(clientIp(request.headers), process.env.SESSION_SECRET ?? "");
  const built = await buildOnlineOrder(restaurant, body, phone, ipHash);
  if (!built.ok) return fail(built.error, built.status);

  const { data, error } = await supabaseAdmin.rpc("create_online_order_tx", { p_order: built.pOrder });
  if (error || !data) {
    console.error("online-order: create_online_order_tx failed", error);
    return fail("something went wrong, please try again", 500);
  }
  const result = data as { ok: boolean; error?: string; duplicate?: boolean; order?: { id: string; order_number: string; total: number | string; order_type: string } };
  if (!result.ok || !result.order) {
    if (result.error === "rate_limited") return fail("too many orders, please wait a few minutes", 429);
    if (result.error === "too_many_pending") return fail("you already have orders waiting for the restaurant", 429);
    return fail("something went wrong, please try again", 500);
  }

  const order = result.order;
  return respond(
    {
      success: true,
      order_number: order.order_number,
      order_id: order.id,
      order_type: order.order_type,
      total: Number(order.total),
      total_text: formatMoney(Number(order.total), (restaurant.currency as string | null) ?? undefined),
      duplicate: result.duplicate === true,
      message: PUBLIC_ORDER_MESSAGE,
    },
    result.duplicate ? 200 : 201,
    allow,
  );
}
