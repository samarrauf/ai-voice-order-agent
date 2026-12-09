import { z } from "zod";
import { buildWaLink } from "@/lib/whatsapp-link";
import type { OpeningHours } from "@/lib/opening-hours";

// D2: the pure rules of the POS inbox for website orders (no network, no database).
// The server half is lib/online-inbox-server.ts; the route is /api/staff/online-orders.

/** A pending order older than this is shown in red. */
export const LATE_MINUTES = 10;
/** How often the inbox (and the nav badge) asks the server for new orders. */
export const POLL_MS = 12_000;
/** When online ordering is off and nothing is waiting, the badge checks only this often. */
export const IDLE_POLL_MS = 60_000;

export const REJECT_REASONS = [
  { key: "item_unavailable", label: "Item khatam" },
  { key: "restaurant_closed", label: "Restaurant band" },
  { key: "outside_area", label: "Delivery area se bahar" },
  { key: "fake_order", label: "Galat / nakli order" },
  { key: "other", label: "Doosri wajah" },
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number]["key"];
export const REJECT_NOTE_MAX = 200;

export const rejectLabel = (key: string | null | undefined): string =>
  REJECT_REASONS.find((r) => r.key === key)?.label ?? (key ? key : "");

const reasonKeys = REJECT_REASONS.map((r) => r.key) as [RejectReason, ...RejectReason[]];

export const inboxActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("accept"),
    // Optional: older tabs may send it; the restaurant always comes from the login session.
    restaurant_id: z.guid().optional(),
    id: z.guid(),
    /** Dine-in: another table chosen by staff (null/absent = the customer's table). */
    table_id: z.guid().nullish(),
    /** Dine-in: add the items to this running order instead of opening a new bill. */
    add_to_order_id: z.guid().nullish(),
    /** Staff saw the "item no longer available" warning and still accept. */
    acknowledge_unavailable: z.boolean().optional(),
  }),
  z
    .object({
      action: z.literal("reject"),
      restaurant_id: z.guid().optional(),
      id: z.guid(),
      reason: z.enum(reasonKeys),
      note: z
        .string()
        .trim()
        .max(REJECT_NOTE_MAX)
        .nullish()
        .transform((v) => v || null),
    })
    .refine((b) => b.reason !== "other" || !!b.note, { path: ["note"], message: "is required when the reason is 'other'" }),
]);
export type InboxAction = z.infer<typeof inboxActionSchema>;

/** Whole minutes since `createdAt` (never negative). */
export const minutesSince = (createdAt: string, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - new Date(createdAt).getTime()) / 60_000));

export const isLate = (createdAt: string, now: Date): boolean => minutesSince(createdAt, now) > LATE_MINUTES;

export function agoText(createdAt: string, now: Date): string {
  const m = minutesSince(createdAt, now);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min ago`;
}

/** Browser tab title with the number waiting in front: "(2) Online Orders". */
export function titleWithCount(base: string, count: number): string {
  const clean = base.replace(/^\(\d+\)\s*/, "");
  return count > 0 ? `(${count}) ${clean}` : clean;
}

export const ORDER_TYPE_LABEL: Record<string, string> = { dine_in: "Dine-in", pickup: "Pickup", delivery: "Delivery" };

/** tel: link with only digits and a leading +. */
export const telHref = (phone: string): string => `tel:${phone.replace(/[^\d+]/g, "")}`;

/** wa.me link to the customer, with a short opening line. */
export const whatsappHref = (phone: string, restaurantName: string, orderNumber: string): string =>
  buildWaLink(phone, `Assalam o Alaikum, ${restaurantName} se: aap ka online order ${orderNumber}`);

export type SnapshotItem = {
  menu_item_id: string;
  item_name: string;
  size_name: string | null;
  options: { name: string }[] | null;
  quantity: number;
  unit_price: number | string;
  line_total: number | string;
  notes: string | null;
};

export type MenuAvailability = { id: string; is_available: boolean; archived_at: string | null };

/** Names of snapshot items that cannot be made now (off, archived or deleted). Same name once. */
export function unavailableItems(items: readonly SnapshotItem[], menu: readonly MenuAvailability[]): string[] {
  const byId = new Map(menu.map((m) => [m.id, m]));
  const out: string[] = [];
  for (const i of items) {
    const m = byId.get(i.menu_item_id);
    if ((!m || !m.is_available || m.archived_at) && !out.includes(i.item_name)) out.push(i.item_name);
  }
  return out;
}

export type OnlineSettings = {
  online_ordering_enabled: boolean;
  online_dine_in_enabled: boolean;
  online_pickup_enabled: boolean;
  online_delivery_enabled: boolean;
  online_min_order: number;
};

/** What could stop customers ordering, shown when the owner switches online ordering on. */
export function onlineSettingsWarnings(
  s: OnlineSettings,
  ctx: { openingHours: OpeningHours | null; deliveryMode: string | null; activeAreas: number; deliveryFee: number | null },
): string[] {
  if (!s.online_ordering_enabled) return [];
  const out: string[] = [];
  const hasHours = !!ctx.openingHours && Object.values(ctx.openingHours).some((d) => (d ?? []).length > 0);
  if (!hasHours) out.push("Opening hours abhi set nahi: website orders 'closed' kehkar ruk jayenge.");
  if (!s.online_dine_in_enabled && !s.online_pickup_enabled && !s.online_delivery_enabled) {
    out.push("Dine-in, pickup aur delivery teeno band hain: koi order nahi aa sakta.");
  }
  if (s.online_delivery_enabled) {
    const mode = ctx.deliveryMode ?? "postcode";
    if (mode === "none") out.push("Delivery band hai (delivery mode 'none'): delivery orders ruk jayenge.");
    else if (mode === "area_list" && ctx.activeAreas === 0) out.push("Koi active delivery area nahi: delivery orders ruk jayenge.");
    else if (mode === "postcode" && (ctx.deliveryFee === null || ctx.deliveryFee === undefined)) {
      out.push("Delivery fee set nahi: delivery orders ruk sakte hain.");
    }
  }
  return out;
}
