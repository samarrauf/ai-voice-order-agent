// P10 offline POS: the device-side queue, as plain data + pure functions (no React, no
// IndexedDB, no fetch). The browser wires it to IndexedDB (lib/offline-idb.ts) and fetch;
// tests use memoryStore() and a fake send.
//
// Rules this file enforces:
//   - Every entry has its own idempotency key (`key`). An order entry's key is the server's
//     offline_submissions.client_key; every payment has its own key for record_payment_tx.
//     Sending the same entry twice never makes a second order or payment.
//   - Entries go to the server ONE BY ONE, oldest first. One entry failing (rejected, server
//     trouble) never stops the others. Only "no network" or "logged out" stops the run, and the
//     data stays on the device.
//   - The server decides. A provisional bill worked out offline is only shown and compared.
//   - Only what staff already see on the POS is stored: item names, quantities, the bill,
//     payments. Never cost or profit (toQueueLines/toQueueBill copy named fields only).
//   - P10b: every entry carries this device's random id (deviceId), and the queue also holds
//     shift open/close and new expenses. Sending ORDER (orderForSync): within each shift, the
//     shift open first, then orders and payments, then expenses, the shift close last. A shift
//     close (and anything after a shift open that has not gone yet) waits until what came before
//     it has been sent, so expected cash is worked out with every queued payment and expense in.

//   - B9b: every entry says who queued it (queuedBy: user id, name, role) for DISPLAY only; it is
//     never sent. The server checks the CURRENT login's role. If that login may not send an entry
//     (403 code needs_role), the entry is kept pending with needsRole set ("Manager login chahiye"),
//     the others keep going, and it is tried again on every run (it goes once a login with that
//     role is on this device). It is never rejected or deleted for that reason.

import { formatMoney } from "@/lib/money";
import { ROLE_LABELS, isStaffRole, type StaffRole } from "@/lib/permissions";

export type OfflineMethod = "cash" | "card" | "other";
export const OFFLINE_METHODS: readonly OfflineMethod[] = ["cash", "card", "other"];

export type OfflinePayment = { key: string; method: OfflineMethod; amount: number; reference: string | null; at: string };
export type OfflineLine = { name: string; sizeName: string | null; options: string[]; quantity: number; lineTotal: number };
export type OfflineBill = { subtotal: number; discount: number; service_charge: number; tax: number; rounding: number; total: number };
/** A table seated on this device while offline (no server session yet). seat_key = this one seating. */
export type OfflineSeat = { table_id: string; table_number: string; party_size: number; seat_key: string };
export type OfflineOrderBody = {
  order_type: "dine_in" | "takeaway";
  table_session_id: string | null;
  /** P10b: set when the table was seated offline (then table_session_id is null). */
  seat?: OfflineSeat | null;
  customer_name: string | null;
  customer_phone: string | null;
  discount: { type: "none" | "percent" | "fixed"; value: number; reason: string | null };
  notes: string | null;
  items: { menu_item_id: string; size_name: string | null; quantity: number; options: string[] }[];
};

/** pending = waits to be sent; synced = the server has it; needs_review = staff must decide (server list); rejected = the server refused it for good. */
export type EntryStatus = "pending" | "synced" | "needs_review" | "rejected";

type EntryBase = {
  key: string;
  restaurantId: string;
  /** P10b: the device that queued it (random, kept in IndexedDB). Older entries may not have one. */
  deviceId?: string;
  createdAt: string;
  status: EntryStatus;
  attempts: number;
  lastError: string | null;
  syncedAt: string | null;
  /** B9b: who queued it, for display only (never sent; the server checks the current login). Older entries may not have one. */
  queuedBy?: QueuedBy;
  /** B9b: the current login may not send this; it waits for a login with this role. */
  needsRole?: StaffRole;
};
export type QueuedBy = { userId: string; username: string | null; role: StaffRole };
export type OfflineOrderEntry = EntryBase & {
  kind: "order";
  /** OFF-0001: the number on the provisional receipt until the real order number comes back. */
  localNumber: string;
  /** "Table 4" or "Takeaway". */
  where: string;
  order: OfflineOrderBody;
  lines: OfflineLine[];
  bill: OfflineBill;
  payments: OfflinePayment[];
  serverOrderId: string | null;
  serverOrderNumber: string | null;
};
/** A payment for an order the server already has (taken while the internet was down). */
export type OfflinePaymentEntry = EntryBase & { kind: "payment"; orderId: string; orderNumber: string; payment: OfflinePayment };
/**
 * P10b: shift open/close taken offline. A close names the shift it closes: shiftId (known from the
 * server) or openKey (the key of a shift open still in this queue).
 */
export type OfflineShiftEntry = EntryBase & {
  kind: "shift";
  action: "open" | "close";
  /** open: the opening float; close: the counted cash. */
  amount: number;
  notes: string | null;
  shiftId: string | null;
  openKey: string | null;
  /** What the server answered (the shift id; at close the expected cash and the difference). */
  serverShiftId: string | null;
  expectedCash?: number | null;
  difference?: number | null;
};
/** P10b: a new expense taken offline (add only; changes and voids need the internet). */
export type OfflineExpense = {
  expense_date: string;
  category_id: string;
  category_name: string;
  description: string;
  amount: number;
  paid_from: "drawer_cash" | "bank" | "other";
};
export type OfflineExpenseEntry = EntryBase & { kind: "expense"; expense: OfflineExpense; serverExpenseId: string | null };
export type QueueEntry = OfflineOrderEntry | OfflinePaymentEntry | OfflineShiftEntry | OfflineExpenseEntry;

export interface QueueStore {
  list(): Promise<QueueEntry[]>;
  get(key: string): Promise<QueueEntry | undefined>;
  put(entry: QueueEntry): Promise<void>;
  remove(key: string): Promise<void>;
}

/** In-memory store (tests, and a fallback when IndexedDB is missing). */
export function memoryStore(initial: QueueEntry[] = []): QueueStore {
  const map = new Map(initial.map((e) => [e.key, structuredClone(e)]));
  return {
    list: async () => [...map.values()].map((e) => structuredClone(e)),
    get: async (key) => (map.has(key) ? structuredClone(map.get(key)!) : undefined),
    put: async (e) => void map.set(e.key, structuredClone(e)),
    remove: async (key) => void map.delete(key),
  };
}

export const formatLocalNumber = (n: number) => `OFF-${String(Math.max(1, Math.trunc(n))).padStart(4, "0")}`;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Only the named, display-only fields of a priced line. Anything else (cost, profit...) is dropped. */
export function toQueueLines(lines: readonly OfflineLine[]): OfflineLine[] {
  return lines.map((l) => ({
    name: String(l.name),
    sizeName: l.sizeName ?? null,
    options: [...(l.options ?? [])].map(String),
    quantity: Number(l.quantity),
    lineTotal: round2(Number(l.lineTotal)),
  }));
}
export function toQueueBill(b: OfflineBill): OfflineBill {
  return {
    subtotal: round2(b.subtotal),
    discount: round2(b.discount),
    service_charge: round2(b.service_charge),
    tax: round2(b.tax),
    rounding: round2(b.rounding),
    total: round2(b.total),
  };
}

export const paidOf = (e: OfflineOrderEntry) => round2(e.payments.reduce((s, p) => s + p.amount, 0));
export const balanceOf = (e: OfflineOrderEntry) => round2(Math.max(0, e.bill.total - paidOf(e)));

export const isMine = (e: QueueEntry, restaurantId: string) => e.restaurantId === restaurantId;
/** Entries that still have to reach the server. */
export const unsent = (entries: readonly QueueEntry[]) => entries.filter((e) => e.status === "pending");
export const pendingCount = (entries: readonly QueueEntry[], restaurantId: string) =>
  unsent(entries).filter((e) => isMine(e, restaurantId)).length;

// ---------------------------------------------------------------- sending

export type SendOutcome =
  | { type: "synced"; orderId?: string | null; orderNumber?: string | null; shiftId?: string | null; expenseId?: string | null; expectedCash?: number | null; difference?: number | null }
  | { type: "needs_review"; reason: string; orderId?: string | null; orderNumber?: string | null; shiftId?: string | null }
  /** Refused for good (bad data, another restaurant's login, already paid...). This entry stops; the rest go on. */
  | { type: "rejected"; error: string }
  /** B9b: this login's role may not send it. Kept pending (marked), the rest go on, tried again later. */
  | { type: "needs_role"; role: StaffRole; error: string }
  /** Server trouble or "open a shift first": stays pending, the rest go on. */
  | { type: "retry"; error: string; orderId?: string | null; orderNumber?: string | null }
  /** No network: the run stops; everything stays pending. */
  | { type: "offline" }
  /** Logged out (session ended while offline): the run stops; data stays; log in to send. */
  | { type: "login" };

export const SHIFT_BLOCKED = "Open a shift to send the offline payments.";
/** An entry that waits for an earlier one (a shift close waits for the payments before it). */
export const WAITING = "Waiting for earlier offline items to be sent first.";

/** The request for one entry. Everything goes to /api/staff/offline-sync with the device id. */
export function requestFor(entry: QueueEntry): { url: string; body: Record<string, unknown> } {
  const base = { restaurant_id: entry.restaurantId, client_key: entry.key, device_id: entry.deviceId ?? null, created_offline_at: entry.createdAt };
  const url = "/api/staff/offline-sync";
  switch (entry.kind) {
    case "payment":
      return {
        url,
        body: {
          ...base,
          action: "payment",
          order_id: entry.orderId,
          payment: { key: entry.payment.key, method: entry.payment.method, amount: entry.payment.amount, reference: entry.payment.reference },
        },
      };
    case "shift":
      return {
        url,
        body: { ...base, action: "shift", shift_action: entry.action, amount: entry.amount, notes: entry.notes, shift_id: entry.shiftId, open_key: entry.openKey },
      };
    case "expense":
      return { url, body: { ...base, action: "expense", expense: { ...entry.expense, category_name: undefined } } };
    case "order": {
      const { seat, ...order } = entry.order;
      return {
        url,
        body: {
          ...base,
          action: "order",
          local_number: entry.localNumber,
          client_total: entry.bill.total,
          order,
          seat: seat ?? null,
          lines: entry.lines,
          payments: entry.payments.map((p) => ({ key: p.key, method: p.method, amount: p.amount, reference: p.reference })),
        },
      };
    }
  }
}

type Json = Record<string, unknown> | null;
const text = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);

/** What the server's answer means for this entry. */
export function outcomeFor(entry: QueueEntry, status: number, json: Json): SendOutcome {
  const error = text(json?.error, `server answered ${status}`);
  if (status === 401) return { type: "login" };
  if (status === 403 && /password_change_required/.test(error)) return { type: "login" };
  if (status === 403 && json?.code === "needs_role") {
    const role: StaffRole = isStaffRole(json.need_role) && json.need_role !== "staff" ? json.need_role : "manager";
    return { type: "needs_role", role, error: needsRoleText(role) };
  }
  if (status === 403) return { type: "rejected", error: "Saved under another restaurant's login; log in to that restaurant to send it." };
  const orderId = typeof json?.order_id === "string" ? json.order_id : null;
  const orderNumber = typeof json?.order_number === "string" ? json.order_number : null;
  const shiftId = typeof json?.shift_id === "string" ? json.shift_id : null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  if (status === 409 && json?.code === "shift_required") return { type: "retry", error: SHIFT_BLOCKED, orderId, orderNumber };
  if (status >= 500 || status === 0) return { type: "retry", error };
  if (status === 409 && json?.code === "wait") return { type: "retry", error: WAITING };
  if (status >= 200 && status < 300 && json?.success) {
    if (entry.kind === "payment" && json.status === undefined) return { type: "synced" };
    const s = json.status;
    if (s === "synced" || s === "resolved")
      return {
        type: "synced",
        orderId,
        orderNumber,
        shiftId,
        expenseId: typeof json.expense_id === "string" ? json.expense_id : null,
        expectedCash: num(json.expected_cash),
        difference: num(json.difference),
      };
    if (s === "needs_review") return { type: "needs_review", reason: text(json.review_reason, "needs review"), orderId, orderNumber, shiftId };
    if (s === "discarded") return { type: "rejected", error: "This offline order was discarded by a manager." };
    return { type: "retry", error: "unexpected answer from the server" };
  }
  return { type: "rejected", error };
}

/** "Manager login chahiye" / "Owner login chahiye". */
export const needsRoleText = (role: StaffRole) => `${ROLE_LABELS[role]} login chahiye`;

/** B9b: this restaurant's entries waiting for a login with a higher role (the POS card lists them). */
export const needsRoleEntries = (entries: readonly QueueEntry[], restaurantId: string) =>
  entries.filter((e) => isMine(e, restaurantId) && e.status === "pending" && e.needsRole);

export type SyncResult = {
  synced: number;
  review: number;
  rejected: number;
  retry: number;
  /** B9b: entries kept for a login with a higher role. */
  needsRole: number;
  stopped: null | "offline" | "login";
  /** Why some entries wait (e.g. no open shift). */
  blocked: string | null;
};

const byAge = (a: QueueEntry, b: QueueEntry) => a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key);

/** Rank inside one shift: open, then orders/payments, then expenses, then the close. */
function rankOf(e: QueueEntry): number {
  if (e.kind === "shift") return e.action === "open" ? 0 : 3;
  if (e.kind === "expense") return 2;
  return 1;
}

/**
 * The order entries go to the server. The queue is cut into shifts at each shift close (by time);
 * inside a shift: the open first, then orders and payments, then expenses, the close last; equal
 * rank by time. So a close always comes after everything taken before it.
 */
export function orderForSync(entries: readonly QueueEntry[]): QueueEntry[] {
  const sorted = [...entries].sort(byAge);
  const out: QueueEntry[] = [];
  let segment: QueueEntry[] = [];
  const flush = () => {
    out.push(...segment.sort((a, b) => rankOf(a) - rankOf(b) || byAge(a, b)));
    segment = [];
  };
  for (const e of sorted) {
    segment.push(e);
    if (e.kind === "shift" && e.action === "close") flush();
  }
  flush();
  return out;
}

/** Must this entry wait? A close waits for everything before it; anything waits for an unsent shift open/close before it. */
export function mustWait(entry: QueueEntry, before: readonly QueueEntry[], stillPending: (key: string) => boolean): boolean {
  const isClose = entry.kind === "shift" && entry.action === "close";
  return before.some((b) => stillPending(b.key) && (isClose || b.kind === "shift"));
}

/**
 * Sends this restaurant's pending entries one by one, oldest first. `send` never throws
 * for network trouble: it returns { type: "offline" }. An unexpected throw counts as retry.
 */
export async function syncQueue(
  store: QueueStore,
  restaurantId: string,
  send: (entry: QueueEntry) => Promise<SendOutcome>,
  now: () => Date = () => new Date(),
): Promise<SyncResult> {
  const result: SyncResult = { synced: 0, review: 0, rejected: 0, retry: 0, needsRole: 0, stopped: null, blocked: null };
  const queue = orderForSync(unsent(await store.list()).filter((e) => isMine(e, restaurantId)));
  const pendingKeys = new Set(queue.map((e) => e.key));
  for (let i = 0; i < queue.length; i++) {
    const sent = queue[i];
    let outcome: SendOutcome;
    if (mustWait(sent, queue.slice(0, i), (k) => pendingKeys.has(k))) {
      // Not sent this run: an earlier shift open/close (or, for a close, anything earlier) still waits.
      outcome = { type: "retry", error: WAITING };
    } else {
      try {
        outcome = await send(sent);
      } catch (e) {
        outcome = { type: "retry", error: e instanceof Error ? e.message : "send failed" };
      }
    }
    if (outcome.type === "offline" || outcome.type === "login") {
      result.stopped = outcome.type;
      break;
    }
    // Read the entry again: staff may have added a payment while it was being sent.
    const latest = await store.get(sent.key);
    if (!latest) continue;
    const changedMeanwhile =
      latest.kind === "order" && sent.kind === "order" && latest.payments.length !== sent.payments.length;
    const next: QueueEntry = { ...latest, attempts: latest.attempts + 1 };
    if (next.kind === "order" && "orderId" in outcome && outcome.orderId) {
      next.serverOrderId = outcome.orderId;
      next.serverOrderNumber = outcome.orderNumber ?? next.serverOrderNumber;
    }
    if (next.kind === "shift" && "shiftId" in outcome && outcome.shiftId) next.serverShiftId = outcome.shiftId;
    if (next.kind === "shift" && outcome.type === "synced" && next.action === "close") {
      next.expectedCash = outcome.expectedCash ?? null;
      next.difference = outcome.difference ?? null;
    }
    if (next.kind === "expense" && outcome.type === "synced" && outcome.expenseId) next.serverExpenseId = outcome.expenseId;
    if (outcome.type !== "needs_role" && outcome.type !== "retry") delete next.needsRole;
    switch (outcome.type) {
      case "needs_role":
        // Kept on the device, still pending (so a later shift close still waits for it); never rejected.
        next.status = "pending";
        next.needsRole = outcome.role;
        next.lastError = outcome.error;
        result.needsRole++;
        break;
      case "synced":
        // A payment added during the send goes out next run (same key: the server dedupes).
        next.status = changedMeanwhile ? "pending" : "synced";
        next.lastError = null;
        next.syncedAt = now().toISOString();
        result.synced++;
        if (next.status !== "pending") pendingKeys.delete(sent.key);
        break;
      case "needs_review":
        next.status = "needs_review";
        next.lastError = outcome.reason;
        next.syncedAt = now().toISOString();
        result.review++;
        pendingKeys.delete(sent.key);
        break;
      case "rejected":
        next.status = "rejected";
        next.lastError = outcome.error;
        result.rejected++;
        pendingKeys.delete(sent.key);
        break;
      case "retry":
        next.status = "pending";
        next.lastError = outcome.error;
        if (outcome.error === SHIFT_BLOCKED) result.blocked = SHIFT_BLOCKED;
        result.retry++;
        break;
    }
    await store.put(next);
  }
  return result;
}

/** Keys safe to forget: sent or reviewed more than a day ago; refused ones after a week. Pending: never. */
export function staleKeys(entries: readonly QueueEntry[], now: Date = new Date()): string[] {
  const DAY = 24 * 60 * 60 * 1000;
  return entries
    .filter((e) => {
      const at = Date.parse(e.syncedAt ?? e.createdAt);
      if (!Number.isFinite(at)) return false;
      if (e.status === "synced" || e.status === "needs_review") return now.getTime() - at > DAY;
      if (e.status === "rejected") return now.getTime() - at > 7 * DAY;
      return false;
    })
    .map((e) => e.key);
}

// ---------------------------------------------------------------- banner

export type BannerInput = {
  online: boolean;
  /** Unsent entries of this restaurant. */
  pending: number;
  /** Offline orders the server holds for review. */
  review: number;
  /** Refused entries still on this device. */
  rejected: number;
  needsLogin: boolean;
  syncing: boolean;
  blocked: string | null;
};
export type Banner = { tone: "offline" | "warning" | "info"; text: string; action?: { label: string; href: string } } | null;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function bannerFor(i: BannerInput): Banner {
  const pending = i.pending > 0 ? ` · ${i.pending} pending` : "";
  if (!i.online) return { tone: "offline", text: `Offline · new orders are saved on this device${pending}` };
  if (i.pending > 0 && i.needsLogin)
    return { tone: "warning", text: `${i.pending} pending · log in again to send them`, action: { label: "Log in", href: "/dashboard/login" } };
  if (i.pending > 0 && i.syncing) return { tone: "info", text: `Sending ${i.pending} pending…` };
  if (i.pending > 0 && i.blocked) return { tone: "warning", text: `${i.pending} pending · ${i.blocked}`, action: { label: "Shifts", href: "/dashboard/shifts" } };
  if (i.pending > 0) return { tone: "info", text: `${i.pending} pending · will be sent shortly` };
  if (i.review > 0)
    return {
      tone: "warning",
      text: `${plural(i.review, "offline order needs", "offline orders need")} review`,
      action: { label: "Review", href: "/dashboard/pos#offline-review" },
    };
  if (i.rejected > 0)
    return { tone: "warning", text: `${plural(i.rejected, "offline item was", "offline items were")} refused`, action: { label: "See", href: "/dashboard/pos#offline-review" } };
  return null;
}

// ---------------------------------------------------------------- 80mm text receipt

export const RECEIPT_WIDTH = 42; // characters on an 80mm paper roll

function row(left: string, right: string, width = RECEIPT_WIDTH): string {
  const room = Math.max(1, width - right.length - 1);
  const l = left.length > room ? `${left.slice(0, room - 1)}…` : left;
  return `${l.padEnd(room)} ${right}`;
}
const center = (s: string, width = RECEIPT_WIDTH) => {
  const t = s.slice(0, width);
  return " ".repeat(Math.floor((width - t.length) / 2)) + t;
};

/** A plain-text provisional receipt from the queued data only (no server). */
export function offlineReceiptText(entry: OfflineOrderEntry, restaurantName: string, currency: string, timeZone?: string): string {
  const money = (n: number) => formatMoney(n, currency);
  const rule = "-".repeat(RECEIPT_WIDTH);
  let when = entry.createdAt;
  try {
    when = new Date(entry.createdAt).toLocaleString("en-GB", { timeZone, dateStyle: "short", timeStyle: "short" });
  } catch {
    // keep the ISO time
  }
  const out: string[] = [
    center(restaurantName || "Receipt"),
    center("PROVISIONAL RECEIPT (OFFLINE)"),
    rule,
    row(`Order ${entry.localNumber}`, entry.where),
    row("Time", when),
    rule,
  ];
  for (const l of entry.lines) {
    const name = `${l.quantity} x ${l.name}${l.sizeName ? ` (${l.sizeName})` : ""}`;
    out.push(row(name, money(l.lineTotal)));
    for (const o of l.options) out.push(`   + ${o}`.slice(0, RECEIPT_WIDTH));
  }
  out.push(rule, row("Subtotal", money(entry.bill.subtotal)));
  if (entry.bill.discount) out.push(row("Discount", `-${money(entry.bill.discount)}`));
  if (entry.bill.service_charge) out.push(row("Service charge", money(entry.bill.service_charge)));
  if (entry.bill.tax) out.push(row("Tax", money(entry.bill.tax)));
  if (entry.bill.rounding) out.push(row("Rounding", money(entry.bill.rounding)));
  out.push(row("TOTAL", money(entry.bill.total)));
  for (const p of entry.payments) out.push(row(`Paid (${p.method})`, money(p.amount)));
  if (entry.payments.length) out.push(row("Balance", money(balanceOf(entry))));
  out.push(rule, center("Final bill will be printed"), center("when the internet is back."));
  if (entry.serverOrderNumber) out.push(center(`Order number: ${entry.serverOrderNumber}`));
  return out.join("\n");
}
