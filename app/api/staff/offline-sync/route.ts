import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStaff, restaurantMismatch } from "@/lib/staff-auth";
import { supabaseAdmin } from "@/lib/supabase/server";
import { can, minRoleFor, type Capability, type StaffRole } from "@/lib/permissions";
import { needsRoleText } from "@/lib/offline-queue";
import { MAX_AMOUNT_ANY_CURRENCY, maxAmountFor } from "@/lib/money";
import { pence, pounds } from "@/lib/order-pricing";
import { buildStaffOrder, staffOrderFields, type StaffOrderBody } from "@/lib/staff-order";
import { SHIFT_ERRORS } from "@/lib/shifts";
import { shiftRequirement } from "@/lib/shifts-data";
import { expenseActionSchema } from "@/lib/expenses";
import { priceAddition } from "@/lib/order-addition";
import { TABLE_CODES, checkedCapability, pickAddTarget, reviewCodeFor, reviewOptions, type TableOrder } from "@/lib/offline-review";

// P10 + P10b: everything the POS queued while the internet was down, sent later one by one by the
// device (lib/offline-queue.ts, in shift order: open, orders/payments, expenses, close).
//
// THE SERVER DECIDES. The restaurant always comes from the login session (a different
// restaurant_id in the body = 403). Every thing has its own key; offline_submissions
// (restaurant_id, client_key) is unique, so sending again never makes a second order, payment,
// shift or expense. Every row and every order event carries the device id ("offline, device ...").
//
// POST {action:"order"}    an offline order (+ its payments). Priced again from the database
//   (lib/staff-order.ts); tax, service charge and rounding from TODAY's settings. Item gone,
//   discount not allowed, total differs, or the table problem below = NO order: 'needs_review'.
//   seat (P10b): the table was seated offline. If the table is already open on the server
//   (another device / the dashboard), nothing is merged or overwritten: needs_review
//   'table_taken'; staff choose "add to that table's bill" or "another free table".
//   Payments + require_shift with no open shift = nothing created (409 shift_required, retried).
// POST {action:"payment"}  a payment for an order the server already has (keyed).
// POST {action:"shift"}    shift open (take_payment) / close (close_shift), offline_shift_tx.
// POST {action:"expense"}  a new expense (manage_expenses), offline_expense_tx.
// POST {action:"resolve"}  create | add_to_table | other_table | discard (owner/manager) | checked.
// GET                      the review list, with the options the caller's role may use.
// Cost/profit: never read, stored or returned here.
//
// B9b ROLES: the capability check is ALWAYS the CURRENT login's (the session), never anything the
// device says about who queued it. When the current login lacks it, the answer is 403 with
// code "needs_role" + need_role (e.g. "manager"): the device keeps the item ("Manager login
// chahiye") and tries again on a login with that role. Nothing is written in that case.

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
const deviceSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{8,64}$/)
  .nullish()
  .transform((v) => v || null);
const seatSchema = z.object({
  table_id: z.guid(),
  table_number: z.string().trim().max(20).default(""),
  party_size: z.number().int().min(1).max(50),
  seat_key: keySchema,
});
type Seat = z.infer<typeof seatSchema>;

// Offline never sends delivery (needs the internet). Dine-in needs a known session or an offline seat.
const offlineOrderSchema = z.object(staffOrderFields).refine((b) => b.order_type !== "delivery", {
  path: ["order_type"],
  message: "delivery needs the internet",
});

const common = {
  restaurant_id: z.guid().optional(),
  client_key: keySchema,
  device_id: deviceSchema,
  created_offline_at: z.string().trim().max(40).default(""),
};
const orderAction = z
  .object({
    ...common,
    action: z.literal("order"),
    local_number: z.string().trim().min(1).max(20),
    client_total: z.number().finite().min(0).max(MAX_AMOUNT_ANY_CURRENCY),
    order: offlineOrderSchema,
    seat: seatSchema.nullish(),
    lines: z.array(lineSchema).max(30).default([]),
    payments: z.array(paymentSchema).max(10).default([]),
  })
  .refine((b) => b.order.order_type !== "dine_in" || !!b.order.table_session_id || !!b.seat, {
    path: ["order", "table_session_id"],
    message: "is required for a dine-in order (or an offline seat)",
  });
const paymentAction = z.object({ ...common, action: z.literal("payment"), order_id: z.guid(), payment: paymentSchema });
const shiftAction = z.object({
  ...common,
  action: z.literal("shift"),
  shift_action: z.enum(["open", "close"]),
  amount: z
    .number()
    .finite()
    .min(0)
    .refine((v) => Math.abs(pence(v) - v * 100) < 1e-6, { message: "at most 2 decimals" }),
  notes: text(500),
  shift_id: z.guid().nullish(),
  open_key: keySchema.nullish(),
});
const expenseAction = z.object({ ...common, action: z.literal("expense"), expense: z.record(z.string(), z.unknown()) });
const resolveAction = z.object({
  action: z.literal("resolve"),
  restaurant_id: z.guid().optional(),
  client_key: keySchema,
  decision: z.enum(["create", "discard", "checked", "add_to_table", "other_table"]),
  table_id: z.guid().nullish(),
  party_size: z.number().int().min(1).max(50).nullish(),
});
const bodySchema = z.discriminatedUnion("action", [orderAction, paymentAction, shiftAction, expenseAction, resolveAction]);

type Staff = { staffId: string; role: StaffRole };

const fail = (error: string, status: number, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ success: false, error, ...extra }, { status });

/** B9b: the current login may not do this; the device keeps the item for a login with this role. */
const needsRole = (capability: Capability) => {
  const role = minRoleFor(capability);
  return fail(needsRoleText(role), 403, { code: "needs_role", need_role: role });
};

const PAYMENT_ERRORS: Record<string, string> = {
  order_not_found: "order not found",
  order_cancelled: "the order is cancelled",
  order_merged: "the order was merged into another order",
  already_paid: "the order is already fully paid",
  order_refunded: "the order was refunded",
  key_used: "this payment key was already used for a refund",
  overpayment: "payment is more than the amount still owed",
};

type Kind = "order" | "shift_open" | "shift_close" | "expense";
type SubmissionRow = {
  id: string;
  kind: Kind;
  status: "synced" | "needs_review" | "resolved" | "discarded";
  review_reason: string | null;
  review_code: string | null;
  order_id: string | null;
  device_id: string | null;
  seat_key: string | null;
  table_session_id: string | null;
  shift_id: string | null;
  client_total: number | string;
  server_total: number | string | null;
  detail: { order?: unknown; seat?: unknown; payments?: Payment[]; lines?: unknown[] } | null;
};
const SUBMISSION_SELECT =
  "id, kind, status, review_reason, review_code, order_id, device_id, seat_key, table_session_id, shift_id, client_total, server_total, detail";

/** When the device says it happened; a missing, broken or future time becomes now. */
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
 * A newly recorded payment gets an order event with the device id.
 */
async function recordPayments(rid: string, orderId: string, payments: Payment[], who: { staffId: string; deviceId: string | null }) {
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
    if (r.ok) {
      results.push({ key: p.key, recorded: true, duplicate: !!r.duplicate });
      if (!r.duplicate) {
        const ev = await supabaseAdmin.from("order_events").insert({
          restaurant_id: rid,
          order_id: orderId,
          staff_id: who.staffId,
          event: "offline_payment",
          detail: { device_id: who.deviceId, key: p.key, method: p.method, amount: pounds(amountPence) },
        });
        if (ev.error) console.error("offline-sync: payment event not saved", ev.error);
      }
    } else results.push({ key: p.key, recorded: false, error: PAYMENT_ERRORS[r.error ?? ""] ?? "could not record the payment" });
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

/** The table a review is about: from the offline seat, or from the session the device used. */
async function tableOf(rid: string, seat: Seat | null, sessionId: string | null): Promise<string | null> {
  if (seat) return seat.table_id;
  if (!sessionId) return null;
  const { data, error } = await supabaseAdmin.from("table_sessions").select("table_id").eq("id", sessionId).eq("restaurant_id", rid).maybeSingle();
  if (error) throw error;
  return (data?.table_id as string | undefined) ?? null;
}
/** The open session on a table right now (null = free). */
async function openSessionOf(rid: string, tableId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("table_sessions")
    .select("id")
    .eq("restaurant_id", rid)
    .eq("table_id", tableId)
    .is("cleared_at", null)
    .limit(1);
  if (error) throw error;
  return (data?.[0]?.id as string | undefined) ?? null;
}

// ---------------------------------------------------------------- GET: review list

type ReviewDetail = {
  order?: { order_type?: string; table_session_id?: string | null };
  seat?: { table_id?: string; table_number?: string };
  lines?: { name: string; sizeName: string | null; options: string[]; quantity: number }[];
  payments?: Payment[];
  amount?: number;
  description?: string;
};

export async function GET(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;
  const role = auth.staff.role;
  let query = supabaseAdmin
    .from("offline_submissions")
    .select(
      "client_key, kind, local_number, status, review_reason, review_code, device_id, client_total, server_total, created_offline_at, order_id, table_session_id, detail, orders ( order_number )",
    )
    .eq("restaurant_id", rid)
    .eq("status", "needs_review");
  // Expenses are the owner's business only.
  if (!can(role, "manage_expenses")) query = query.neq("kind", "expense");
  const { data, error } = await query.order("created_offline_at", { ascending: true }).limit(50);
  if (error) {
    console.error("offline-sync: review list failed", error);
    return fail("could not load the review list", 500);
  }
  type Row = {
    client_key: string;
    kind: Kind;
    local_number: string;
    review_reason: string | null;
    review_code: string | null;
    device_id: string | null;
    client_total: number | string;
    server_total: number | string | null;
    created_offline_at: string;
    order_id: string | null;
    table_session_id: string | null;
    detail: ReviewDetail | null;
    orders: { order_number: string } | null;
  };
  const rows = (data ?? []) as unknown as Row[];

  // Tables the reviews are about, and which are free now (for "choose another table").
  const sessionIds = rows.map((r) => r.detail?.order?.table_session_id).filter((v): v is string => !!v);
  const [tablesRes, openRes, sessRes] = await Promise.all([
    supabaseAdmin.from("restaurant_tables").select("id, table_number, seats, is_active").eq("restaurant_id", rid).eq("is_active", true),
    supabaseAdmin.from("table_sessions").select("table_id").eq("restaurant_id", rid).is("cleared_at", null),
    sessionIds.length
      ? supabaseAdmin.from("table_sessions").select("id, table_id").eq("restaurant_id", rid).in("id", sessionIds)
      : Promise.resolve({ data: [] as { id: string; table_id: string }[], error: null }),
  ]);
  if (tablesRes.error || openRes.error || sessRes.error) {
    console.error("offline-sync: review tables failed", tablesRes.error ?? openRes.error ?? sessRes.error);
    return fail("could not load the review list", 500);
  }
  const openTables = new Set((openRes.data ?? []).map((s) => s.table_id as string));
  const tableById = new Map((tablesRes.data ?? []).map((t) => [t.id as string, t]));
  const tableOfSession = new Map((sessRes.data ?? []).map((s) => [s.id as string, s.table_id as string]));

  const reviews = rows.map((r) => {
    const tableId = r.detail?.seat?.table_id ?? (r.detail?.order?.table_session_id ? tableOfSession.get(r.detail.order.table_session_id) : undefined) ?? null;
    const dineIn = r.kind === "order" && r.detail?.order?.order_type === "dine_in";
    const tableOpen = !!tableId && openTables.has(tableId);
    return {
      client_key: r.client_key,
      kind: r.kind,
      local_number: r.local_number,
      review_reason: r.review_reason,
      review_code: r.review_code,
      device: r.device_id ? r.device_id.slice(0, 8) : null,
      client_total: Number(r.client_total),
      server_total: r.server_total === null ? null : Number(r.server_total),
      created_offline_at: r.created_offline_at,
      order_id: r.order_id,
      order_number: r.orders?.order_number ?? null,
      order_type: r.detail?.order?.order_type ?? null,
      table: tableId ? { id: tableId, number: (tableById.get(tableId)?.table_number as string | undefined) ?? r.detail?.seat?.table_number ?? "?", open: tableOpen } : null,
      options: reviewOptions({ kind: r.kind, code: r.review_code, hasOrder: !!r.order_id, tableOpen, dineIn }, role),
      // Named fields only (never anything else that might be in the stored JSON).
      lines: (r.detail?.lines ?? []).map((l) => ({ name: l.name, sizeName: l.sizeName ?? null, options: l.options ?? [], quantity: l.quantity })),
      payments: (r.detail?.payments ?? []).map((p) => ({ method: p.method, amount: p.amount })),
      description: r.kind === "expense" ? String(r.detail?.description ?? "") : null,
    };
  });
  const freeTables = (tablesRes.data ?? [])
    .filter((t) => !openTables.has(t.id as string))
    .map((t) => ({ id: t.id as string, number: t.table_number as string, seats: t.seats as number }))
    .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  return NextResponse.json({ success: true, reviews, free_tables: freeTables }, { headers: { "cache-control": "no-store" } });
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

  const staff: Staff = { staffId: auth.staff.staffId, role: auth.staff.role };
  try {
    switch (body.action) {
      case "order":
        return await syncOrder(rid, staff, body);
      case "payment":
        return await syncPayment(rid, staff, body);
      case "shift":
        return await syncShift(rid, staff, body);
      case "expense":
        return await syncExpense(rid, staff, body);
      case "resolve":
        return await resolve(rid, staff, body);
    }
  } catch (e) {
    console.error("offline-sync: failed", e);
    return fail("could not save the offline item; it stays queued", 500);
  }
}

// ---------------------------------------------------------------- order

async function syncOrder(rid: string, staff: Staff, body: z.infer<typeof orderAction>) {
  if (!can(staff.role, "take_order")) return needsRole("take_order");
  if (body.payments.length > 0 && !can(staff.role, "take_payment")) return needsRole("take_payment");
  const who = { staffId: staff.staffId, deviceId: body.device_id };
  const seat = body.order.order_type === "dine_in" && !body.order.table_session_id ? (body.seat ?? null) : null;

  // 1. Seen this key before: answer as before (and finish its payments, which are keyed).
  const existing = await loadSubmission(rid, body.client_key);
  if (existing.error) throw existing.error;
  if (existing.data) return answerExisting(rid, body.client_key, existing.data as SubmissionRow, body.payments, who);

  // 2. Price it again from the database (today's menu, tax, service charge, rounding).
  const order = { ...body.order, notes: offlineNote(body.local_number, body.order.notes) } as StaffOrderBody;
  const built = await buildStaffOrder(rid, order, { seatPending: !!seat });
  if (!built.ok && built.kind === "lookup") return fail(built.error, 500);
  const detail = { order, seat, lines: body.lines, payments: body.payments };
  const submission = {
    local_number: body.local_number,
    staff_id: staff.staffId,
    device_id: body.device_id,
    client_total: body.client_total,
    created_offline_at: offlineTime(body.created_offline_at),
    detail,
  };

  let reason: string | null = null;
  let code: string | null = null;
  if (!built.ok) {
    if (built.kind === "table") {
      // The device's table session ended. Is the table open again (someone else)? Never merged silently.
      const tableId = await tableOf(rid, seat, body.order.table_session_id ?? null);
      const openNow = tableId ? !!(await openSessionOf(rid, tableId)) : false;
      code = reviewCodeFor("table", openNow);
      reason = openNow ? `the table was opened again by someone else (${built.error})` : `table is no longer seated (${built.error})`;
    } else {
      code = reviewCodeFor(built.kind === "discount" ? "discount" : built.kind === "delivery" ? "delivery" : built.kind === "restaurant" ? "restaurant" : "menu", false);
      reason = built.error;
    }
  } else if (built.bill.totalPence !== pence(body.client_total)) {
    code = "price_changed";
    reason = `price changed: the device showed ${body.client_total.toFixed(2)}, the menu now gives ${pounds(built.bill.totalPence).toFixed(2)}`;
  }
  if (reason !== null) {
    const ins = await supabaseAdmin.from("offline_submissions").upsert(
      {
        restaurant_id: rid,
        client_key: body.client_key,
        kind: "order",
        ...submission,
        seat_key: seat?.seat_key ?? null,
        status: "needs_review",
        review_reason: reason,
        review_code: code,
        server_total: built.ok ? pounds(built.bill.totalPence) : null,
      },
      { onConflict: "restaurant_id,client_key", ignoreDuplicates: true },
    );
    if (ins.error) throw ins.error;
    // Another request may have won the race: answer with what is saved.
    const saved = await loadSubmission(rid, body.client_key);
    if (saved.error || !saved.data) throw saved.error ?? new Error("submission missing");
    return answerExisting(rid, body.client_key, saved.data as SubmissionRow, body.payments, who, 201);
  }
  if (!built.ok) throw new Error("unreachable");

  // 3. Payments need an open shift when the restaurant asks for one: create nothing yet.
  if (body.payments.length > 0) {
    const rule = await shiftRequirement(rid);
    if (rule.required && !rule.open) return fail(SHIFT_ERRORS.shift_required, 409, { code: "shift_required" });
  }

  const { data, error } = await supabaseAdmin.rpc("create_offline_order_v2_tx", {
    p_restaurant_id: rid,
    p_client_key: body.client_key,
    p_submission: { ...submission, server_total: pounds(built.bill.totalPence) },
    p_order: built.pOrder,
    p_items: built.pItems,
    p_seat: seat ? { table_id: seat.table_id, party_size: seat.party_size, seat_key: seat.seat_key } : null,
  });
  if (error || !data) throw error ?? new Error("create_offline_order_v2_tx returned nothing");
  const made = data as { ok: boolean; error?: string; duplicate?: boolean; status?: string; order_id?: string; order_number?: string };
  if (!made.ok) throw new Error(made.error ?? "create_offline_order_v2_tx failed");
  if (made.duplicate || made.status === "needs_review") {
    const saved = await loadSubmission(rid, body.client_key);
    if (saved.error || !saved.data) throw saved.error ?? new Error("submission missing");
    return answerExisting(rid, body.client_key, saved.data as SubmissionRow, body.payments, who, made.duplicate ? 200 : 201);
  }
  return finishPayments(rid, body.client_key, made.order_id!, made.order_number ?? null, "synced", body.payments, 201, who);
}

/** A key already on the server: same answer, and its payments are (re)recorded by their keys. */
async function answerExisting(
  rid: string,
  clientKey: string,
  row: SubmissionRow,
  payments: Payment[],
  who: { staffId: string; deviceId: string | null },
  status = 200,
) {
  if (row.kind !== "order") return fail("this key was used for something else", 409);
  const orderNumber = await orderNumberOf(row.order_id);
  if ((row.status === "synced" || row.status === "resolved") && row.order_id) {
    // Payments the device added later are merged in by key; the stored ones are already recorded.
    return finishPayments(rid, clientKey, row.order_id, orderNumber, row.status, payments, status, who);
  }
  if (row.status === "needs_review" && !row.order_id && payments.length > (row.detail?.payments?.length ?? 0)) {
    // Payments taken after it went to review: kept with it, so "create" records them too.
    const known = new Set((row.detail?.payments ?? []).map((p) => p.key));
    const more = payments.filter((p) => !known.has(p.key));
    if (more.length) {
      const up = await supabaseAdmin
        .from("offline_submissions")
        .update({ detail: { ...(row.detail ?? {}), payments: [...(row.detail?.payments ?? []), ...more] } })
        .eq("id", row.id)
        .eq("status", "needs_review")
        .is("order_id", null);
      if (up.error) throw up.error;
    }
  }
  return NextResponse.json(
    {
      success: true,
      duplicate: status === 200,
      status: row.status,
      review_reason: row.review_reason,
      review_code: row.review_code,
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
  who: { staffId: string; deviceId: string | null },
) {
  const { results, shiftBlocked } = await recordPayments(rid, orderId, payments, who);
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
      .update({ status: "needs_review", review_reason: reviewReason, review_code: "payment" })
      .eq("restaurant_id", rid)
      .eq("client_key", clientKey)
      .in("status", ["synced", "resolved"]);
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

// ---------------------------------------------------------------- payment (order already on the server)

async function syncPayment(rid: string, staff: Staff, body: z.infer<typeof paymentAction>) {
  if (!can(staff.role, "take_payment")) return needsRole("take_payment");
  if (body.payment.key !== body.client_key) return fail("payment key and client key differ", 400);
  const { results, shiftBlocked } = await recordPayments(rid, body.order_id, [body.payment], { staffId: staff.staffId, deviceId: body.device_id });
  if (shiftBlocked) return fail(SHIFT_ERRORS.shift_required, 409, { code: "shift_required" });
  const r = results[0];
  // Refused (already paid, cancelled...): the device keeps it as "refused" with the reason; never silent.
  if (!r.recorded) return fail(`payment not recorded: ${r.error}. Take it on the order by hand.`, 409, { code: "payment_refused" });
  return NextResponse.json({ success: true, status: "synced", duplicate: !!r.duplicate }, { status: r.duplicate ? 200 : 201 });
}

// ---------------------------------------------------------------- shift

async function syncShift(rid: string, staff: Staff, body: z.infer<typeof shiftAction>) {
  const isClose = body.shift_action === "close";
  const shiftCap = isClose ? "close_shift" : "take_payment";
  if (!can(staff.role, shiftCap)) return needsRole(shiftCap);
  const cur = await supabaseAdmin.from("restaurants").select("currency").eq("id", rid).maybeSingle();
  if (cur.error || !cur.data) throw cur.error ?? new Error("restaurant not found");
  if (body.amount > maxAmountFor(cur.data.currency)) return fail("amount is more than the limit for this currency", 400);

  const local = isClose ? "SHIFT-CLOSE" : "SHIFT-OPEN";
  const at = offlineTime(body.created_offline_at);
  let shiftId: string | null = null;
  if (isClose) {
    // Same key again: the first answer (do not look the shift up again).
    const existing = await loadSubmission(rid, body.client_key);
    if (existing.error) throw existing.error;
    if (!existing.data) {
      if (body.shift_id) shiftId = body.shift_id;
      else if (body.open_key) {
        const open = await loadSubmission(rid, body.open_key);
        if (open.error) throw open.error;
        const o = open.data as SubmissionRow | null;
        // The open has not reached the server yet: wait (the device sends it first).
        if (!o) return fail("waiting for the shift open to be sent", 409, { code: "wait" });
        if (o.kind !== "shift_open") return fail("this key is not a shift open", 400);
        if (o.status !== "synced" || !o.shift_id) {
          // This device's open was not used (another shift was open): do not close someone else's shift silently.
          const ins = await supabaseAdmin.from("offline_submissions").upsert(
            {
              restaurant_id: rid,
              client_key: body.client_key,
              kind: "shift_close",
              local_number: local,
              staff_id: staff.staffId,
              device_id: body.device_id,
              status: "needs_review",
              review_code: "shift_already_open",
              review_reason: "this device's shift was never opened on the server (another shift was open); the count was not used. Close the shift on the Shifts page.",
              detail: { amount: body.amount, notes: body.notes },
              client_total: body.amount,
              created_offline_at: at,
              shift_id: o.shift_id,
            },
            { onConflict: "restaurant_id,client_key", ignoreDuplicates: true },
          );
          if (ins.error) throw ins.error;
          const saved = await loadSubmission(rid, body.client_key);
          const row = saved.data as SubmissionRow | null;
          return NextResponse.json({ success: true, status: row?.status ?? "needs_review", review_reason: row?.review_reason ?? null, shift_id: row?.shift_id ?? null }, { status: 201 });
        }
        shiftId = o.shift_id;
      } else return fail("which shift to close is missing", 400);
    } else shiftId = (existing.data as SubmissionRow).shift_id;
  }

  const { data, error } = await supabaseAdmin.rpc("offline_shift_tx", {
    p_restaurant_id: rid,
    p_staff_id: staff.staffId,
    p_client_key: body.client_key,
    p_device_id: body.device_id,
    p_action: body.shift_action,
    p_amount: pounds(pence(body.amount)),
    p_notes: body.notes,
    p_shift_id: shiftId,
    p_offline_at: at,
    p_local_number: local,
  });
  if (error || !data) throw error ?? new Error("offline_shift_tx returned nothing");
  const r = data as {
    ok: boolean;
    error?: string;
    duplicate?: boolean;
    status?: string;
    review_code?: string;
    shift_id?: string | null;
    expected_cash?: number;
    difference?: number;
  };
  if (!r.ok) {
    if (r.error === "not_allowed") return fail(SHIFT_ERRORS.not_allowed, 403);
    if (r.error === "key_used") return fail("this key was used for something else", 409);
    return fail(`could not ${body.shift_action} the shift: ${r.error ?? "failed"}`, 400);
  }
  const row = r.status === "needs_review" || r.duplicate ? ((await loadSubmission(rid, body.client_key)).data as SubmissionRow | null) : null;
  return NextResponse.json(
    {
      success: true,
      duplicate: !!r.duplicate,
      status: r.status,
      review_code: r.review_code ?? row?.review_code ?? null,
      review_reason: row?.status === "needs_review" ? row.review_reason : null,
      shift_id: r.shift_id ?? row?.shift_id ?? null,
      expected_cash: r.expected_cash === undefined ? null : Number(r.expected_cash),
      difference: r.difference === undefined ? null : Number(r.difference),
    },
    { status: r.duplicate ? 200 : 201 },
  );
}

// ---------------------------------------------------------------- expense

async function syncExpense(rid: string, staff: Staff, body: z.infer<typeof expenseAction>) {
  if (!can(staff.role, "manage_expenses")) return needsRole("manage_expenses");
  const cur = await supabaseAdmin.from("restaurants").select("currency").eq("id", rid).maybeSingle();
  if (cur.error || !cur.data) throw cur.error ?? new Error("restaurant not found");
  const parsed = expenseActionSchema(cur.data.currency).safeParse({ ...body.expense, action: "add" });
  if (!parsed.success || parsed.data.action !== "add") {
    return fail(`invalid expense: ${parsed.success ? "not an add" : parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`, 400);
  }
  const e = parsed.data;
  const { data, error } = await supabaseAdmin.rpc("offline_expense_tx", {
    p_restaurant_id: rid,
    p_staff_id: staff.staffId,
    p_client_key: body.client_key,
    p_device_id: body.device_id,
    p_expense: { expense_date: e.expense_date, category_id: e.category_id, description: e.description, amount: e.amount, paid_from: e.paid_from },
    p_offline_at: offlineTime(body.created_offline_at),
    p_local_number: "EXPENSE",
  });
  if (error || !data) throw error ?? new Error("offline_expense_tx returned nothing");
  const r = data as { ok: boolean; error?: string; duplicate?: boolean; status?: string; review_code?: string; expense_id?: string | null };
  if (!r.ok) return fail(r.error === "key_used" ? "this key was used for something else" : "could not save the expense", 409);
  return NextResponse.json(
    {
      success: true,
      duplicate: !!r.duplicate,
      status: r.status,
      review_code: r.review_code ?? null,
      review_reason: r.status === "needs_review" ? "the expense category was removed; add this expense again by hand" : null,
      expense_id: r.expense_id ?? null,
    },
    { status: r.duplicate ? 200 : 201 },
  );
}

// ---------------------------------------------------------------- resolve

const storedSeat = (row: SubmissionRow): Seat | null => {
  const s = seatSchema.safeParse(row.detail?.seat);
  return s.success ? s.data : null;
};

async function resolve(rid: string, staff: Staff, body: z.infer<typeof resolveAction>) {
  const row = await loadSubmission(rid, body.client_key);
  if (row.error) throw row.error;
  if (!row.data) return fail("offline item not found", 404);
  const sub = row.data as SubmissionRow;
  if (sub.status !== "needs_review") return fail("this offline item was already dealt with", 409, { status: sub.status });
  const who = { staffId: staff.staffId, deviceId: sub.device_id };

  if (body.decision === "checked") {
    // B9b: never plain staff (owner/manager; expense = owner). checkedCapability is the one rule (lib/offline-review.ts).
    const need = checkedCapability(sub.kind);
    if (!can(staff.role, need)) return needsRole(need);
    if (sub.kind === "order" && !sub.order_id) return fail("no order was made for this yet; create it or discard it", 409);
    const up = await supabaseAdmin
      .from("offline_submissions")
      .update({ status: "resolved", resolved_at: new Date().toISOString(), resolved_by: staff.staffId })
      .eq("id", sub.id)
      .eq("status", "needs_review")
      .select("id");
    if (up.error) throw up.error;
    if (!up.data?.length) return fail("this offline item was already dealt with", 409);
    return NextResponse.json({ success: true, status: "resolved", order_id: sub.order_id, order_number: await orderNumberOf(sub.order_id) });
  }
  if (sub.kind !== "order") return fail("only an offline order can be created or discarded", 409);

  if (body.decision === "discard") {
    if (!can(staff.role, "cancel_order")) return fail("only an owner or manager can discard an offline order", 403);
    if (sub.order_id) return fail("an order was already made for this; use the Orders board to cancel it", 409);
    // Money was taken offline for this order: discarding would make it vanish. Create the order (it keeps its payments), then cancel/refund it on the Orders board.
    if ((sub.detail?.payments?.length ?? 0) > 0) return fail("money was taken for this offline order; create it so the payment is kept, then cancel or refund it on the Orders board", 409);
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

  if (!can(staff.role, "take_order")) return fail("not allowed", 403);
  if (sub.order_id) return fail("an order was already made for this", 409);
  const stored = offlineOrderSchema.safeParse(sub.detail?.order);
  if (!stored.success) return fail("the saved offline order is not readable; discard it and enter it again", 409);
  const order = stored.data as StaffOrderBody;
  const seat = storedSeat(sub);
  const payments = paymentSchema.array().safeParse(sub.detail?.payments ?? []);
  const paid = payments.success ? payments.data : [];
  if (paid.length > 0 && !can(staff.role, "take_payment")) return fail("not allowed", 403);

  if (body.decision === "add_to_table") return addToTable(rid, staff, body.client_key, order, seat, paid, who);

  // create (same table, re-seated if it was seated offline) or other_table (a free table staff chose).
  let pSeat: Record<string, unknown> | null = null;
  let toPrice: StaffOrderBody = order;
  if (body.decision === "other_table") {
    if (order.order_type !== "dine_in") return fail("only a table order can move to another table", 409);
    if (!body.table_id || !body.party_size) return fail("choose a table and the party size", 400);
    pSeat = { table_id: body.table_id, party_size: body.party_size, seat_key: seat?.seat_key ?? sub.seat_key ?? body.client_key, fresh: true };
    toPrice = { ...order, table_session_id: null };
  } else if (seat) {
    pSeat = { table_id: seat.table_id, party_size: seat.party_size, seat_key: seat.seat_key };
  }
  const built = await buildStaffOrder(rid, toPrice, { seatPending: !!pSeat });
  if (!built.ok) {
    if (built.kind === "lookup") return fail(built.error, 500);
    if (built.kind === "table") return fail(`the table is not open any more: choose another table or add to a table's bill`, 409, { code: "table_cleared" });
    return fail(`cannot create it: ${built.error}. Enter it again on the POS, then discard this one.`, 409);
  }
  const { data, error } = await supabaseAdmin.rpc("resolve_offline_v2_tx", {
    p_restaurant_id: rid,
    p_client_key: body.client_key,
    p_staff_id: staff.staffId,
    p_mode: body.decision,
    p_order: built.pOrder,
    p_items: built.pItems,
    p_seat: pSeat,
    p_add: null,
  });
  if (error || !data) throw error ?? new Error("resolve_offline_v2_tx returned nothing");
  const made = data as { ok: boolean; error?: string; order_id?: string; order_number?: string; total?: number };
  if (!made.ok) {
    if ((TABLE_CODES as readonly string[]).includes(made.error ?? ""))
      return fail(
        made.error === "table_taken" ? "that table is open now: add to its bill or choose another table" : "that table cannot be used: choose another table",
        409,
        { code: made.error },
      );
    return fail("this offline order was already dealt with", 409);
  }
  return afterResolve(rid, made.order_id!, made.order_number ?? null, Number(made.total), paid, who);
}

/** "Add to this table's bill": the running bill of the table that was taken (or a new bill on it). */
async function addToTable(
  rid: string,
  staff: Staff,
  clientKey: string,
  order: StaffOrderBody,
  seat: Seat | null,
  paid: Payment[],
  who: { staffId: string; deviceId: string | null },
) {
  if (order.order_type !== "dine_in") return fail("only a table order can be added to a table's bill", 409);
  const tableId = await tableOf(rid, seat, order.table_session_id ?? null);
  const session = tableId ? await openSessionOf(rid, tableId) : null;
  if (!session) return fail("that table is not open now: choose another table", 409, { code: "table_cleared" });

  for (let attempt = 0; attempt < 4; attempt++) {
    const ordersRes = await supabaseAdmin
      .from("orders")
      .select("id, status, payment_status, created_at")
      .eq("restaurant_id", rid)
      .eq("table_session_id", session);
    if (ordersRes.error) throw ordersRes.error;
    const target = pickAddTarget((ordersRes.data ?? []) as TableOrder[]);

    if (!target) {
      // No running bill on that table: the offline order becomes a new bill on the same table.
      const built = await buildStaffOrder(rid, { ...order, table_session_id: session });
      if (!built.ok) {
        if (built.kind === "lookup") return fail(built.error, 500);
        return fail(`cannot add it: ${built.error}`, 409);
      }
      const { data, error } = await supabaseAdmin.rpc("resolve_offline_v2_tx", {
        p_restaurant_id: rid,
        p_client_key: clientKey,
        p_staff_id: staff.staffId,
        p_mode: "create",
        p_order: built.pOrder,
        p_items: built.pItems,
        p_seat: null,
        p_add: null,
      });
      if (error || !data) throw error ?? new Error("resolve_offline_v2_tx returned nothing");
      const made = data as { ok: boolean; order_id?: string; order_number?: string; total?: number };
      if (!made.ok) return fail("this offline order was already dealt with", 409);
      return afterResolve(rid, made.order_id!, made.order_number ?? null, Number(made.total), paid, who);
    }

    const addition = await priceAddition(rid, target, order.items);
    if (!addition.ok) {
      if (addition.kind === "lookup") return fail(addition.error, 500);
      return fail(`cannot add the items: ${addition.error}`, 409);
    }
    const { data, error } = await supabaseAdmin.rpc("resolve_offline_v2_tx", {
      p_restaurant_id: rid,
      p_client_key: clientKey,
      p_staff_id: staff.staffId,
      p_mode: "add_to_table",
      p_order: null,
      p_items: addition.pItems,
      p_seat: null,
      p_add: { order_id: target, expected_subtotal: addition.expectedSubtotal, bill: addition.bill },
    });
    if (error || !data) throw error ?? new Error("resolve_offline_v2_tx returned nothing");
    const made = data as { ok: boolean; error?: string; order_id?: string; order_number?: string; event_id?: string };
    if (made.ok) return afterResolve(rid, made.order_id!, made.order_number ?? null, Number(addition.bill.total), paid, who);
    // The bill changed this moment (someone added items / paid): read it again.
    if (made.error === "changed" || made.error === "already_paid" || made.error === "order_closed") {
      await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 80)));
      continue;
    }
    if (made.error === "already_done") return fail("this offline order was already dealt with", 409);
    return fail(`cannot add to that bill: ${made.error ?? "failed"}`, 409);
  }
  return fail("that table's bill kept changing; try again", 409);
}

/** After an offline order was placed by staff: record the money taken offline by its keys. */
async function afterResolve(
  rid: string,
  orderId: string,
  orderNumber: string | null,
  total: number,
  paid: Payment[],
  who: { staffId: string; deviceId: string | null },
) {
  let results: PaymentResult[] = [];
  let shiftBlocked = false;
  let failed = false;
  try {
    ({ results, shiftBlocked } = await recordPayments(rid, orderId, paid, who));
  } catch (e) {
    console.error("offline-sync: payments after resolve failed", e);
    failed = true;
  }
  const notRecordedReason = shiftBlocked ? "no open shift" : failed ? "the payment could not be recorded" : notRecorded(results).length ? paymentReason(results) : null;
  if (notRecordedReason) {
    // The order exists but the money is not on it: the row goes back to review (code payment), never hidden.
    const up = await supabaseAdmin
      .from("offline_submissions")
      .update({ status: "needs_review", review_reason: notRecordedReason, review_code: "payment" })
      .eq("restaurant_id", rid)
      .eq("order_id", orderId)
      .eq("status", "resolved");
    if (up.error) console.error("offline-sync: could not reopen the review", up.error);
  }
  return NextResponse.json(
    {
      success: true,
      status: notRecordedReason ? "needs_review" : "resolved",
      order_id: orderId,
      order_number: orderNumber,
      total,
      payments: results,
      // Money taken offline that is NOT on the order yet: staff take it by hand on the order.
      payments_not_recorded: notRecordedReason,
    },
    { status: 201 },
  );
}
