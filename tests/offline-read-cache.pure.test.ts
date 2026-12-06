import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  OFFLINE_READ_PAGES,
  READ_CACHE_PREFIX,
  canReadOffline,
  clearAllReads,
  dropForeignReads,
  loadRead,
  offlineLabel,
  offlineTime,
  readCacheKey,
  saveRead,
  stripCostAndProfit,
  unsyncedTodayTotals,
  upcomingBookings,
  type BookingsCache,
  type CachedBooking,
  type ReadStore,
  type ReadViewer,
  type ReportsCache,
} from "@/lib/offline-read-cache";
import type { QueueEntry } from "@/lib/offline-queue";
import type { Report } from "@/lib/reports";

// P10c: saved Reports / Bookings for offline reading (network-free). Browser IndexedDB is swapped for a Map.

const R1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const R2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const owner: ReadViewer = { restaurantId: R1, userId: U1, role: "owner" };
const manager: ReadViewer = { restaurantId: R1, userId: U2, role: "manager" };

function memory(): ReadStore & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async (k) => map.get(k),
    put: async (k, v) => void map.set(k, JSON.parse(JSON.stringify(v))),
    keys: async () => [...map.keys()],
    remove: async (k) => void map.delete(k),
  };
}

// An owner's report as the API returns it: it carries profit and cost fields.
const ownerReport = {
  period: { range: "today", fromDate: "2026-12-07", toDate: "2026-12-07", start: "", end: "", versus: "", dayStart: "05:00" },
  kpis: { current: { salesPence: 12345, orders: 7 }, previous: {}, change: {} },
  hourly: [],
  daily: [],
  topItems: [{ name: "Margherita", quantity: 4, amountPence: 3600, profitPence: 2100, costMissingLines: 1 }],
  payments: [{ method: "cash", label: "Cash", payments: 3, refunds: 0, takenPence: 5000, refundedPence: 0, netPence: 5000 }],
  sources: [],
  types: [],
  unpaid: { count: 0, owedPence: 0, orders: [] },
  profit: { itemCost: 40, grossProfit: 80, netProfit: 50, incompleteOrders: 1, previousNetProfit: 10, change: 4 },
} as unknown as Report;
const reports: ReportsCache = { report: ownerReport, currency: "GBP", timeZone: "Europe/London" };
const bookings: BookingsCache = { today: "2026-12-07", bookings: [] };

describe("cache key and viewer", () => {
  it("holds the restaurant and the login", () => {
    const k = readCacheKey("reports", R1, U1);
    expect(k.startsWith(READ_CACHE_PREFIX)).toBe(true);
    expect(k).toContain(R1);
    expect(k).toContain(U1);
    expect(readCacheKey("reports", R2, U1)).not.toBe(k);
    expect(readCacheKey("reports", R1, U2)).not.toBe(k);
    expect(readCacheKey("bookings", R1, U1)).not.toBe(k);
  });

  it("another restaurant or another login never reads it", async () => {
    const store = memory();
    await saveRead(store, "reports", owner, reports);
    expect(await loadRead(store, "reports", owner)).not.toBeNull();
    expect(await loadRead(store, "reports", { ...owner, restaurantId: R2 })).toBeNull();
    expect(await loadRead(store, "reports", { ...owner, userId: U2 })).toBeNull();
  });

  it("a stored entry copied under another key (tampered) is still refused: the ids inside must match", async () => {
    const store = memory();
    await saveRead(store, "bookings", owner, bookings);
    store.map.set(readCacheKey("bookings", R2, U1), store.map.get(readCacheKey("bookings", R1, U1)));
    expect(await loadRead(store, "bookings", { ...owner, restaurantId: R2 })).toBeNull();
  });

  it("a changed role (or a role that may not see the page) gets nothing", async () => {
    const store = memory();
    await saveRead(store, "reports", owner, reports);
    expect(await loadRead(store, "reports", { ...owner, role: "manager" })).toBeNull();
    expect(canReadOffline("reports", "staff")).toBe(false);
    expect(canReadOffline("reports", "manager")).toBe(true);
    expect(canReadOffline("menu", "staff")).toBe(false);
    expect(canReadOffline("menu", "manager")).toBe(true);
    expect(canReadOffline("bookings", "staff")).toBe(true);
    const staffViewer: ReadViewer = { ...owner, role: "staff" };
    await saveRead(store, "reports", staffViewer, reports);
    expect(await loadRead(store, "reports", staffViewer)).toBeNull();
  });
});

describe("logout and leftovers", () => {
  it("logout clears every saved report and booking list but not the menu copy, queue counter or device id", async () => {
    const store = memory();
    await saveRead(store, "reports", owner, reports);
    await saveRead(store, "bookings", owner, bookings);
    await saveRead(store, "reports", { ...manager, restaurantId: R2 }, reports);
    store.map.set(`snapshot:${R1}`, { menu: true });
    store.map.set("counter", 4);
    store.map.set("device_id", "abc-device-id");
    await clearAllReads(store);
    expect([...store.map.keys()].sort()).toEqual(["counter", "device_id", `snapshot:${R1}`]);
  });

  it("a new session drops what belongs to another restaurant or login", async () => {
    const store = memory();
    await saveRead(store, "reports", owner, reports);
    await saveRead(store, "bookings", owner, bookings);
    await saveRead(store, "reports", manager, reports);
    await saveRead(store, "reports", { ...owner, restaurantId: R2 }, reports);
    await dropForeignReads(store, { restaurantId: R1, userId: U1 });
    expect([...store.map.keys()].sort()).toEqual([readCacheKey("bookings", R1, U1), readCacheKey("reports", R1, U1)].sort());
  });
});

describe("no cost or profit, for anybody", () => {
  it("strips every cost/profit field, owner included", async () => {
    const store = memory();
    await saveRead(store, "reports", owner, reports);
    const text = JSON.stringify([...store.map.values()]);
    expect(text).not.toMatch(/cost|profit|margin/i);
    // the sales parts are still there
    const saved = await loadRead(store, "reports", owner);
    expect(saved?.data.report.kpis.current).toEqual({ salesPence: 12345, orders: 7 });
    expect(saved?.data.report.topItems[0]).toEqual({ name: "Margherita", quantity: 4, amountPence: 3600 });
    expect(saved?.data.report.profit).toBeUndefined();
  });

  it("strips nested and listed fields (order lines, per-item cost)", () => {
    const out = stripCostAndProfit({ a: [{ line_cost: 1, cost_total: 2, cost_price: 3, ok: 4 }], profit: { x: 1 }, Net_Profit: 5, keep: "yes" });
    expect(out).toEqual({ a: [{ ok: 4 }], keep: "yes" });
  });

  it("the bookings API only selects booking columns (no cost)", () => {
    const src = readFileSync("app/api/staff/bookings-cache/route.ts", "utf8");
    expect(src).not.toMatch(/cost|profit/i);
    expect(src).toContain("requireStaff");
    expect(src).toContain("auth.staff.restaurantId");
  });
});

describe("the offline label", () => {
  it("uses the saved time in the restaurant time zone", () => {
    // 14:05 UTC in December = 14:05 in London; 22:05 in Karachi (UTC+5)... zone decides the clock.
    expect(offlineTime("2026-12-07T14:05:00Z", "Europe/London")).toBe("14:05, 7 Dec");
    expect(offlineTime("2026-07-07T14:05:00Z", "Europe/London")).toBe("15:05, 7 Jul");
    expect(offlineTime("2026-12-07T14:05:00Z", "Asia/Karachi")).toBe("19:05, 7 Dec");
    expect(offlineLabel("2026-12-07T14:05:00Z", "Europe/London")).toBe("Offline. Aakhri update: 14:05, 7 Dec. Shayad adhoori.");
  });
});

const order = (over: Partial<QueueEntry> & { total: number; createdAt: string; restaurantId?: string }): QueueEntry =>
  ({
    kind: "order",
    key: Math.random().toString(36),
    restaurantId: R1,
    status: "pending",
    attempts: 0,
    lastError: null,
    syncedAt: null,
    localNumber: "OFF-0001",
    where: "Takeaway",
    order: {},
    lines: [],
    bill: { subtotal: over.total, discount: 0, service_charge: 0, tax: 0, rounding: 0, total: over.total },
    payments: [],
    serverOrderId: null,
    serverOrderNumber: null,
    ...over,
  }) as unknown as QueueEntry;

describe("this device's unsynced orders today", () => {
  const now = new Date("2026-12-07T15:00:00Z");
  it("counts only today's unsent orders of this restaurant", () => {
    const list = [
      order({ total: 10.5, createdAt: "2026-12-07T12:00:00Z" }),
      order({ total: 4.25, createdAt: "2026-12-07T13:00:00Z" }),
      order({ total: 99, createdAt: "2026-12-06T13:00:00Z" }), // yesterday
      order({ total: 50, createdAt: "2026-12-07T13:00:00Z", status: "synced" }), // the server has it
      order({ total: 70, createdAt: "2026-12-07T13:00:00Z", restaurantId: R2 }), // another restaurant
    ];
    expect(unsyncedTodayTotals(list, R1, "Europe/London", now)).toEqual({ count: 2, totalPence: 1475 });
  });
  it("is zero with nothing waiting", () => {
    expect(unsyncedTodayTotals([], R1, "Europe/London", now)).toEqual({ count: 0, totalPence: 0 });
  });
});

describe("bookings list and pages", () => {
  const b = (date: string, time: string): CachedBooking => ({ id: date + time, reference: "R", date, time, name: "N", phone: null, party_size: 2, table_number: null, menu_preferences: null, status: "confirmed" });
  it("shows today and later, oldest first", () => {
    const rows = upcomingBookings([b("2026-12-09", "19:00"), b("2026-12-06", "19:00"), b("2026-12-07", "20:00"), b("2026-12-07", "18:00")], "2026-12-07");
    expect(rows.map((r) => r.date + " " + r.time)).toEqual(["2026-12-07 18:00", "2026-12-07 20:00", "2026-12-09 19:00"]);
  });
  it("only Reports, Bookings and Menu open from a copy", () => {
    expect(Object.keys(OFFLINE_READ_PAGES).sort()).toEqual(["/dashboard/bookings", "/dashboard/menu", "/dashboard/reports"]);
  });
});

describe("service worker and offline-view page", () => {
  const sw = readFileSync("public/sw.js", "utf8");
  it("sends only the read-only pages to the saved shell; the others keep the 'needs internet' page", () => {
    expect(sw).toContain('"/dashboard/reports", "/dashboard/bookings", "/dashboard/menu"');
    expect(sw).not.toMatch(/\/dashboard\/(settings|staff|expenses)"\s*[,\]]/);
    expect(sw).toContain("Settings, staff, cost and profit, refunds");
    expect(sw).not.toContain("Reports, settings, staff, refunds");
  });
  it("never puts data in the worker cache: /api stays untouched", () => {
    expect(sw).toMatch(/pathname\.startsWith\("\/api\/"\)\) return;/);
  });
  it("logout clears the saved copies", () => {
    const provider = readFileSync("app/dashboard/offline/offline-provider.tsx", "utf8");
    expect(provider).toMatch(/clearAllReads\(idbReadStore\)/);
    expect(readFileSync("app/dashboard/offline-view/offline-view.tsx", "utf8")).toContain("NEEDS_INTERNET");
  });
});
