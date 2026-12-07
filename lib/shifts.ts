import { z } from "zod";
import { pence } from "@/lib/order-pricing";

// B6: shifts and cash drawer. Pure module (no server imports): request schemas,
// the shape of the totals the database works out, and small display helpers.
//
// The money itself is worked out in ONE place: the database function shift_totals
// (migration 0034), used both for the live view and when a shift is closed:
//   expected cash = opening float + cash payments - cash refunds - drawer-cash expenses
// difference = counted - expected (minus = short, plus = over).
// Card / online / other are totalled apart: that money is not in the drawer.

export const SHIFT_NOTES_MAX = 500;

const notes = z
  .string()
  .trim()
  .max(SHIFT_NOTES_MAX)
  .nullish()
  .transform((v) => v || null);

/** A money amount with at most 2 decimals, 0 or more (the currency ceiling is checked by the route). */
const cashAmount = z
  .number()
  .finite()
  .min(0)
  .refine((v) => Math.abs(pence(v) - v * 100) < 1e-6, { message: "at most 2 decimals" });

export const shiftActionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("open"),
    restaurant_id: z.guid().optional(),
    opening_float: cashAmount,
    notes,
  }),
  z.strictObject({
    action: z.literal("close"),
    restaurant_id: z.guid().optional(),
    shift_id: z.guid(),
    counted_cash: cashAmount,
    notes,
  }),
]);
export type ShiftAction = z.infer<typeof shiftActionSchema>;

export const PAYMENT_METHODS = ["cash", "card", "online", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const METHOD_LABELS: Record<PaymentMethod, string> = { cash: "Cash", card: "Card", online: "Online", other: "Other" };

export type MethodTotals = { payments: number; refunds: number; net: number };

/** What shift_totals returns (numbers in the restaurant's currency, 2 decimals). */
export type ShiftTotals = {
  opening_float: number;
  cash_payments: number;
  cash_refunds: number;
  drawer_expenses: number;
  expected_cash: number;
  methods: Partial<Record<PaymentMethod, MethodTotals>>;
  payment_count: number;
  refund_count: number;
};

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Turns the jsonb from the database (numbers may arrive as strings) into ShiftTotals. */
export function parseShiftTotals(raw: unknown): ShiftTotals | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const methods: ShiftTotals["methods"] = {};
  const m = (r.methods ?? {}) as Record<string, Record<string, unknown>>;
  for (const key of PAYMENT_METHODS) {
    if (m[key]) methods[key] = { payments: num(m[key].payments), refunds: num(m[key].refunds), net: num(m[key].net) };
  }
  return {
    opening_float: num(r.opening_float),
    cash_payments: num(r.cash_payments),
    cash_refunds: num(r.cash_refunds),
    drawer_expenses: num(r.drawer_expenses),
    expected_cash: num(r.expected_cash),
    methods,
    payment_count: num(r.payment_count),
    refund_count: num(r.refund_count),
  };
}

/** Methods that had any money, in a fixed order (cash first). */
export function methodRows(t: ShiftTotals): { method: PaymentMethod; label: string; totals: MethodTotals }[] {
  return PAYMENT_METHODS.filter((m) => t.methods[m]).map((m) => ({ method: m, label: METHOD_LABELS[m], totals: t.methods[m]! }));
}

/** Net of everything not in the drawer (card + online + other). */
export function nonCashNet(t: ShiftTotals): number {
  const p = PAYMENT_METHODS.filter((m) => m !== "cash").reduce((sum, m) => sum + pence(t.methods[m]?.net ?? 0), 0);
  return p / 100;
}

/** "short" (counted less than expected), "over", or "exact". */
export function differenceKind(difference: number): "short" | "over" | "exact" {
  const p = pence(difference);
  return p < 0 ? "short" : p > 0 ? "over" : "exact";
}

export const DIFFERENCE_LABELS = { short: "Short", over: "Over", exact: "Exact" } as const;

/** Error codes from the API (and the database) with the words staff see. */
export const SHIFT_ERRORS = {
  shift_required: "Open a shift before taking a payment (Shifts page: enter the opening float).",
  cash_refund_shift_required: "Open a shift before a cash refund: the cash comes out of the drawer (Shifts page: enter the opening float).",
  already_open: "A shift is already open. Close it first.",
  already_closed: "This shift is already closed.",
  shift_not_found: "Shift not found.",
  not_allowed: "You are not allowed to do that.",
} as const;
