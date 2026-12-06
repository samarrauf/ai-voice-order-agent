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

import { formatMoney } from "@/lib/money";

export type OfflineMethod = "cash" | "card" | "other";
export const OFFLINE_METHODS: readonly OfflineMethod[] = ["cash", "card", "other"];

export type OfflinePayment = { key: string; method: OfflineMethod; amount: number; reference: string | null; at: string };
export type OfflineLine = { name: string; sizeName: string | null; options: string[]; quantity: number; lineTotal: number };
export type OfflineBill = { subtotal: number; discount: number; service_charge: number; tax: number; rounding: number; total: number };
export type OfflineOrderBody = {
  order_type: "dine_in" | "takeaway";
  table_session_id: string | null;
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
  createdAt: string;
  status: EntryStatus;
  attempts: number;
  lastError: string | null;
  syncedAt: string | null;
};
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
export type QueueEntry = OfflineOrderEntry | OfflinePaymentEntry;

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
  | { type: "synced"; orderId?: string | null; orderNumber?: string | null }
  | { type: "needs_review"; reason: string; orderId?: string | null; orderNumber?: string | null }
  /** Refused for good (bad data, another restaurant's login, already paid...). This entry stops; the rest go on. */
  | { type: "rejected"; error: string }
  /** Server trouble or "open a shift first": stays pending, the rest go on. */
  | { type: "retry"; error: string; orderId?: string | null; orderNumber?: string | null }
  /** No network: the run stops; everything stays pending. */
  | { type: "offline" }
  /** Logged out (session ended while offline): the run stops; data stays; log in to send. */
  | { type: "login" };

export const SHIFT_BLOCKED = "Open a shift to send the offline payments.";

/** The request for one entry. */
export function requestFor(entry: QueueEntry): { url: string; body: Record<string, unknown> } {
  if (entry.kind === "payment") {
    return {
      url: "/api/staff/record-payment",
      body: {
        restaurant_id: entry.restaurantId,
        order_id: entry.orderId,
        method: entry.payment.method,
        amount: entry.payment.amount,
        reference: entry.payment.reference,
        idempotency_key: entry.payment.key,
      },
    };
  }
  return {
    url: "/api/staff/offline-sync",
    body: {
      action: "order",
      restaurant_id: entry.restaurantId,
      client_key: entry.key,
      local_number: entry.localNumber,
      created_offline_at: entry.createdAt,
      client_total: entry.bill.total,
      order: entry.order,
      lines: entry.lines,
      payments: entry.payments.map((p) => ({ key: p.key, method: p.method, amount: p.amount, reference: p.reference })),
    },
  };
}

type Json = Record<string, unknown> | null;
const text = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);

/** What the server's answer means for this entry. */
export function outcomeFor(entry: QueueEntry, status: number, json: Json): SendOutcome {
  const error = text(json?.error, `server answered ${status}`);
  if (status === 401) return { type: "login" };
  if (status === 403 && /password_change_required/.test(error)) return { type: "login" };
  if (status === 403) return { type: "rejected", error: "Saved under another restaurant's login; log in to that restaurant to send it." };
  const orderId = typeof json?.order_id === "string" ? json.order_id : null;
  const orderNumber = typeof json?.order_number === "string" ? json.order_number : null;
  if (status === 409 && json?.code === "shift_required") return { type: "retry", error: SHIFT_BLOCKED, orderId, orderNumber };
  if (status >= 500 || status === 0) return { type: "retry", error };
  if (status >= 200 && status < 300 && json?.success) {
    if (entry.kind === "payment") return { type: "synced" };
    const s = json.status;
    if (s === "synced" || s === "resolved") return { type: "synced", orderId, orderNumber };
    if (s === "needs_review") return { type: "needs_review", reason: text(json.review_reason, "needs review"), orderId, orderNumber };
    if (s === "discarded") return { type: "rejected", error: "This offline order was discarded by a manager." };
    return { type: "retry", error: "unexpected answer from the server" };
  }
  return { type: "rejected", error };
}

export type SyncResult = {
  synced: number;
  review: number;
  rejected: number;
  retry: number;
  stopped: null | "offline" | "login";
  /** Why some entries wait (e.g. no open shift). */
  blocked: string | null;
};

const byAge = (a: QueueEntry, b: QueueEntry) => a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key);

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
  const result: SyncResult = { synced: 0, review: 0, rejected: 0, retry: 0, stopped: null, blocked: null };
  const queue = unsent(await store.list())
    .filter((e) => isMine(e, restaurantId))
    .sort(byAge);
  for (const sent of queue) {
    let outcome: SendOutcome;
    try {
      outcome = await send(sent);
    } catch (e) {
      outcome = { type: "retry", error: e instanceof Error ? e.message : "send failed" };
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
    switch (outcome.type) {
      case "synced":
        // A payment added during the send goes out next run (same key: the server dedupes).
        next.status = changedMeanwhile ? "pending" : "synced";
        next.lastError = null;
        next.syncedAt = now().toISOString();
        result.synced++;
        break;
      case "needs_review":
        next.status = "needs_review";
        next.lastError = outcome.reason;
        next.syncedAt = now().toISOString();
        result.review++;
        break;
      case "rejected":
        next.status = "rejected";
        next.lastError = outcome.error;
        result.rejected++;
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
