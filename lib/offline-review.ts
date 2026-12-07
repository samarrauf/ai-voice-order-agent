// P10b: "needs review" decisions for things sent from an offline device. Pure (no server
// imports), used by /api/staff/offline-sync and the POS review panel.
//
// THE CONFLICT RULE (several devices): when an offline order arrives for a table that someone
// else already has open on the server, nothing is merged or overwritten silently. The order is
// held ("needs review") and staff choose: add its items to that table's running bill, or put it
// on another free table. Either way ONE order (the row is locked) and every payment by its key.

import { can, type Capability, type StaffRole } from "@/lib/permissions";

export const REVIEW_CODES = [
  "table_taken",
  "table_cleared",
  "table_gone",
  "price_changed",
  "menu",
  "discount",
  "payment",
  "shift_already_open",
  "shift_already_closed",
  "category_gone",
] as const;
export type ReviewCode = (typeof REVIEW_CODES)[number];

/** Codes where the problem is the table: staff pick where the order goes. */
export const TABLE_CODES: readonly ReviewCode[] = ["table_taken", "table_cleared", "table_gone"];

/** The review code for a staff order that could not be priced/placed again (lib/staff-order.ts kind). */
export function reviewCodeFor(kind: "table" | "menu" | "discount" | "delivery" | "restaurant", tableOpenNow: boolean): ReviewCode {
  if (kind === "table") return tableOpenNow ? "table_taken" : "table_cleared";
  if (kind === "discount") return "discount";
  return "menu";
}

export type ReviewOption = "add_to_table" | "other_table" | "create" | "discard" | "checked";

export type ReviewFacts = {
  kind: "order" | "shift_open" | "shift_close" | "expense";
  code: string | null;
  /** An order was already made for it (e.g. a payment could not be recorded). */
  hasOrder: boolean;
  /** The table of this order has an open session on the server right now. */
  tableOpen: boolean;
  /** The order belongs to a table (dine-in). */
  dineIn: boolean;
};

/**
 * B9b: who may mark a review "checked" (= "the money/shift was sorted out by hand"). Never
 * plain staff: an order/payment or shift-open review needs an owner or manager (refund_payment
 * is the owner+manager money capability), a shift close needs close_shift, an expense the owner.
 */
export function checkedCapability(kind: ReviewFacts["kind"]): Capability {
  if (kind === "expense") return "manage_expenses";
  if (kind === "shift_close") return "close_shift";
  return "refund_payment";
}

/** The buttons staff see for one review row, for their role. Order of the list = order on screen. */
export function reviewOptions(f: ReviewFacts, role: StaffRole): ReviewOption[] {
  const out: ReviewOption[] = [];
  if (f.kind !== "order") {
    // Shift / expense: nothing to create; the person who can deal with it marks it checked.
    if (can(role, checkedCapability(f.kind))) out.push("checked");
    return out;
  }
  if (f.hasOrder) {
    if (can(role, checkedCapability(f.kind))) out.push("checked");
    return out;
  }
  if (can(role, "take_order")) {
    const tableProblem = f.code !== null && (TABLE_CODES as readonly string[]).includes(f.code);
    if (f.dineIn && f.tableOpen) out.push("add_to_table");
    if (f.dineIn) out.push("other_table");
    // A table problem is settled by choosing a table; otherwise "create at today's prices".
    if (!tableProblem || !f.dineIn) out.push("create");
  }
  if (can(role, "cancel_order")) out.push("discard");
  return out;
}

export type TableOrder = { id: string; status: string; payment_status: string; created_at: string };

const CLOSED = new Set(["cancelled", "merged", "completed"]);
const ADDABLE_PAYMENT = new Set(["unpaid", "partial"]);

/**
 * "Add to that table's bill": the newest open, not fully paid order on the table's session.
 * null = no such bill; the offline order then becomes a new bill on the same table.
 */
export function pickAddTarget(orders: readonly TableOrder[]): string | null {
  const open = orders.filter((o) => !CLOSED.has(o.status) && ADDABLE_PAYMENT.has(o.payment_status));
  open.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  return open[0]?.id ?? null;
}

export const OPTION_LABELS: Record<ReviewOption, string> = {
  add_to_table: "Add to this table's bill",
  other_table: "Choose another table",
  create: "Create at today's prices",
  discard: "Discard",
  checked: "Checked",
};
