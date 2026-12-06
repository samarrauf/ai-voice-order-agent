import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaff, restaurantMismatch } from "@/lib/staff-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { can } from "@/lib/permissions";
import { MAX_AMOUNT_ANY_CURRENCY, maxAmountFor } from "@/lib/money";
import { pence, pounds } from "@/lib/order-pricing";
import { buildStaffOrder, staffOrderSchema, type StaffOrderBody } from "@/lib/staff-order";
import { SHIFT_ERRORS } from "@/lib/shifts";
import { shiftRequirement } from "@/lib/shifts-data";

// P10: orders taken on the POS while the internet was down, sent later by the device's queue.
//
// POST {action:"order"}: one offline order (+ the payments taken for it). THE SERVER DECIDES:
//   1. Same client_key again = the first answer (offline_submissions is unique per restaurant +
//      key; create_offline_order_tx makes the row and the order in ONE transaction). Payments
//      carry their own keys, so sending again never records them twice.
//   2. The order is priced again from the database (lib/staff-order.ts, the same code as
//      /api/staff/manual-order). If an item is gone/unavailable, the table was cleared, the
//      discount is no longer allowed, or the total differs from what the device showed, NO order
//      is made: the row is 'needs_review' and staff decide on the POS. Never a silent new total.
//   3. Shift required and none open: nothing is created (409 shift_required), the device retries.
// GET: offline orders waiting for review (POS "Offline review" panel). No cost/profit anywhere.
// POST {action:"resolve"}: create = make it at today's prices (take_order); discard = owner/manager
//   (cancel_order), only when no order was made; checked = a made order whose payment could not be
//   recorded was looked at (take_payment).
// The restaurant always comes from the login session; a different restaurant_id in the body = 403.

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

const paymentSchema = z.object({
  key: z.string().trim().min(8).max(100),
  method: z.enum(["cash", "card", "other"]),
  amount: z.number().finite().positive().max(MAX_AMOUNT_ANY_CURRENCY),
  reference: text(100),
});
type Payment = z.infer<typeof paymentSchema>;

// Display-only copy of what the device showed (names, quantities, its line totals).
const lineSchema = z.object({
  name: z.string().trim().min(1).max(120),
  sizeName: text(60),
  options: z.array(z.string().trim().max(60)).max(20).default([]),
  quantity: z.number().int().min(1).max(99),
  lineTotal: z.number().finite().min(0).max(MAX_AMOUNT_ANY_CURRENCY),
});

const keySchema = z.string().trim().min(8).max(100);

const orderAction = z.object({
  action: z.literal("order"),
  restaurant_id: z.guid().optional(),
  client_key: keySchema,
  local_number: z.string().trim().min(1).max(20),
  created_offline_at: z.string().trim().max(40),
  client_total: z.number().finite().min(0).max(MAX_AMOUNT_ANY_CURRENCY),
  order: staffOrderSchema,
  lines: z.array(lineSchema).max(30).default([]),
  payments: z.array(paymentSchema).max(10).default([]),
});
const resolveAction = z.object({
  action: z.literal("resolve"),
  restaurant_id: z.guid().optional(),
  client_key: keySchema,
  decision: z.enum(["create", "discard", "checked"]),
});
const bodySchema = z.discriminatedUnion("action", [orderAction, resolveAction]);

const fail = (error: string, status: number, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ success: false, error, ...extra }, { status });

const PAYMENT_ERRORS: Record<string, string> = {
  order_not_found: "order not found",
  order_cancelled: "the order is cancelled",
  order_merged: "the order was merged into another order",
  already_paid: "the order is already fully paid",
  order_refunded: "the order was refunded",
  key_used: "this payment key was already used for a refund",
  overpayment: "payment is more than the amount still owed",
};

type SubmissionRow = {
  id: string;
  status: "synced" | "needs_review" | "resolved" | "discarded";
  review_reason: string | null;
  order_id: string | null;
  client_total: number | string;
  server_total: number | string | null;
  detail: { order?: unknown; payments?: Payment[]; lines?: unknown[] } | null;
};
const SUBMISSION_SELECT = "id, status, review_reason, order_id, client_total, server_total, detail";

/** When the device says it took the order; a missing, broken or future time becomes now. */
function offlineTime(raw: string): string {
  const t = Date.parse(raw);
  const now = Date.now();
  if (!Number.isFinite(t) || t > now + 10 * 60 * 1000) return new Date(now).toISOString();
  return new Date(t).toISOString();
}

/** "Offline OFF-0001" goes first in the order note, so the paper receipt can be matched on the board. */
const offlineNote = (local: string, notes: string | null) => [`Offline ${local}`, notes].filter(Boolean).join(" · ").slice(0, 300);

type PaymentResult = { key: string; recorded: boolean; duplicate?: boolean; error?: string };

/**
 * Records the payments in order. Each has its own key, so a repeat records nothing new.
 * Stops at "no open shift" (the device tries again later); other refusals are reported per payment.
 */
async function recordPayments(rid: string, orderId: string, payments: Payment[]) {
  const results: PaymentResult[] = [];
  if (payments.length === 0) return { results, shiftBlocked: false };
  const cur = await supabaseAdmin.from("restaurants").select("currency").eq("id", rid).maybeSingle();
  const limit = maxAmountFor(cur.data?.currency);
  for (const p of payments) {
    const amountPence = pence(p.amount);
    if (amountPence < 1 || Math.abs(amountPence - p.amount * 100) > 1e-6 || p.amount > limit) {
      results.push({ key: p.key, recorded: false, error: "invalid amount" });
      continue;
    }
    const { data, error } = await supabaseAdmin.rpc("record_payment_tx", {
      p_restaurant_id: rid,
      p_order_id: orderId,
      p_method: p.method,
      p_amount: pounds(amountPence),
      p_reference: p.reference,
      p_created_by: "dashboard-offline",
      p_idempotency_key: p.key,
      p_payer_label: null,
      p_payer_limit: null,
    });
    if (error && /shift_required/.test(error.message ?? "")) return { results, shiftBlocked: true };
    if (error || !data) {
      console.error("offline-sync: record_payment_tx failed", error);
      throw new Error("payment_failed");
    }
    const r = data as { ok: boolean; duplicate?: boolean; error?: string };
    if (r.ok) results.push({ key: p.key, recorded: true, duplicate: !!r.duplicate });
    else results.push({ key: p.key, recorded: false, error: PAYMENT_ERRORS[r.error ?? ""] ?? "could not record the payment" });
  }
  return { results, shiftBlocked: false };
}

const notRecorded = (results: PaymentResult[]) => results.filter((r) => !r.recorded);
const paymentReason = (results: PaymentResult[]) =>
  `payment not recorded: ${notRecorded(results)
    .map((r) => r.error)
    .join("; ")}. Take it on the order by hand.`;

async function loadSubmission(rid: string, key: string) {
  return supabaseAdmin.from("offline_submissions").select(SUBMISSION_SELECT).eq("restaurant_id", rid).eq("client_key", key).maybeSingle();
}
async function orderNumberOf(orderId: string | null): Promise<string | null> {
  if (!orderId) return null;
  const { data } = await supabaseAdmin.from("orders").select("order_number").eq("id", orderId).maybeSingle();
  return (data?.order_number as string | undefined) ?? null;
}

// ---------------------------------------------------------------- GET: review list

export async function GET(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;
  const { data, error } = await supabaseAdmin
    .from("offline_submissions")
    .select("client_key, local_number, status, review_reason, client_total, server_total, created_offline_at, order_id, detail, orders ( order_number )")
    .eq("restaurant_id", rid)
    .eq("status", "needs_review")
    .order("created_offline_at", { ascending: true })
    .limit(50);
  if (error) {
    console.error("offline-sync: review list failed", error);
    return fail("could not load the review list", 500);
  }
  type Row = {
    client_key: string;
    local_number: string;
    review_reason: string | null;
    client_total: number | string;
    server_total: number | string | null;
    created_offline_at: string;
    order_id: string | null;
    detail: { order?: { order_type?: string }; lines?: { name: string; sizeName: string | null; options: string[]; quantity: number }[]; payments?: Payment[] } | null;
    orders: { order_number: string } | null;
  };
  const reviews = ((data ?? []) as unknown as Row[]).map((r) => ({
    client_key: r.client_key,
    local_number: r.local_number,
    review_reason: r.review_reason,
    client_total: Number(r.client_total),
    server_total: r.server_total === null ? null : Number(r.server_total),
    created_offline_at: r.created_offline_at,
    order_id: r.order_id,
    order_number: r.orders?.order_number ?? null,
    order_type: r.detail?.order?.order_type ?? null,
    // Named fields only (never anything else that might be in the stored JSON).
    lines: (r.detail?.lines ?? []).map((l) => ({ name: l.name, sizeName: l.sizeName ?? null, options: l.options ?? [], quantity: l.quantity })),
    payments: (r.detail?.payments ?? []).map((p) => ({ method: p.method, amount: p.amount })),
  }));
  return NextResponse.json({ success: true, reviews }, { headers: { "cache-control": "no-store" } });
}

// ---------------------------------------------------------------- POST

export async function POST(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return fail(`invalid body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, 400);
  }
  const body = parsed.data;
  const mismatch =
    restaurantMismatch(body.restaurant_id, auth.staff) ?? (body.action === "order" ? restaurantMismatch(body.order.restaurant_id, auth.staff) : null);
  if (mismatch) return mismatch;

  try {
    return body.action === "order" ? await syncOrder(rid, auth.staff.staffId, auth.staff.role, body) : await resolve(rid, auth.staff, body);
  } catch (e) {
    console.error("offline-sync: failed", e);
    return fail("could not save the offline order; it stays queued", 500);
  }
}

async function syncOrder(rid: string, staffId: string, role: Parameters<typeof can>[0], body: z.infer<typeof orderAction>) {
  if (!can(role, "take_order") || (body.payments.length > 0 && !can(role, "take_payment"))) return fail("not allowed", 403);

  // 1. Seen this key before: answer as before (and finish its payments, which are keyed).
  const existing = await loadSubmission(rid, body.client_key);
  if (existing.error) throw existing.error;
  if (existing.data) return answerExisting(rid, body.client_key, existing.data as SubmissionRow, body.payments);

  // 2. Price it again from the database.
  const order: StaffOrderBody = { ...body.order, notes: offlineNote(body.local_number, body.order.notes) };
  const built = await buildStaffOrder(rid, order);
  if (!built.ok && built.kind === "lookup") return fail(built.error, 500);
  const detail = { order, lines: body.lines, payments: body.payments };
  const submission = {
    local_number: body.local_number,
    staff_id: staffId,
    client_total: body.client_total,
    created_offline_at: offlineTime(body.created_offline_at),
    detail,
  };

  let reason: string | null = null;
  if (!built.ok) reason = built.kind === "table" ? `table is no longer seated (${built.error})` : built.error;
  else if (built.bill.totalPence !== pence(body.client_total))
    reason = `price changed: the device showed ${body.client_total.toFixed(2)}, the menu now gives ${pounds(built.bill.totalPence).toFixed(2)}`;
  if (reason !== null) {
    const ins = await supabaseAdmin.from("offline_submissions").upsert(
      {
        restaurant_id: rid,
        client_key: body.client_key,
        ...submission,
        status: "needs_review",
        review_reason: reason,
        server_total: built.ok ? pounds(built.bill.totalPence) : null,
      },
      { onConflict: "restaurant_id,client_key", ignoreDuplicates: true },
    );
    if (ins.error) throw ins.error;
    // Another request may have won the race: answer with what is saved.
    const saved = await loadSubmission(rid, body.client_key);
    if (saved.error || !saved.data) throw saved.error ?? new Error("submission missing");
    return answerExisting(rid, body.client_key, saved.data as SubmissionRow, body.payments, 201);
  }
  if (!built.ok) throw new Error("unreachable");

  // 3. Payments need an open shift when the restaurant asks for one: create nothing yet.
  if (body.payments.length > 0) {
    const rule = await shiftRequirement(rid);
    if (rule.required && !rule.open) return fail(SHIFT_ERRORS.shift_required, 409, { code: "shift_required" });
  }

  const { data, error } = await supabaseAdmin.rpc("create_offline_order_tx", {
    p_restaurant_id: rid,
    p_client_key: body.client_key,
    p_submission: { ...submission, server_total: pounds(built.bill.totalPence) },
    p_order: built.pOrder,
    p_items: built.pItems,
  });
  if (error || !data) throw error ?? new Error("create_offline_order_tx returned nothing");
  const made = data as { ok: boolean; error?: string; duplicate?: boolean; status?: string; order_id?: string; order_number?: string };
  if (!made.ok) throw new Error(made.error ?? "create_offline_order_tx failed");
  if (made.duplicate) {
    const saved = await loadSubmission(rid, body.client_key);
    if (saved.error || !saved.data) throw saved.error ?? new Error("submission missing");
    return answerExisting(rid, body.client_key, saved.data as SubmissionRow, body.payments);
  }
  return finishPayments(rid, body.client_key, made.order_id!, made.order_number ?? null, "synced", body.payments, 201);
}

/** A key already on the server: same answer, and its payments are (re)recorded by their keys. */
async function answerExisting(rid: string, clientKey: string, row: SubmissionRow, payments: Payment[], status = 200) {
  const orderNumber = await orderNumberOf(row.order_id);
  if ((row.status === "synced" || row.status === "resolved") && row.order_id) {
    // Payments the device added later are merged in by key; the stored ones are already recorded.
    return finishPayments(rid, clientKey, row.order_id, orderNumber, row.status, payments, status);
  }
  return NextResponse.json(
    {
      success: true,
      duplicate: status === 200,
      status: row.status,
      review_reason: row.review_reason,
      order_id: row.order_id,
      order_number: orderNumber,
      server_total: row.server_total === null ? null : Number(row.server_total),
    },
    { status },
  );
}

async function finishPayments(
  rid: string,
  clientKey: string,
  orderId: string,
  orderNumber: string | null,
  rowStatus: string,
  payments: Payment[],
  status: number,
) {
  const { results, shiftBlocked } = await recordPayments(rid, orderId, payments);
  if (shiftBlocked) {
    return fail(SHIFT_ERRORS.shift_required, 409, { code: "shift_required", order_id: orderId, order_number: orderNumber });
  }
  let finalStatus = rowStatus;
  let reviewReason: string | null = null;
  if (notRecorded(results).length > 0) {
    // The order exists but some money is not on it: staff must look. Never hidden.
    reviewReason = paymentReason(results);
    const up = await supabaseAdmin
      .from("offline_submissions")
      .update({ status: "needs_review", review_reason: reviewReason })
      .eq("restaurant_id", rid)
      .eq("client_key", clientKey)
      .eq("status", "synced");
    if (up.error) throw up.error;
    finalStatus = "needs_review";
  }
  return NextResponse.json(
    {
      success: true,
      duplicate: status === 200,
      status: finalStatus,
      review_reason: reviewReason,
      order_id: orderId,
      order_number: orderNumber,
      payments: results,
    },
    { status },
  );
}

async function resolve(rid: string, staff: { staffId: string; role: Parameters<typeof can>[0] }, body: z.infer<typeof resolveAction>) {
  const row = await loadSubmission(rid, body.client_key);
  if (row.error) throw row.error;
  if (!row.data) return fail("offline order not found", 404);
  const sub = row.data as SubmissionRow;
  if (sub.status !== "needs_review") return fail("this offline order was already dealt with", 409, { status: sub.status });

  if (body.decision === "discard") {
    if (!can(staff.role, "cancel_order")) return fail("only an owner or manager can discard an offline order", 403);
    if (sub.order_id) return fail("an order was already made for this; use the Orders board to cancel it", 409);
    const up = await supabaseAdmin
      .from("offline_submissions")
      .update({ status: "discarded", resolved_at: new Date().toISOString(), resolved_by: staff.staffId })
      .eq("id", sub.id)
      .eq("status", "needs_review")
      .is("order_id", null)
      .select("id");
    if (up.error) throw up.error;
    if (!up.data?.length) return fail("this offline order was already dealt with", 409);
    return NextResponse.json({ success: true, status: "discarded" });
  }

  if (body.decision === "checked") {
    if (!can(staff.role, "take_payment")) return fail("not allowed", 403);
    if (!sub.order_id) return fail("no order was made for this yet; create it or discard it", 409);
    const up = await supabaseAdmin
      .from("offline_submissions")
      .update({ status: "resolved", resolved_at: new Date().toISOString(), resolved_by: staff.staffId })
      .eq("id", sub.id)
      .eq("status", "needs_review")
      .select("id");
    if (up.error) throw up.error;
    if (!up.data?.length) return fail("this offline order was already dealt with", 409);
    return NextResponse.json({ success: true, status: "resolved", order_id: sub.order_id, order_number: await orderNumberOf(sub.order_id) });
  }

  // create: today's prices, from the stored choices (re-checked like any new body).
  if (!can(staff.role, "take_order")) return fail("not allowed", 403);
  if (sub.order_id) return fail("an order was already made for this", 409);
  const stored = staffOrderSchema.safeParse(sub.detail?.order);
  if (!stored.success) return fail("the saved offline order is not readable; discard it and enter it again", 409);
  const built = await buildStaffOrder(rid, stored.data);
  if (!built.ok) {
    if (built.kind === "lookup") return fail(built.error, 500);
    return fail(`cannot create it: ${built.error}. Enter it again on the POS, then discard this one.`, 409);
  }
  const { data, error } = await supabaseAdmin.rpc("resolve_offline_order_tx", {
    p_restaurant_id: rid,
    p_client_key: body.client_key,
    p_staff_id: staff.staffId,
    p_order: built.pOrder,
    p_items: built.pItems,
  });
  if (error || !data) throw error ?? new Error("resolve_offline_order_tx returned nothing");
  const made = data as { ok: boolean; error?: string; order_id?: string; order_number?: string; total?: number };
  if (!made.ok) return fail("this offline order was already dealt with", 409);

  const payments = paymentSchema.array().safeParse(sub.detail?.payments ?? []);
  const { results, shiftBlocked } = await recordPayments(rid, made.order_id!, payments.success ? payments.data : []);
  return NextResponse.json(
    {
      success: true,
      status: "resolved",
      order_id: made.order_id,
      order_number: made.order_number,
      total: Number(made.total),
      payments: results,
      // Money taken offline that is NOT on the order yet: staff take it by hand on the order.
      payments_not_recorded: shiftBlocked ? "no open shift" : notRecorded(results).length ? paymentReason(results) : null,
    },
    { status: 201 },
  );
}
