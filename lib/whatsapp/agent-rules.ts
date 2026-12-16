import { createHash } from "node:crypto";
import { z } from "zod";
import { EVENT_TYPES, MAX_GUESTS } from "@/lib/event-enquiry";
import { formatMoney } from "@/lib/money";
import type { OpeningHours } from "@/lib/opening-hours";
import { normalizePkPhone } from "@/lib/whatsapp-link";

// W2: the pure rules of the WhatsApp agent's tools (no database, no network). The tools themselves are in
// agent-tools.ts; the list Leo sees is in tool-schema.ts. Nothing here ever comes from the model except the
// arguments below: the restaurant and the customer's phone come from the webhook (see ToolContext).

// ---------- limits (one place, quoted in docs/WHATSAPP-AGENT.md) ----------
/** Per menu item, all its lines together. */
export const MAX_QTY_PER_ITEM = 20;
/** All items of one order request together. */
export const MAX_TOTAL_ITEMS = 40;
/** Largest order total, in pence/paisa (50,000.00: Rs 50,000 on PKR). Above this a person must take the order. */
export const MAX_ORDER_TOTAL_PENCE = 5_000_000;
/** Order requests one phone may send to one restaurant per hour. */
export const ORDER_REQUESTS_PER_HOUR = 10;
/** Tool calls one phone may make per minute (any tool). */
export const TOOL_CALLS_PER_MINUTE = 30;
/** An event enquiry for this many guests or more also asks for a person (handoff). */
export const EVENT_HANDOFF_GUESTS = 15;
/** get_menu returns at most this many items in one answer (keeps Leo's context small). */
export const MENU_ITEM_LIMIT = 15;

// ---------- the tools' arguments (zod). Unknown keys (phone, restaurant_id, price, total...) are dropped. ----------
const optText = (max: number) => z.string().trim().max(max).nullish();

export const orderLineSchema = z.object({
  menu_item_id: z.guid().describe("id of the item exactly as get_menu returned it"),
  size_name: optText(50).describe("size name from get_menu, when the item has sizes"),
  quantity: z.number().int().min(1).max(MAX_QTY_PER_ITEM),
  options: z.array(z.string().trim().min(1).max(60)).max(20).default([]).describe("extras/choices by name, from get_menu"),
  notes: optText(200).describe("short note for this item"),
});

export const noArgsSchema = z.object({});

export const getMenuSchema = z.object({
  query: optText(80).describe("part of an item name, e.g. 'chicken tikka'"),
  category: optText(60).describe("category name, e.g. 'Pizza'"),
});

export const createOrderSchema = z.object({
  items: z.array(orderLineSchema).min(1).max(MAX_TOTAL_ITEMS),
  order_type: z.enum(["pickup", "delivery"]),
  delivery_address: optText(200).describe("full address; required for delivery"),
  delivery_area: optText(80).describe("area/locality name for delivery"),
  delivery_postcode: optText(12),
  customer_name: optText(80).describe("customer's name; if missing the WhatsApp profile name is used"),
  notes: optText(300).describe("note for the whole order"),
});

export const eventEnquirySchema = z.object({
  name: optText(80).describe("customer's name; if missing the WhatsApp profile name is used"),
  event_type: z.enum(EVENT_TYPES),
  event_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "must look like 2026-12-31"),
  event_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must look like 19:30").nullish(),
  guests: z.number().int().min(1).max(MAX_GUESTS),
  message: optText(1000),
});

export const orderStatusSchema = z.object({
  order_number: z.string().trim().regex(/^W-\d{3,8}$/i, "must look like W-0042").nullish().describe("leave out to see the latest orders"),
});

export const handoffSchema = z.object({
  reason: z.string().trim().min(3).max(200).describe("why a person is needed, in a few words"),
});

export type CreateOrderArgs = z.infer<typeof createOrderSchema>;
export type EventEnquiryArgs = z.infer<typeof eventEnquirySchema>;

// ---------- context and result ----------
/** Everything the tools trust. Built by the webhook from the number mapping and the sender; never from a tool argument. */
export type ToolContext = {
  restaurantId: string;
  /** The sender's WhatsApp number as Meta gives it (digits, e.g. 923001234567). */
  customerPhone: string;
  /** The inbound message this call answers: one message makes at most one order request / enquiry. */
  waMessageId: string | null;
  /** The sender's WhatsApp profile name, used when the customer has not told Leo a name. */
  customerName?: string | null;
};

export type ToolResult = {
  ok: boolean;
  /** Short machine word ("ok", "closed", "bad_args"...). */
  code: string;
  /** Roman Urdu sentence Leo can pass on to the customer. */
  message: string;
  data?: unknown;
  /** True when a person has been asked to take over. */
  handoff?: boolean;
};

export const result = (ok: boolean, code: string, message: string, data?: unknown, handoff?: boolean): ToolResult => ({
  ok,
  code,
  message,
  ...(data !== undefined ? { data } : {}),
  ...(handoff ? { handoff: true } : {}),
});

// ---------- phone ----------
export type CanonicalPhone = {
  /** Last 10 digits: "03001234567", "+92 300 1234567" and "923001234567" all give "3001234567". */
  key: string;
  /** "+923001234567" (how orders store it), or null for a number that is not a Pakistani mobile. */
  e164: string | null;
  /** The chat's contact_phone form (digits only, "923001234567"). */
  chat: string;
};

export function canonicalPhone(raw: string): CanonicalPhone {
  const digits = (raw ?? "").replace(/\D/g, "");
  const e164 = normalizePkPhone(raw);
  return { key: digits.slice(-10), e164, chat: e164 ? e164.slice(1) : digits };
}

/** Last 4 digits only: the one piece of a phone number that may go in a log line. */
export const last4 = (raw: string) => (raw ?? "").replace(/\D/g, "").slice(-4);

/** One WhatsApp message = one idempotency key (8-80 chars, letters and digits). Same message -> same key. */
export function idempotencyKey(kind: "order" | "event", restaurantId: string, waMessageId: string): string {
  return `wa-${kind}-${createHash("sha256").update(`${restaurantId}|${waMessageId}`, "utf8").digest("hex").slice(0, 40)}`;
}

// ---------- rate limit ----------
export interface RateLimiter {
  /** true = allowed (and counted), false = over the limit. */
  hit(key: string): boolean;
}

/** In-memory sliding window. Per server instance: a guard against a loop or a flood, not a billing-grade counter. */
export function createRateLimiter(limit: number, windowMs: number, now: () => number = Date.now): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    hit(key) {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      if (hits.size > 5000) for (const [k, v] of hits) if (v.every((x) => t - x >= windowMs)) hits.delete(k);
      return true;
    },
  };
}

// ---------- text for the customer (Roman Urdu) ----------
export const SYSTEM_ERROR_MESSAGE = "System mein masla hai, staff ko bata deta hun.";
export const AGENT_OFF_MESSAGE = "Abhi WhatsApp assistant band hai, staff aap se rabta karenge.";
export const TOO_MANY_CALLS_MESSAGE = "Bohat zyada requests aa gayi hain, thori der baad dobara koshish karein.";

const money = (amount: number, currency: string | null | undefined) => formatMoney(amount, currency ?? undefined);
export const moneyText = money;

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

/** "12:00" -> "12pm", "00:00" -> "12am", "13:30" -> "1:30pm". */
export function clock12(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const suffix = h >= 12 && h < 24 ? "pm" : "am";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hour}:${String(m).padStart(2, "0")}${suffix}` : `${hour}${suffix}`;
}

/** "Har din 12pm se 12am" or "Mon, Tue 12pm se 12am; Fri 2pm se 12am". Uses the restaurant's own opening_hours. */
export function hoursText(hours: OpeningHours | null): string {
  if (!hours) return "hours abhi set nahi";
  const sig = (d: (typeof DAYS)[number]) =>
    (hours[d] ?? []).map((r) => `${clock12(r.open)} se ${clock12(r.close)}`).join(", ");
  const groups = new Map<string, string[]>();
  for (const d of DAYS) {
    const s = sig(d);
    if (!s) continue;
    groups.set(s, [...(groups.get(s) ?? []), d[0].toUpperCase() + d.slice(1)]);
  }
  if (groups.size === 0) return "abhi band";
  if (groups.size === 1) {
    const [[s, days]] = [...groups];
    return days.length === 7 ? `Har din ${s}` : `${days.join(", ")} ${s}`;
  }
  return [...groups].map(([s, days]) => `${days.join(", ")} ${s}`).join("; ");
}

/** The sentence for "we cannot take orders right now". `hours` is the restaurant's own hours text. */
export function closedMessage(hours: string) {
  return `Abhi order nahi le sakte, hours ${hours} hain.`;
}

/** Words for a refusal from the shared order function (its `code`). null = not one we know. */
export function refusalMessage(code: string | undefined, ctx: { hours: string; currency?: string | null; minOrder?: number }): string | null {
  switch (code) {
    case "closed":
      return closedMessage(ctx.hours);
    case "ordering_off":
      return "Abhi online order band hain, staff se rabta karein.";
    case "type_off":
      return "Abhi is qism (pickup/delivery) ke order band hain, doosri qism try karein ya staff se rabta karein.";
    case "not_accepting":
      return "Restaurant abhi order nahi le raha.";
    case "below_minimum":
      return ctx.minOrder ? `Kam az kam order ${money(ctx.minOrder, ctx.currency)} ka hona chahiye.` : "Order minimum se kam hai.";
    case "delivery_postcode_missing":
      return "Delivery ke liye postcode chahiye.";
    case "delivery_area_missing":
      return "Delivery ke liye area ka naam chahiye.";
    case "delivery_outside_postcode":
    case "delivery_area_not_listed":
      return "Is area mein delivery nahi hoti. Pickup le sakte hain.";
    case "delivery_no_delivery":
      return "Abhi delivery nahi ho rahi, pickup le sakte hain.";
    case "total_too_large":
      return `Order ka total ${money(MAX_ORDER_TOTAL_PENCE / 100, ctx.currency)} se zyada nahi ho sakta, itne bade order ke liye staff se baat karein.`;
    case "too_many_pending":
      return "Aap ke kai orders staff ke jawab ke intezar mein hain, pehle un ka jawab aane dein.";
    case "rate_limited":
      return "Bohat zyada orders aa gaye hain, thori der baad dobara koshish karein.";
    case "invalid_phone":
      return "Order ke liye Pakistani mobile number chahiye, staff se rabta karein.";
    default:
      return null;
  }
}

/** The technical pricing error ("item unavailable: Margherita") as a sentence the customer understands. */
export function itemProblemMessage(error: string): string {
  let m = /^item unavailable: (.+)$/.exec(error);
  if (m) return `${m[1]} abhi available nahi hai.`;
  m = /^size ".*" not found for (.+)$/.exec(error);
  if (m) return `${m[1]} ka size sahi nahi, get_menu se sizes dekh lein.`;
  m = /^option unavailable: (.+)$/.exec(error);
  if (m) return `${m[1]} abhi available nahi hai.`;
  m = /^option "(.+)" not valid for (.+)$/.exec(error);
  if (m) return `${m[2]} ke saath "${m[1]}" nahi milta.`;
  m = /^too many options in group (.+) for (.+)$/.exec(error);
  if (m) return `${m[2]} mein ${m[1]} ki hadd se zyada choices hain.`;
  if (error.includes("not found for this restaurant")) return "Ek item hamare menu mein nahi mila, get_menu se dobara dekh lein.";
  return "Order ke items mein masla hai, menu se dobara dekh lein.";
}

// ---------- menu in a small format ----------
export type MenuItemRow = {
  id: string;
  category_id: string | null;
  name: string;
  base_price: number | string;
  item_sizes: { name: string; price: number | string; is_default: boolean; sort_order?: number | null }[];
};
export type MenuCategoryRow = { id: string; name: string; menu_items: MenuItemRow[] };
export type MenuOptionRow = {
  menu_item_id: string | null;
  category_id: string | null;
  group_name: string;
  name: string;
  price_delta: number | string;
};

export type AgentMenuItem = {
  id: string;
  name: string;
  category: string;
  /** Only when the item has no sizes. */
  price?: string;
  sizes?: { name: string; price: string }[];
  /** "Extra cheese (+Rs 150)". */
  extras?: string[];
};

const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Items for Leo: id, name, price or sizes, extras. Only what the menu rows hold (they are already available + not archived). */
export function agentMenuItems(
  categories: MenuCategoryRow[],
  options: MenuOptionRow[],
  currency: string | null | undefined,
): AgentMenuItem[] {
  const out: AgentMenuItem[] = [];
  for (const c of categories) {
    for (const it of c.menu_items) {
      const sizes = [...it.item_sizes].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
      const extras = options
        .filter(
          (o) =>
            o.menu_item_id === it.id ||
            (o.menu_item_id === null && o.category_id === c.id) ||
            (o.menu_item_id === null && o.category_id === null),
        )
        .map((o) => {
          const d = Number(o.price_delta);
          return d ? `${o.name} (+${money(d, currency)})` : o.name;
        });
      out.push({
        id: it.id,
        name: it.name,
        category: c.name,
        ...(sizes.length
          ? { sizes: sizes.map((s) => ({ name: s.name, price: money(Number(s.price), currency) })) }
          : { price: money(Number(it.base_price), currency) }),
        ...(extras.length ? { extras } : {}),
      });
    }
  }
  return out;
}

/** Best matches first. A name that holds every word of the query beats one that holds some of them. */
export function searchMenuItems(items: AgentMenuItem[], query: string): AgentMenuItem[] {
  const words = norm(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  const scored = items
    .map((it) => {
      const hay = ` ${norm(it.name)} ${norm(it.category)} `;
      const hits = words.filter((w) => hay.includes(w)).length;
      return { it, score: hits === words.length ? 2 : hits > 0 ? 1 : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.it.name.localeCompare(b.it.name));
  return scored.map((x) => x.it);
}

export const categoryMatches = (name: string, wanted: string) => {
  const n = norm(name);
  const w = norm(wanted);
  return !!w && (n === w || n.includes(w) || w.includes(n));
};
