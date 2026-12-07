"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  formatLocalNumber,
  isMine,
  memoryStore,
  outcomeFor,
  pendingCount,
  requestFor,
  staleKeys,
  syncQueue,
  unsent,
  type OfflineLine,
  type OfflineBill,
  type OfflineMethod,
  type OfflineOrderBody,
  type OfflineExpense,
  type OfflineExpenseEntry,
  type OfflineOrderEntry,
  type OfflinePayment,
  type OfflineShiftEntry,
  type QueueEntry,
  type QueueStore,
  type QueuedBy,
  type SendOutcome,
} from "@/lib/offline-queue";
import type { OfflineSnapshot } from "@/lib/offline-pricing";
import { deviceId as loadDeviceId, idbAvailable, idbQueue, idbReadStore, loadSnapshot, nextLocalCounter, saveSnapshot } from "@/lib/offline-idb";
import { canReadOffline, clearAllReads, dropForeignReads, saveRead, type ReadViewer } from "@/lib/offline-read-cache";
import type { StaffRole } from "@/lib/permissions";
import { localShiftState, localTableStates, type LocalShift, type LocalTableState } from "@/lib/offline-local";
import type { ReviewOption } from "@/lib/offline-review";

// P10: the offline brain of the dashboard, mounted once in the app shell.
//   - online: navigator.onLine AND the last request reached the server (a lying Wi-Fi counts
//     as offline); while offline a tiny probe checks every 10 s.
//   - the menu snapshot: loaded from IndexedDB at once, refreshed from the server every 5 minutes.
//   - the queue: offline orders/payments in IndexedDB; sent one by one (lib/offline-queue.ts
//     syncQueue) on load, when the network comes back and every 30 s while anything waits.
//   - needsLogin: the login ended (e.g. 12 hours passed offline). The queue stays; the banner
//     asks to log in again. Nothing is deleted.
//   - the service worker (public/sw.js) is registered here, production builds only.
//   - P10b: this device's id (IndexedDB) goes on every queued item; shift open/close and new
//     expenses are queued too; localShift / localTables = the server copy plus this device's
//     unsent changes (other devices do not see them until they are sent).

export type ReviewRow = {
  client_key: string;
  kind: "order" | "shift_open" | "shift_close" | "expense";
  local_number: string;
  review_reason: string | null;
  review_code: string | null;
  device: string | null;
  table: { id: string; number: string; open: boolean } | null;
  options: ReviewOption[];
  description: string | null;
  client_total: number;
  server_total: number | null;
  created_offline_at: string;
  order_id: string | null;
  order_number: string | null;
  order_type: string | null;
  lines: { name: string; sizeName: string | null; options: string[]; quantity: number }[];
  payments: { method: string; amount: number }[];
};

/** appendTo: the key of an unsent bill (same offline seating, no payment yet) that gets these items instead of a new bill. */
export type NewOfflineOrder = { where: string; order: OfflineOrderBody; lines: OfflineLine[]; bill: OfflineBill; appendTo?: string | null };
export type FreeTable = { id: string; number: string; seats: number };

type OfflineCtx = {
  restaurantId: string;
  /** P10c: the login; saved reports and bookings are only shown to this restaurant + login. */
  userId: string;
  role: StaffRole;
  online: boolean;
  snapshot: OfflineSnapshot | null;
  /** This restaurant's entries on the device, newest first. */
  entries: QueueEntry[];
  /** Unsent entries of every login on this device (the logout warning counts these). */
  unsentAll: number;
  pending: number;
  reviews: ReviewRow[];
  /** Free tables on the server (for "choose another table" in a review). */
  freeTables: FreeTable[];
  /** The shift as this device knows it (server copy + unsent opens/closes). */
  localShift: LocalShift;
  /** Tables opened on this device and not sent yet, by table id. */
  localTables: Map<string, LocalTableState>;
  needsLogin: boolean;
  syncing: boolean;
  blocked: string | null;
  reportNetwork: (reached: boolean) => void;
  enqueueOrder: (o: NewOfflineOrder) => Promise<OfflineOrderEntry>;
  addPayment: (entryKey: string, p: { method: OfflineMethod; amount: number; reference: string | null }) => Promise<QueueEntry | null>;
  enqueuePayment: (p: { orderId: string; orderNumber: string; method: OfflineMethod; amount: number; reference: string | null; key: string }) => Promise<void>;
  enqueueShift: (s: { action: "open" | "close"; amount: number; notes: string | null }) => Promise<OfflineShiftEntry>;
  enqueueExpense: (e: OfflineExpense) => Promise<OfflineExpenseEntry>;
  removeEntry: (key: string) => Promise<void>;
  syncNow: () => Promise<void>;
  refreshReviews: () => Promise<void>;
};

const Ctx = createContext<OfflineCtx | null>(null);

export function useOffline(): OfflineCtx | null {
  return useContext(Ctx);
}

const PROBE_MS = 10_000;
const SYNC_MS = 30_000;
const SNAPSHOT_MS = 5 * 60_000;
const REVIEW_MS = 2 * 60_000;

async function sendEntry(entry: QueueEntry): Promise<SendOutcome> {
  const { url, body } = requestFor(entry);
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { type: "offline" };
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return outcomeFor(entry, res.status, json);
}

function registerWorker() {
  if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
  const v = encodeURIComponent(process.env.NEXT_PUBLIC_APP_VERSION ?? "dev");
  navigator.serviceWorker
    // P10b: scope "/" so a new tab on "/" or "/dashboard" opens the saved POS offline. The P10 worker
    // (scope /dashboard/) is removed, so only one worker answers.
    .getRegistrations()
    .then((regs) => Promise.all(regs.filter((r) => new URL(r.scope).pathname === "/dashboard/").map((r) => r.unregister())))
    .catch(() => undefined)
    .then(() => navigator.serviceWorker.register(`/sw.js?v=${v}`, { scope: "/" }))
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => {
      // Save the scripts/styles this page already loaded, so the POS opens offline next time.
      const urls = performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .filter((u) => u.includes("/_next/static/"));
      reg.active?.postMessage({ type: "WARM", urls });
    })
    .catch((e) => console.warn("offline: service worker not registered", e));
}

let fallbackStore: QueueStore | null = null;
let devicePromise: Promise<string> | null = null;
/** This device's id; a memory id when IndexedDB is missing (then the queue is memory too). */
const getDeviceId = (): Promise<string> =>
  (devicePromise ??= idbAvailable() ? loadDeviceId().catch(() => crypto.randomUUID()) : Promise.resolve(crypto.randomUUID()));
/** IndexedDB when the browser has it; otherwise memory (lost on reload, so the banner still counts it). */
const getStore = (): QueueStore => (idbAvailable() ? idbQueue : (fallbackStore ??= memoryStore()));

const subscribeOnline = (cb: () => void) => {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
};

/** Logout: forget the saved POS page (it shows the staff name) and every saved report/booking list (P10c). The queue in IndexedDB stays. */
export function clearSavedPages() {
  if (idbAvailable()) void clearAllReads(idbReadStore).catch(() => undefined);
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_PAGES" });
  } catch {
    // no worker: nothing saved
  }
}

export function OfflineProvider({ restaurantId, userId, role, children }: { restaurantId: string; userId: string; role: StaffRole; children: React.ReactNode }) {
  const navOnline = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const [reached, setReached] = useState(true);
  const online = navOnline && reached;
  const [snapshot, setSnapshot] = useState<OfflineSnapshot | null>(null);
  const [all, setAll] = useState<QueueEntry[]>([]);
  const [reviews, setReviews] = useState<ReviewRow[]>([]);
  const [freeTables, setFreeTables] = useState<FreeTable[]>([]);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const running = useRef(false);
  // B9b: who queues an item, for display only (the server checks the login at sync time).
  const queuedBy = useMemo<QueuedBy>(() => ({ userId, username: null, role }), [userId, role]);

  const reload = useCallback(async () => {
    try {
      const list = await getStore().list();
      const stale = staleKeys(list);
      await Promise.all(stale.map((k) => getStore().remove(k)));
      setAll(list.filter((e) => !stale.includes(e.key)));
    } catch (e) {
      console.error("offline: could not read the queue", e);
    }
  }, []);

  const reportNetwork = useCallback((ok: boolean) => setReached(ok), []);

  const refreshReviews = useCallback(async () => {
    try {
      const res = await fetch("/api/staff/offline-sync", { cache: "no-store" });
      if (res.status === 401) return;
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setReviews(json.reviews as ReviewRow[]);
        setFreeTables((json.free_tables ?? []) as FreeTable[]);
      }
    } catch {
      setReached(false);
    }
  }, []);

  const refreshSnapshot = useCallback(async () => {
    try {
      const res = await fetch("/api/staff/offline-snapshot", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && json.snapshot?.restaurantId === restaurantId) {
        setSnapshot(json.snapshot);
        await saveSnapshot(json.snapshot).catch((e) => console.error("offline: could not save the menu copy", e));
      }
    } catch {
      setReached(false);
    }
  }, [restaurantId]);

  // P10c: the last copy of Reports (today) and Bookings (today on) for the read-only offline pages.
  // Stored without cost/profit (lib/offline-read-cache.ts); only what this role already sees online.
  const refreshReads = useCallback(async () => {
    if (!idbAvailable()) return;
    const viewer: ReadViewer = { restaurantId, userId, role };
    try {
      if (canReadOffline("reports", role)) {
        const res = await fetch("/api/staff/reports?range=today", { cache: "no-store" });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) await saveRead(idbReadStore, "reports", viewer, { report: json.report, currency: json.currency, timeZone: json.timeZone });
      }
      const res = await fetch("/api/staff/bookings-cache", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) await saveRead(idbReadStore, "bookings", viewer, { today: json.today, bookings: json.bookings });
      // Save the (empty) offline-view page for the service worker, so these pages open offline.
      await fetch("/dashboard/offline-view", { credentials: "same-origin", cache: "no-store" }).catch(() => undefined);
    } catch {
      // offline or a failed save: the older copy stays
    }
  }, [restaurantId, userId, role]);

  const syncNow = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setSyncing(true);
    const work = async () => {
      const r = await syncQueue(getStore(), restaurantId, sendEntry);
      if (r.stopped === "offline") setReached(false);
      setNeedsLogin(r.stopped === "login");
      setBlocked(r.blocked);
      if (r.synced + r.review + r.rejected > 0) {
        void refreshReviews();
        // Tables and the shift changed on the server: refresh this device's copy.
        void refreshSnapshot();
      }
    };
    try {
      // One tab at a time sends (the server would dedupe anyway).
      const locks = (navigator as Navigator & { locks?: LockManager }).locks;
      if (locks) await locks.request("pos-offline-sync", { ifAvailable: true }, async (lock) => (lock ? work() : undefined));
      else await work();
    } catch (e) {
      console.error("offline: sync failed", e);
    } finally {
      running.current = false;
      setSyncing(false);
      await reload();
    }
  }, [restaurantId, refreshReviews, refreshSnapshot, reload]);

  // Start: worker, saved menu, queue; the browser saying "online" again clears an old failure.
  useEffect(() => {
    registerWorker();
    const first = setTimeout(() => {
      void reload();
      if (idbAvailable()) void dropForeignReads(idbReadStore, { restaurantId, userId }).catch(() => undefined);
      if (idbAvailable()) void loadSnapshot(restaurantId).then((s) => s && setSnapshot((cur) => cur ?? s)).catch(() => undefined);
    }, 0);
    const up = () => setReached(true);
    window.addEventListener("online", up);
    return () => {
      clearTimeout(first);
      window.removeEventListener("online", up);
    };
  }, [restaurantId, userId, reload]);

  // Offline: probe now and then; the moment the server answers we are back.
  useEffect(() => {
    if (online) return;
    const t = setInterval(async () => {
      try {
        await fetch(`/manifest.webmanifest?probe=${Date.now()}`, { cache: "no-store" });
        setReached(true);
      } catch {
        // still offline
      }
    }, PROBE_MS);
    return () => clearInterval(t);
  }, [online]);

  // Online: send the queue, refresh the menu copy and the review list.
  useEffect(() => {
    if (!online) return;
    const first = setTimeout(() => {
      void syncNow();
      void refreshSnapshot();
      void refreshReviews();
      void refreshReads();
    }, 0);
    const s = setInterval(() => {
      void refreshSnapshot();
      void refreshReads();
    }, SNAPSHOT_MS);
    const r = setInterval(() => void refreshReviews(), REVIEW_MS);
    return () => {
      clearTimeout(first);
      clearInterval(s);
      clearInterval(r);
    };
  }, [online, syncNow, refreshSnapshot, refreshReviews, refreshReads]);

  const mine = useMemo(() => all.filter((e) => isMine(e, restaurantId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [all, restaurantId]);
  const pending = pendingCount(all, restaurantId);

  // Something waits and we are online: try again every 30 s.
  useEffect(() => {
    if (!online || pending === 0) return;
    const t = setInterval(() => void syncNow(), SYNC_MS);
    return () => clearInterval(t);
  }, [online, pending, syncNow]);

  const enqueueOrder = useCallback(
    async (o: NewOfflineOrder) => {
      const device = await getDeviceId();
      if (o.appendTo) {
        // More items for a table opened on this device: the same unsent bill, priced again by the caller.
        const cur = await getStore().get(o.appendTo);
        if (cur && cur.kind === "order" && cur.status === "pending" && cur.payments.length === 0) {
          const next: OfflineOrderEntry = { ...cur, order: o.order, lines: o.lines, bill: o.bill, where: o.where };
          await getStore().put(next);
          await reload();
          return next;
        }
      }
      const n = idbAvailable() ? await nextLocalCounter() : Date.now() % 10000;
      const entry: OfflineOrderEntry = {
        kind: "order",
        key: crypto.randomUUID(),
        restaurantId,
        deviceId: device,
        queuedBy,
        createdAt: new Date().toISOString(),
        status: "pending",
        attempts: 0,
        lastError: null,
        syncedAt: null,
        localNumber: formatLocalNumber(n),
        where: o.where,
        order: o.order,
        lines: o.lines,
        bill: o.bill,
        payments: [],
        serverOrderId: null,
        serverOrderNumber: null,
      };
      await getStore().put(entry);
      await reload();
      return entry;
    },
    [restaurantId, reload, queuedBy],
  );

  const addPayment = useCallback(
    async (entryKey: string, p: { method: OfflineMethod; amount: number; reference: string | null }) => {
      const entry = await getStore().get(entryKey);
      if (!entry || entry.kind !== "order") return null;
      const payment: OfflinePayment = { key: crypto.randomUUID(), at: new Date().toISOString(), ...p };
      const device = await getDeviceId();
      let next: QueueEntry;
      if (entry.status === "synced" && entry.serverOrderId) {
        // Already on the server: a normal keyed payment for that order.
        next = { ...entry, payments: [...entry.payments, payment] };
        await getStore().put({
          kind: "payment",
          key: payment.key,
          restaurantId,
          deviceId: device,
          queuedBy,
          createdAt: payment.at,
          status: "pending",
          attempts: 0,
          lastError: null,
          syncedAt: null,
          orderId: entry.serverOrderId,
          orderNumber: entry.serverOrderNumber ?? entry.localNumber,
          payment,
        });
      } else {
        // Still waiting (or held for review): goes with the order; the server dedupes by key.
        next = { ...entry, payments: [...entry.payments, payment], status: entry.status === "needs_review" ? "needs_review" : "pending" };
      }
      await getStore().put(next);
      await reload();
      return next;
    },
    [restaurantId, reload, queuedBy],
  );

  const enqueuePayment = useCallback(
    async (p: { orderId: string; orderNumber: string; method: OfflineMethod; amount: number; reference: string | null; key: string }) => {
      const at = new Date().toISOString();
      await getStore().put({
        kind: "payment",
        key: p.key,
        restaurantId,
        deviceId: await getDeviceId(),
        queuedBy,
        createdAt: at,
        status: "pending",
        attempts: 0,
        lastError: null,
        syncedAt: null,
        orderId: p.orderId,
        orderNumber: p.orderNumber,
        payment: { key: p.key, method: p.method, amount: p.amount, reference: p.reference, at },
      });
      await reload();
    },
    [restaurantId, reload, queuedBy],
  );

  const localShift = useMemo(() => localShiftState(snapshot?.shift ?? null, mine), [snapshot, mine]);
  const localTables = useMemo(() => localTableStates(mine), [mine]);

  const enqueueShift = useCallback(
    async (s: { action: "open" | "close"; amount: number; notes: string | null }) => {
      // A close names the shift it closes: the server's id, or this device's unsent open.
      const list = (await getStore().list()).filter((e) => isMine(e, restaurantId));
      const known = localShiftState(snapshot?.shift ?? null, list);
      const entry: OfflineShiftEntry = {
        kind: "shift",
        key: crypto.randomUUID(),
        restaurantId,
        deviceId: await getDeviceId(),
        queuedBy,
        createdAt: new Date().toISOString(),
        status: "pending",
        attempts: 0,
        lastError: null,
        syncedAt: null,
        action: s.action,
        amount: s.amount,
        notes: s.notes,
        shiftId: s.action === "close" ? known.shiftId : null,
        openKey: s.action === "close" ? known.openKey : null,
        serverShiftId: null,
      };
      await getStore().put(entry);
      await reload();
      return entry;
    },
    [restaurantId, snapshot, reload, queuedBy],
  );

  const enqueueExpense = useCallback(
    async (expense: OfflineExpense) => {
      const entry: OfflineExpenseEntry = {
        kind: "expense",
        key: crypto.randomUUID(),
        restaurantId,
        deviceId: await getDeviceId(),
        queuedBy,
        createdAt: new Date().toISOString(),
        status: "pending",
        attempts: 0,
        lastError: null,
        syncedAt: null,
        expense,
        serverExpenseId: null,
      };
      await getStore().put(entry);
      await reload();
      return entry;
    },
    [restaurantId, reload, queuedBy],
  );

  const removeEntry = useCallback(
    async (key: string) => {
      const e = await getStore().get(key);
      // Only refused entries can be removed by hand: pending money is never thrown away here.
      if (e && e.status === "rejected") await getStore().remove(key);
      await reload();
    },
    [reload],
  );

  const value: OfflineCtx = {
    restaurantId,
    userId,
    role,
    online,
    snapshot,
    entries: mine,
    unsentAll: unsent(all).length,
    pending,
    reviews,
    freeTables,
    localShift,
    localTables,
    needsLogin,
    syncing,
    blocked,
    reportNetwork,
    enqueueOrder,
    addPayment,
    enqueuePayment,
    enqueueShift,
    enqueueExpense,
    removeEntry,
    syncNow,
    refreshReviews,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
