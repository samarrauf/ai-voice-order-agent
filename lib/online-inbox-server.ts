import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import { pence } from "@/lib/order-pricing";
import { billForPricedAddition } from "@/lib/order-addition";
import { printKotAdditionHref, printKotHref } from "@/lib/print-links";
import { businessDayMinutes, reportPeriod } from "@/lib/reports";
import { unavailableItems, type InboxAction, type MenuAvailability, type SnapshotItem } from "@/lib/online-inbox";

// D2 server half: the inbox list and the Accept / Reject actions. The restaurant is ALWAYS the login
// session's (the caller passes it). Accept and Reject are single database functions (migration 0040):
// the website order is locked, the POS order made (or the running bill grown) and the row marked, all
// in one transaction. The money is the D1 snapshot; nothing is priced again except a running bill's
// own charges when items are added to it (the B4a2 rules, lib/order-addition.ts).

export type InboxOrder = {
  id: string;
  order_number: string;
  status: "pending_approval" | "accepted" | "rejected" | "expired";
  order_type: "dine_in" | "pickup" | "delivery";
  table_id: string | null;
  table_number: string | null;
  customer_name: string;
  customer_phone: string;
  delivery_address: string | null;
  delivery_area: string | null;
  notes: string | null;
  items: SnapshotItem[];
  subtotal: number;
  delivery_fee: number;
  service_charge_amount: number;
  tax_amount: number;
  rounding_amount: number;
  total: number;
  created_at: string;
  expires_at: string;
  approved_at: string | null;
  approved_by_name: string | null;
  rejected_at: string | null;
  rejected_by_name: string | null;
  rejected_reason: string | null;
  reject_note: string | null;
  order_id: string | null;
  pos_order_number: string | null;
  /** Pending only: items that are off, archived or gone from the menu now. */
  unavailable: string[];
};

export type InboxTable = {
  id: string;
  table_number: string;
  busy: boolean;
  /** Unpaid, still open orders on the table's running session (items can be added to these). */
  open_orders: { id: string; order_number: string; total: number }[];
};

export type Inbox = {
  restaurantName: string;
  currency: string;
  timeZone: string;
  enabled: boolean;
  pending: InboxOrder[];
  accepted: InboxOrder[];
  closed: InboxOrder[];
  tables: InboxTable[];
};

const ONLINE_SELECT = `id, order_number, status, order_type, table_id, table_number, customer_name, customer_phone,
  delivery_address, delivery_area, notes, items, subtotal, delivery_fee, service_charge_amount, tax_amount,
  rounding_amount, total, created_at, expires_at, approved_at, approved_by, rejected_at, rejected_by,
  rejected_reason, reject_note, order_id`;

type OnlineRow = Omit<InboxOrder, "approved_by_name" | "rejected_by_name" | "pos_order_number" | "unavailable" | "subtotal" | "delivery_fee" | "service_charge_amount" | "tax_amount" | "rounding_amount" | "total"> & {
  approved_by: string | null;
  rejected_by: string | null;
  subtotal: number | string;
  delivery_fee: number | string;
  service_charge_amount: number | string;
  tax_amount: number | string;
  rounding_amount: number | string;
  total: number | string;
};

/** Pending orders older than 60 minutes become 'expired' (0039). Fails soft: the list still loads. */
async function expire(rid: string) {
  const { error } = await supabaseAdmin.rpc("expire_online_orders", { p_restaurant_id: rid });
  if (error) console.error("online-inbox: expire failed", error);
}

/** For the nav badge: how many wait, and whether online ordering is on. */
export async function loadInboxSummary(rid: string): Promise<{ pending: number; enabled: boolean }> {
  await expire(rid);
  const [count, r] = await Promise.all([
    supabaseAdmin
      .from("online_orders")
      .select("id", { count: "exact", head: true })
      .eq("restaurant_id", rid)
      .eq("status", "pending_approval"),
    supabaseAdmin.from("restaurants").select("online_ordering_enabled").eq("id", rid).maybeSingle(),
  ]);
  if (count.error || r.error) throw count.error ?? r.error;
  return { pending: count.count ?? 0, enabled: !!r.data?.online_ordering_enabled };
}

export async function loadInbox(rid: string, now = new Date()): Promise<Inbox> {
  const [, rest] = await Promise.all([
    expire(rid),
    supabaseAdmin
      .from("restaurants")
      .select("name, currency, timezone, business_day_start, online_ordering_enabled")
      .eq("id", rid)
      .maybeSingle(),
  ]);
  if (rest.error || !rest.data) throw rest.error ?? new Error("restaurant not found");
  const r = rest.data as { name: string; currency: string; timezone: string; business_day_start: string | null; online_ordering_enabled: boolean };
  // "Today" = this business day (Settings > Reports day start), in the restaurant's time zone.
  const todayStart = reportPeriod({ range: "today" }, now, r.timezone || "Europe/London", businessDayMinutes(r.business_day_start)).start;

  const [pendingRes, doneRes] = await Promise.all([
    supabaseAdmin
      .from("online_orders")
      .select(ONLINE_SELECT)
      .eq("restaurant_id", rid)
      .eq("status", "pending_approval")
      .order("created_at", { ascending: true })
      .limit(200),
    supabaseAdmin
      .from("online_orders")
      .select(ONLINE_SELECT)
      .eq("restaurant_id", rid)
      .neq("status", "pending_approval")
      .gte("created_at", todayStart.toISOString())
      .order("created_at", { ascending: false })
      .limit(300),
  ]);
  if (pendingRes.error || doneRes.error) throw pendingRes.error ?? doneRes.error;
  const pendingRows = (pendingRes.data ?? []) as unknown as OnlineRow[];
  const doneRows = (doneRes.data ?? []) as unknown as OnlineRow[];

  const staffIds = [...new Set(doneRows.flatMap((o) => [o.approved_by, o.rejected_by]).filter((x): x is string => !!x))];
  const orderIds = [...new Set(doneRows.map((o) => o.order_id).filter((x): x is string => !!x))];
  const itemIds = [...new Set(pendingRows.flatMap((o) => (o.items ?? []).map((i) => i.menu_item_id)))];

  const [staffRes, ordersRes, menuRes, tablesRes, sessionsRes] = await Promise.all([
    staffIds.length
      ? supabaseAdmin.from("staff_accounts").select("id, username").eq("restaurant_id", rid).in("id", staffIds)
      : Promise.resolve({ data: [], error: null }),
    orderIds.length
      ? supabaseAdmin.from("orders").select("id, order_number").eq("restaurant_id", rid).in("id", orderIds)
      : Promise.resolve({ data: [], error: null }),
    itemIds.length
      ? supabaseAdmin.from("menu_items").select("id, is_available, archived_at").eq("restaurant_id", rid).in("id", itemIds)
      : Promise.resolve({ data: [], error: null }),
    supabaseAdmin
      .from("restaurant_tables")
      .select("id, table_number")
      .eq("restaurant_id", rid)
      .eq("is_active", true)
      .order("table_number"),
    supabaseAdmin
      .from("table_sessions")
      .select("id, table_id, orders ( id, order_number, total, status, payment_status, paid_amount )")
      .eq("restaurant_id", rid)
      .is("cleared_at", null),
  ]);
  const err = staffRes.error ?? ordersRes.error ?? menuRes.error ?? tablesRes.error ?? sessionsRes.error;
  if (err) throw err;

  const staffName = new Map(((staffRes.data ?? []) as { id: string; username: string }[]).map((s) => [s.id, s.username]));
  const posNumber = new Map(((ordersRes.data ?? []) as { id: string; order_number: string }[]).map((o) => [o.id, o.order_number]));
  const menu = (menuRes.data ?? []) as MenuAvailability[];

  type SessionRow = {
    table_id: string;
    orders: { id: string; order_number: string; total: number | string; status: string; payment_status: string; paid_amount: number | string }[] | null;
  };
  const sessionByTable = new Map(((sessionsRes.data ?? []) as unknown as SessionRow[]).map((s) => [s.table_id, s]));
  const tables: InboxTable[] = ((tablesRes.data ?? []) as { id: string; table_number: string }[]).map((t) => {
    const s = sessionByTable.get(t.id);
    return {
      id: t.id,
      table_number: t.table_number,
      busy: !!s,
      open_orders: (s?.orders ?? [])
        .filter((o) => !["cancelled", "completed", "merged"].includes(o.status) && o.payment_status === "unpaid" && Number(o.paid_amount) === 0)
        .map((o) => ({ id: o.id, order_number: o.order_number, total: Number(o.total) })),
    };
  });

  const shape = (o: OnlineRow, pending: boolean): InboxOrder => ({
    id: o.id,
    order_number: o.order_number,
    status: o.status,
    order_type: o.order_type,
    table_id: o.table_id,
    table_number: o.table_number,
    customer_name: o.customer_name,
    customer_phone: o.customer_phone,
    delivery_address: o.delivery_address,
    delivery_area: o.delivery_area,
    notes: o.notes,
    items: o.items ?? [],
    subtotal: Number(o.subtotal),
    delivery_fee: Number(o.delivery_fee),
    service_charge_amount: Number(o.service_charge_amount),
    tax_amount: Number(o.tax_amount),
    rounding_amount: Number(o.rounding_amount),
    total: Number(o.total),
    created_at: o.created_at,
    expires_at: o.expires_at,
    approved_at: o.approved_at,
    approved_by_name: o.approved_by ? (staffName.get(o.approved_by) ?? null) : null,
    rejected_at: o.rejected_at,
    rejected_by_name: o.rejected_by ? (staffName.get(o.rejected_by) ?? null) : null,
    rejected_reason: o.rejected_reason,
    reject_note: o.reject_note,
    order_id: o.order_id,
    pos_order_number: o.order_id ? (posNumber.get(o.order_id) ?? null) : null,
    unavailable: pending ? unavailableItems(o.items ?? [], menu) : [],
  });

  return {
    restaurantName: r.name,
    currency: r.currency,
    timeZone: r.timezone || "Europe/London",
    enabled: !!r.online_ordering_enabled,
    pending: pendingRows.map((o) => shape(o, true)),
    accepted: doneRows.filter((o) => o.status === "accepted").map((o) => shape(o, false)),
    closed: doneRows.filter((o) => o.status !== "accepted").map((o) => shape(o, false)),
    tables,
  };
}

export type ActionResult = { status: number; body: Record<string, unknown> };
const fail = (status: number, error: string, extra: Record<string, unknown> = {}): ActionResult => ({
  status,
  body: { success: false, error, ...extra },
});

const DB_ERRORS: Record<string, [number, string]> = {
  not_allowed: [403, "forbidden"],
  not_found: [404, "online order not found"],
  already_handled: [409, "this online order was already handled"],
  expired: [409, "this online order has expired"],
  table_gone: [409, "that table is not available"],
  table_busy: [409, "that table already has an open bill"],
  not_dine_in: [400, "only a dine-in order can be added to a table's bill"],
  order_not_found: [404, "order not found"],
  order_closed: [409, "that bill is already closed, cancelled or merged, or the table was cleared"],
  already_paid: [409, "a payment is already recorded on that bill"],
  bad_bill: [500, "could not work out the new bill"],
  bad_reason: [400, "invalid reason"],
  note_required: [400, "a note is required when the reason is 'other'"],
};

function dbFailure(r: Record<string, unknown>): ActionResult {
  const code = String(r.error ?? "");
  const [status, message] = DB_ERRORS[code] ?? [500, "could not save"];
  const extra: Record<string, unknown> = { code };
  if (r.status) extra.status = r.status;
  if (r.table_id) extra.table_id = r.table_id;
  return fail(status, message, extra);
}

const MAX_ATTEMPTS = 6;

export async function acceptOnlineOrder(rid: string, staffId: string, body: Extract<InboxAction, { action: "accept" }>): Promise<ActionResult> {
  const rowRes = await supabaseAdmin
    .from("online_orders")
    .select("id, status, order_type, items, order_id")
    .eq("id", body.id)
    .eq("restaurant_id", rid)
    .maybeSingle();
  if (rowRes.error) {
    console.error("online-inbox: lookup failed", rowRes.error);
    return fail(500, "database lookup failed");
  }
  const row = rowRes.data as { id: string; status: string; order_type: string; items: SnapshotItem[]; order_id: string | null } | null;
  // Another restaurant's order is simply not found.
  if (!row) return fail(404, "online order not found", { code: "not_found" });
  if (row.status !== "pending_approval") return fail(409, "this online order was already handled", { code: "already_handled", status: row.status });

  // Items switched off or archived since the customer ordered: staff must see it first.
  if (!body.acknowledge_unavailable) {
    const ids = [...new Set(row.items.map((i) => i.menu_item_id))];
    const menu = await supabaseAdmin.from("menu_items").select("id, is_available, archived_at").eq("restaurant_id", rid).in("id", ids);
    if (menu.error) {
      console.error("online-inbox: menu lookup failed", menu.error);
      return fail(500, "database lookup failed");
    }
    const missing = unavailableItems(row.items, (menu.data ?? []) as MenuAvailability[]);
    if (missing.length) return fail(409, "some items are not available now", { code: "items_unavailable", items: missing });
  }

  if (body.add_to_order_id && row.order_type !== "dine_in") return fail(400, DB_ERRORS.not_dine_in[1], { code: "not_dine_in" });
  const addedPence = row.items.reduce((n, i) => n + pence(i.line_total), 0);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let pAdd: Record<string, unknown> | null = null;
    if (body.add_to_order_id) {
      const b = await billForPricedAddition(rid, body.add_to_order_id, addedPence);
      if (!b.ok) {
        if (b.kind === "order") return fail(404, "order not found", { code: "order_not_found" });
        if (b.kind === "discount") return fail(409, `cannot add items: ${b.error}`, { code: "discount" });
        return fail(500, "database lookup failed");
      }
      pAdd = { order_id: body.add_to_order_id, expected_subtotal: b.expectedSubtotal, bill: b.bill };
    }
    const { data, error } = await supabaseAdmin.rpc("accept_online_order_tx", {
      p_restaurant_id: rid,
      p_staff_id: staffId,
      p_online_id: body.id,
      p_table_id: body.table_id ?? null,
      p_add: pAdd,
    });
    if (error || !data) {
      console.error("online-inbox: accept_online_order_tx failed (nothing was saved)", error);
      return fail(500, "could not accept the order");
    }
    const r = data as Record<string, unknown>;
    if (r.ok) {
      const orderId = String(r.order_id);
      const event = r.addition_event_id ? String(r.addition_event_id) : null;
      return {
        status: 201,
        body: {
          success: true,
          mode: r.mode,
          order_id: orderId,
          order_number: r.order_number,
          online_order_number: r.online_order_number,
          kot_href: event ? printKotAdditionHref(orderId, event) : printKotHref(orderId),
          kot_event_id: event,
        },
      };
    }
    if (r.error === "changed") {
      // Someone added to that bill at the same moment: read it again.
      await new Promise((res) => setTimeout(res, 40 + Math.floor(Math.random() * 80)));
      continue;
    }
    return dbFailure(r);
  }
  return fail(409, "the bill kept changing; try again", { code: "changed" });
}

export async function rejectOnlineOrder(rid: string, staffId: string, body: Extract<InboxAction, { action: "reject" }>): Promise<ActionResult> {
  const { data, error } = await supabaseAdmin.rpc("reject_online_order_tx", {
    p_restaurant_id: rid,
    p_staff_id: staffId,
    p_online_id: body.id,
    p_reason: body.reason,
    p_note: body.note,
  });
  if (error || !data) {
    console.error("online-inbox: reject_online_order_tx failed", error);
    return fail(500, "could not reject the order");
  }
  const r = data as Record<string, unknown>;
  if (!r.ok) return dbFailure(r);
  return { status: 200, body: { success: true, online_order_number: r.online_order_number } };
}
