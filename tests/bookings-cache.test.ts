import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as bookingsCache } from "@/app/api/staff/bookings-cache/route";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// P10c: the bookings list kept for offline reading. Live database, throwaway "vitest-run-" restaurants only.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */

let A: string;
let B: string;
const cookie: Record<string, string> = {};
const day = (offset: number) => {
  const d = new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" })}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

async function get(query: string, ck: string | null) {
  const headers: Record<string, string> = {};
  if (ck) headers.cookie = ck;
  const res = await bookingsCache(new Request(`http://localhost/api/staff/bookings-cache${query}`, { headers }));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

beforeAll(async () => {
  for (const label of ["a", "b"]) {
    const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-bkcache-${label}`, timezone: "Europe/London", currency: "GBP" }).select("id").single();
    if (r.error) throw r.error;
    if (label === "a") A = r.data.id;
    else B = r.data.id;
  }
  cookie.staffA = await staffCookie(A, "staff");
  cookie.managerA = await staffCookie(A, "manager");
  cookie.ownerB = await staffCookie(B, "owner");
  const rows = [
    { restaurant_id: A, customer_name: `${RUN_MARKER} today A`, customer_phone: "0", party_size: 2, booking_date: day(0), booking_time: "19:00" },
    { restaurant_id: A, customer_name: `${RUN_MARKER} soon A`, customer_phone: "0", party_size: 4, booking_date: day(3), booking_time: "20:00" },
    { restaurant_id: A, customer_name: `${RUN_MARKER} yesterday A`, customer_phone: "0", party_size: 2, booking_date: day(-1), booking_time: "19:00" },
    { restaurant_id: B, customer_name: `${RUN_MARKER} today B`, customer_phone: "0", party_size: 2, booking_date: day(0), booking_time: "18:00" },
  ];
  const ins = await db.from("bookings").insert(rows);
  if (ins.error) throw ins.error;
});

describe("GET /api/staff/bookings-cache", () => {
  it("needs a login (401) and refuses a restaurant_id in the query (403)", async () => {
    expect((await get("", null)).status).toBe(401);
    expect((await get(`?restaurant_id=${B}`, cookie.staffA)).status).toBe(403);
  });

  it("gives today and later of the login's restaurant only, oldest first", async () => {
    const r = await get("", cookie.staffA);
    expect(r.status).toBe(200);
    expect(r.json.today).toBe(day(0));
    const names = (r.json.bookings as any[]).map((b) => String(b.name).replace(`${RUN_MARKER} `, ""));
    expect(names).toEqual(["today A", "soon A"]);
  });

  it("another restaurant's login sees only its own, and the same for staff and manager of one restaurant", async () => {
    const b = await get("", cookie.ownerB);
    expect((b.json.bookings as any[]).map((x) => String(x.name).replace(`${RUN_MARKER} `, ""))).toEqual(["today B"]);
    const m = await get("", cookie.managerA);
    const s = await get("", cookie.staffA);
    expect(m.json.bookings).toEqual(s.json.bookings);
  });

  it("carries no cost or profit field", async () => {
    const r = await get("", cookie.managerA);
    expect(JSON.stringify(r.json)).not.toMatch(/cost|profit/i);
  });
});

afterAll(async () => {
  // Bookings reference the restaurants, so the self-heal cannot delete them while these rows exist.
  await db.from("bookings").delete().in("restaurant_id", [A, B]);
});
