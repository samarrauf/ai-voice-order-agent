import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizePkPhone } from "@/lib/whatsapp-link";
import { SITE_HOST, SITE_SLUG, normalizeHost } from "@/lib/hosts";

// D1: the pure rules of a website order (no network, no database). The server half is
// lib/online-order-server.ts. The browser sends only ids, sizes, extras and quantities: every price
// is worked out on the server (priceLines + computeBill).

/** A website order is a few hundred bytes of JSON; anything bigger is junk. */
export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_ITEMS = 40;
export const MAX_QTY = 20;
export const MAX_NOTE = 300;
export const MAX_ITEM_NOTE = 200;
/** A pending order that nobody answered for this long becomes 'expired'. */
export const PENDING_MINUTES = 60;

export const ORDER_TYPES = ["dine_in", "pickup", "delivery"] as const;
export type OnlineOrderType = (typeof ORDER_TYPES)[number];

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const onlineItemSchema = z.object({
  menu_item_id: z.guid(),
  size_name: z.string().trim().max(50).nullish(),
  quantity: z.number().int().min(1).max(MAX_QTY),
  options: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  notes: z.string().trim().max(MAX_ITEM_NOTE).nullish(),
});

/** At least 2 letters (any alphabet) in the name. */
export const hasTwoLetters = (name: string) => (name.match(/\p{L}/gu)?.length ?? 0) >= 2;

export const onlineOrderSchema = z
  .object({
    // The restaurant is found from the host (or this slug on other hosts), never from an id.
    slug: z.string().trim().max(60).nullish(),
    items: z.array(onlineItemSchema).min(1).max(MAX_ITEMS),
    order_type: z.enum(ORDER_TYPES),
    // A table's number as shown by /api/public/order-options ("5", "T5") or its id.
    table: text(40),
    customer_name: z.string().trim().min(2).max(80).refine(hasTwoLetters, "must have at least 2 letters"),
    customer_phone: z.string().trim().min(5).max(30),
    delivery_address: text(200),
    delivery_area: text(80),
    delivery_postcode: text(12),
    notes: text(MAX_NOTE),
    idempotency_key: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{8,80}$/, "must be 8-80 letters, digits, - or _"),
  })
  .refine((b) => b.order_type !== "dine_in" || !!b.table, { path: ["table"], message: "is required for a dine-in order" })
  .refine((b) => b.order_type !== "delivery" || !!b.delivery_address, {
    path: ["delivery_address"],
    message: "is required for a delivery order",
  });

export type OnlineOrderBody = z.infer<typeof onlineOrderSchema>;

/** "0300 1234567" / "+92 300 1234567" -> "+923001234567"; anything else is null. */
export const normalizeOnlinePhone = (raw: string): string | null => normalizePkPhone(raw);

/** The visitor's IP as the platform reports it (first entry of x-forwarded-for), or null. */
export function clientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || headers.get("x-real-ip")?.trim() || "";
  return ip && ip.length <= 64 ? ip : null;
}

/** The IP is stored only as a salted hash (the salt is the server secret), never as text. */
export function hashIp(ip: string | null, salt: string): string | null {
  if (!ip) return null;
  return createHash("sha256").update(`${salt}|${ip}`, "utf8").digest("hex").slice(0, 32);
}

/** Which restaurant slug a request means: SITE_HOST is always Olive; any other host may name a slug. */
export function slugForRequest(host: string | null | undefined, slugInput: string | null | undefined): string | null {
  if (normalizeHost(host) === SITE_HOST) return SITE_SLUG;
  const s = (slugInput ?? "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{1,59}$/.test(s) ? s : null;
}

export type OriginDecision = { ok: true; allowOrigin: string | null } | { ok: false };

/**
 * CORS: the website's own host, and the same origin as the API (preview, old domain, localhost).
 * No Origin header (a server or curl call) is let through: the limits and checks protect that path.
 */
export function checkOrigin(origin: string | null, host: string | null, production: boolean): OriginDecision {
  if (!origin) return { ok: true, allowOrigin: null };
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return { ok: false };
  }
  const originHost = normalizeHost(parsed.host);
  if (originHost === SITE_HOST && parsed.protocol === "https:") return { ok: true, allowOrigin: origin };
  if (originHost && originHost === normalizeHost(host)) return { ok: true, allowOrigin: origin };
  if (!production && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) return { ok: true, allowOrigin: origin };
  return { ok: false };
}

/** What the customer is told. No cost, profit or staff detail ever goes in. */
export const PUBLIC_ORDER_MESSAGE = "Thank you! Your order has been sent to the restaurant. They will confirm it shortly. Payment is made at the restaurant, or in cash on delivery.";
