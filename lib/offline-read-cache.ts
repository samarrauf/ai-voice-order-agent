// P10c: the last copy of the READ-ONLY pages (Reports, Bookings) kept in the browser, so they can
// be looked at offline. Pure logic only (no browser API): lib/offline-idb.ts supplies the real
// store, tests use a memory store.
//
// Rules:
//   - one entry per kind AND restaurant AND login (the key holds both ids), so another restaurant or
//     another user on the same device never sees it;
//   - only what that role already sees online (a manager's report has no cost/profit); cost and
//     profit are stripped for EVERYONE, owner included: offline those parts say "Internet chahiye";
//   - cleared on logout, and an entry whose restaurant, login or role no longer matches is ignored.
// The menu is not stored here: it reuses the POS menu snapshot (lib/offline-pricing.ts), which has no cost.

import { can, type StaffRole } from "@/lib/permissions";
import type { Report } from "@/lib/reports";
import { unsent, type QueueEntry } from "@/lib/offline-queue";

export const READ_CACHE_VERSION = 1;
export const READ_CACHE_PREFIX = "readcache:";
export const NEEDS_INTERNET = "Internet chahiye";

export type ReadKind = "reports" | "bookings";

/** A booking row as the Bookings page shows it (same fields as the board; read-only here). */
export type CachedBooking = {
  id: string;
  reference: string;
  date: string;
  time: string;
  name: string;
  phone: string | null;
  party_size: number;
  table_number: string | null;
  menu_preferences: string | null;
  status: string;
};

export type ReportsCache = { report: Report; currency: string; timeZone: string };
export type BookingsCache = { today: string; bookings: CachedBooking[] };
export type ReadData = { reports: ReportsCache; bookings: BookingsCache };

export type ReadEntry<K extends ReadKind = ReadKind> = {
  version: typeof READ_CACHE_VERSION;
  kind: K;
  restaurantId: string;
  userId: string;
  role: StaffRole;
  savedAt: string;
  data: ReadData[K];
};

/** Who is looking: the entry must belong to exactly this restaurant, login and role. */
export type ReadViewer = { restaurantId: string; userId: string; role: StaffRole };

/** What a role may see offline (the same capability as the online page). */
export function canReadOffline(kind: ReadKind | "menu", role: StaffRole): boolean {
  if (kind === "reports") return can(role, "view_reports");
  if (kind === "menu") return can(role, "menu_edit");
  return true; // Bookings: every staff login sees it online
}

export const readCacheKey = (kind: ReadKind, restaurantId: string, userId: string) => `${READ_CACHE_PREFIX}${kind}:${restaurantId}:${userId}`;

/** Any key or field name that talks about cost or profit. Matched case-insensitively. */
const COST_OR_PROFIT = /cost|profit|margin/i;

/** Deep copy without any cost/profit key. Applied to every report before it is stored, whatever the role. */
export function stripCostAndProfit<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => stripCostAndProfit(v)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (COST_OR_PROFIT.test(k)) continue;
      out[k] = stripCostAndProfit(v);
    }
    return out as T;
  }
  return value;
}

export function makeEntry<K extends ReadKind>(kind: K, viewer: ReadViewer, data: ReadData[K], now: Date = new Date()): ReadEntry<K> {
  const safe = kind === "reports" ? (stripCostAndProfit(data) as ReadData[K]) : data;
  return { version: READ_CACHE_VERSION, kind, restaurantId: viewer.restaurantId, userId: viewer.userId, role: viewer.role, savedAt: now.toISOString(), data: safe };
}

/** The entry when it belongs to this viewer (restaurant, login, role) and the role may see it; else null. */
export function usableEntry<K extends ReadKind>(entry: unknown, kind: K, viewer: ReadViewer): ReadEntry<K> | null {
  if (!entry || typeof entry !== "object") return null;
  const e = entry as Partial<ReadEntry<K>>;
  if (e.version !== READ_CACHE_VERSION || e.kind !== kind) return null;
  if (e.restaurantId !== viewer.restaurantId || e.userId !== viewer.userId || e.role !== viewer.role) return null;
  if (!canReadOffline(kind, viewer.role)) return null;
  if (typeof e.savedAt !== "string" || Number.isNaN(Date.parse(e.savedAt)) || !e.data) return null;
  return e as ReadEntry<K>;
}

/** The small key/value surface the cache needs (IndexedDB in the browser, a Map in tests). */
export interface ReadStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  keys(): Promise<string[]>;
  remove(key: string): Promise<void>;
}

export async function saveRead<K extends ReadKind>(store: ReadStore, kind: K, viewer: ReadViewer, data: ReadData[K], now?: Date): Promise<void> {
  await store.put(readCacheKey(kind, viewer.restaurantId, viewer.userId), makeEntry(kind, viewer, data, now));
}

export async function loadRead<K extends ReadKind>(store: ReadStore, kind: K, viewer: ReadViewer): Promise<ReadEntry<K> | null> {
  return usableEntry(await store.get(readCacheKey(kind, viewer.restaurantId, viewer.userId)), kind, viewer);
}

/** Logout: every saved report and booking list goes. */
export async function clearAllReads(store: ReadStore): Promise<void> {
  const keys = (await store.keys()).filter((k) => k.startsWith(READ_CACHE_PREFIX));
  await Promise.all(keys.map((k) => store.remove(k)));
}

/** Start of a session: drop anything that is not this restaurant + this login (an old login's leftovers). */
export async function dropForeignReads(store: ReadStore, viewer: Pick<ReadViewer, "restaurantId" | "userId">): Promise<void> {
  const keys = (await store.keys()).filter((k) => k.startsWith(READ_CACHE_PREFIX));
  const mine = (kind: ReadKind) => readCacheKey(kind, viewer.restaurantId, viewer.userId);
  await Promise.all(keys.filter((k) => k !== mine("reports") && k !== mine("bookings")).map((k) => store.remove(k)));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "14:05, 7 Dec" in the restaurant's time zone (the device zone when the zone is unknown). */
export function offlineTime(savedAt: string, timeZone: string | null): string {
  const d = new Date(savedAt);
  const zone = timeZone || undefined;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", day: "numeric", month: "numeric", hourCycle: "h23" }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("hour")}:${get("minute")}, ${Number(get("day"))} ${MONTHS[Number(get("month")) - 1]}`;
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ");
  }
}

/** The label at the top of every offline read-only page. */
export const offlineLabel = (savedAt: string, timeZone: string | null) => `Offline. Aakhri update: ${offlineTime(savedAt, timeZone)}. Shayad adhoori.`;

const dayKey = (iso: string, timeZone: string | null) => new Date(iso).toLocaleDateString("en-CA", { timeZone: timeZone || undefined });

/**
 * This device's offline orders from today that the server does not have yet (waiting to sync), as
 * a count and a total in pence. Other restaurants' entries are never counted.
 */
export function unsyncedTodayTotals(entries: readonly QueueEntry[], restaurantId: string, timeZone: string | null, now: Date = new Date()): { count: number; totalPence: number } {
  const today = dayKey(now.toISOString(), timeZone);
  let count = 0;
  let totalPence = 0;
  for (const e of unsent(entries)) {
    if (e.kind !== "order" || e.restaurantId !== restaurantId) continue;
    if (dayKey(e.createdAt, timeZone) !== today) continue;
    count += 1;
    totalPence += Math.round(e.bill.total * 100);
  }
  return { count, totalPence };
}

/** Bookings from today on, oldest first (what the offline list shows). */
export function upcomingBookings(bookings: readonly CachedBooking[], today: string): CachedBooking[] {
  return bookings.filter((b) => b.date >= today).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
}

/** Pages that open offline from a saved copy (read only). Everything else needs the internet. */
export const OFFLINE_READ_PAGES: Record<string, "reports" | "bookings" | "menu"> = {
  "/dashboard/reports": "reports",
  "/dashboard/bookings": "bookings",
  "/dashboard/menu": "menu",
};
