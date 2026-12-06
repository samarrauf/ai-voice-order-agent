// P10: the PROVISIONAL bill for an order taken while offline.
// The same shared pricing code as the server (priceLines + computeBill, lib/order-pricing.ts),
// run on the menu copy saved on the device (the offline snapshot). It is only shown, printed on
// the provisional receipt and sent along as `client_total`: the server prices the order again
// from the database and, if the totals differ, holds it for review instead of guessing.
// Pure module. The snapshot holds no cost or profit.

import { computeBill, pounds, priceLines, type BillSettingsRow, type DbItem, type DbOption, type DiscountInput } from "@/lib/order-pricing";
import type { PosCategory } from "@/app/dashboard/pos/pos-types";
import type { StaffRole } from "@/lib/permissions";
import { toQueueBill, toQueueLines, type OfflineBill, type OfflineLine } from "@/lib/offline-queue";

// 2 = P10b (sections, shift, require_shift, role, expense categories). An older saved copy is ignored.
export const SNAPSHOT_VERSION = 2;

/** A table as the offline POS needs it (P10b: a free table can be seated offline on this device). */
export type SnapshotTable = {
  id: string;
  number: string;
  seats: number;
  sessionId: string | null;
  partySize: number | null;
  sectionId: string | null;
};
export type SnapshotSection = { id: string; name: string };

export type OfflineSnapshot = {
  version: typeof SNAPSHOT_VERSION;
  restaurantId: string;
  restaurantName: string;
  currency: string;
  timeZone: string | null;
  fetchedAt: string;
  settings: BillSettingsRow;
  pricing: { items: DbItem[]; options: DbOption[] };
  categories: PosCategory[];
  tables: SnapshotTable[];
  sections: SnapshotSection[];
  /** The open shift when the copy was made, and whether payments need one (restaurants.require_shift). */
  shift: { id: string; openedAt: string } | null;
  requireShift: boolean;
  /** The login's role (what the offline screens offer); the server checks again on sync. */
  role: StaffRole;
  /** Only for roles that may add expenses (owner); empty otherwise. Names only, never amounts. */
  expenseCategories: { id: string; name: string }[];
};

export type OfflineOrderInput = {
  order_type: "dine_in" | "takeaway" | "delivery";
  discount: DiscountInput | null;
  items: { menu_item_id: string; size_name: string | null; quantity: number; options: string[] }[];
};

export type OfflinePrice = { ok: true; bill: OfflineBill; lines: OfflineLine[] } | { ok: false; error: string };

export const DELIVERY_NEEDS_INTERNET = "Delivery orders need the internet (delivery areas and fees are checked online).";

export function priceOffline(snapshot: OfflineSnapshot | null, input: OfflineOrderInput): OfflinePrice {
  if (!snapshot) return { ok: false, error: "The menu is not saved on this device yet. Connect to the internet once to save it." };
  if (input.order_type === "delivery") return { ok: false, error: DELIVERY_NEEDS_INTERNET };
  const menuById = new Map(snapshot.pricing.items.map((i) => [i.id, i]));
  const priced = priceLines(
    input.items.map((i) => ({ ...i, notes: null })),
    menuById,
    snapshot.pricing.options,
  );
  if (!priced.ok) return { ok: false, error: `Could not price this order: ${priced.error}.` };
  const billed = computeBill(priced.subtotalPence, input.order_type, snapshot.settings, input.discount);
  if (!billed.ok) return { ok: false, error: billed.error.includes("discount") ? `Discount not allowed: ${billed.error}.` : billed.error };
  const b = billed.bill;
  return {
    ok: true,
    bill: toQueueBill({
      subtotal: pounds(b.subtotalPence),
      discount: pounds(b.discountPence),
      service_charge: pounds(b.serviceChargePence),
      tax: pounds(b.taxPence),
      rounding: pounds(b.roundingPence),
      total: pounds(b.totalPence),
    }),
    lines: toQueueLines(
      priced.lines.map((l) => ({
        name: l.item.name,
        sizeName: l.sizeName,
        options: l.chosen.map((o) => o.name),
        quantity: l.quantity,
        lineTotal: pounds(l.linePence),
      })),
    ),
  };
}
