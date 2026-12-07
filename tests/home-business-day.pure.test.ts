import { describe, expect, it } from "vitest";
import { buildSalesReport, periodFor, salesSeries, type StatsOrder } from "@/lib/dashboard-stats";
import { buildReport, reportPeriod } from "@/lib/reports";
import { rangeForHome } from "@/lib/expenses";

// B9b: Home "Today" follows the restaurant's business_day_start, like Reports, so a late-night
// restaurant (Olive runs past midnight) sees the same Today on both pages. Network-free.

const KARACHI = "Asia/Karachi";
const order = (o: Partial<StatsOrder>): StatsOrder => ({
  status: "completed",
  fulfilment_type: "pickup",
  source: "walk_in",
  table_session_id: null,
  total: 10,
  tax_amount: 0,
  paid_amount: 10,
  created_at: "2026-12-06T12:00:00Z",
  ...o,
});

describe("Home Today with business_day_start", () => {
  // 02:00 Karachi on 7 Dec = 21:00 UTC on 6 Dec. With a 06:00 day start it is still the business day of 6 Dec.
  const now = new Date("2026-12-06T21:00:00Z");
  const DS = 6 * 60;

  it("Today starts at the business-day start, the same instant as Reports", () => {
    const home = periodFor("today", now, KARACHI, DS);
    const rep = reportPeriod({ range: "today" }, now, KARACHI, DS);
    expect(home.start.toISOString()).toBe(rep.start.toISOString());
    expect(home.start.toISOString()).toBe("2026-12-06T01:00:00.000Z"); // 06:00 Karachi on 6 Dec
  });

  it("7 days and month start on business-day starts too", () => {
    expect(periodFor("7d", now, KARACHI, DS).start.toISOString()).toBe(reportPeriod({ range: "7d" }, now, KARACHI, DS).start.toISOString());
    expect(periodFor("month", now, KARACHI, DS).start.toISOString()).toBe(reportPeriod({ range: "month" }, now, KARACHI, DS).start.toISOString());
  });

  it("without a day start (0) nothing changes: local midnight", () => {
    expect(periodFor("today", now, KARACHI, 0).start.toISOString()).toBe(periodFor("today", now, KARACHI).start.toISOString());
    expect(periodFor("today", now, KARACHI).start.toISOString()).toBe("2026-12-06T19:00:00.000Z");
  });

  it("a late-night restaurant: Home Today sales = Reports Today sales", () => {
    const orders = [
      order({ total: 11, created_at: "2026-12-06T00:30:00Z" }), // 05:30 Karachi: still the business day of 5 Dec
      order({ total: 20, created_at: "2026-12-06T06:00:00Z" }), // 11:00 on 6 Dec
      order({ total: 7, created_at: "2026-12-06T20:00:00Z" }), // 01:00 on 7 Dec: still business day 6 Dec
    ];
    const home = buildSalesReport({ orders, items: [], range: "today", now, timeZone: KARACHI, dayStartMinutes: DS });
    const rep = buildReport({
      orders: orders.map((o, i) => ({ ...o, id: `o${i}`, order_number: String(i), subtotal: o.total, discount_amount: 0, payment_status: "paid" })),
      items: [],
      payments: [],
      period: reportPeriod({ range: "today" }, now, KARACHI, DS),
      timeZone: KARACHI,
      dayStartMinutes: DS,
      withProfit: false,
    });
    expect(home.current.salesPence).toBe(2700);
    expect(home.current.orders).toBe(2);
    expect(rep.kpis.current.salesPence).toBe(home.current.salesPence);
    expect(rep.kpis.current.orders).toBe(home.current.orders);
  });

  it("the hourly chart runs in business-day order (06:00 first, after-midnight hours last)", () => {
    const p = periodFor("today", now, KARACHI, DS);
    const s = salesSeries([order({ total: 7, created_at: "2026-12-06T20:00:00Z" })], "today", p, KARACHI, now, DS);
    const labels = s.map((x) => x.label);
    expect(labels.indexOf("01")).toBeGreaterThan(labels.indexOf("22"));
    expect(s.find((x) => x.label === "01")!.salesPence).toBe(700);
  });

  it("the owner's profit range starts at the same instant", () => {
    const r = rangeForHome("today", now, KARACHI, DS);
    expect(r.from.toISOString()).toBe("2026-12-06T01:00:00.000Z");
    expect(r.fromDate).toBe("2026-12-06");
  });
});
