import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as shiftsGet, POST as shiftsPost } from "@/app/api/staff/shifts/route";
import { GET as snapshotGet } from "@/app/api/staff/offline-snapshot/route";
import { GET as reviewGet } from "@/app/api/staff/offline-sync/route";
import { RUN_MARKER, db, staffCookie } from "./helpers/helpers";

// B9b: drawer expenses of a shift. Owner and manager see each line (category, note, amount).
// Staff see nothing about them: no lines, no category, no note, and (blind count, B6) no total.
// Only a throwaway "vitest-run-" restaurant.

/* eslint-disable @typescript-eslint/no-explicit-any -- JSON test responses are untyped, as in the other tests */
let A: string;
let shiftId: string;
const ck: Record<string, string> = {};
const CATEGORY = `VitestCat${RUN_MARKER.slice(-6)}`;
const NOTE = `vitest-secret-note-${RUN_MARKER.slice(-6)}`;

async function get(route: (r: Request) => Promise<Response>, cookie: string) {
  const res = await route(new Request("http://localhost/api/staff/x", { headers: { cookie } }));
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

beforeAll(async () => {
  const r = await db.from("restaurants").insert({ name: `${RUN_MARKER}-drawer-exp`, currency: "GBP" }).select("id").single();
  if (r.error) throw r.error;
  A = r.data.id;
  for (const role of ["owner", "manager", "staff"] as const) ck[role] = await staffCookie(A, role);
  const cat = await db.from("expense_categories").insert({ restaurant_id: A, name: CATEGORY }).select("id").single();
  if (cat.error) throw cat.error;
  const res = await shiftsPost(
    new Request("http://localhost/api/staff/shifts", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck.staff },
      body: JSON.stringify({ action: "open", opening_float: 40 }),
    }),
  );
  shiftId = ((await res.json()) as any).shift_id;
  const today = new Date().toISOString().slice(0, 10);
  const row = (amount: number, paid_from: string, extra: Record<string, unknown> = {}) => ({
    restaurant_id: A,
    expense_date: today,
    category_id: cat.data.id,
    description: NOTE,
    amount,
    paid_from,
    ...extra,
  });
  // One insert each (a batch fills missing columns with null).
  for (const e of [
    row(6.5, "drawer_cash"),
    row(2, "drawer_cash"),
    row(50, "bank"), // not from the drawer
    row(9, "drawer_cash", { voided_at: new Date().toISOString(), void_reason: "mistake" }), // voided
    row(11, "drawer_cash", { created_at: new Date(Date.now() - 5 * 3600_000).toISOString() }), // before the shift
  ]) {
    const ins = await db.from("expenses").insert(e);
    if (ins.error) throw ins.error;
  }
});

afterAll(async () => {
  if (!A) return;
  await db.from("expenses").delete().eq("restaurant_id", A);
  await db.from("shifts").delete().eq("restaurant_id", A);
  await db.from("restaurants").delete().eq("id", A);
});

describe("drawer expenses on the shift", () => {
  it("a manager sees each drawer expense line of the open shift (category, note, amount); they add up to the total", async () => {
    const g = await get(shiftsGet, ck.manager);
    expect(g.status).toBe(200);
    expect(g.json.shift.id).toBe(shiftId);
    const lines = g.json.drawer_expense_lines as any[];
    expect(lines.map((l) => l.amount).sort()).toEqual([2, 6.5]);
    for (const l of lines) expect(l).toMatchObject({ category: CATEGORY, note: NOTE });
    expect(lines.reduce((n, l) => n + l.amount, 0)).toBe(Number(g.json.totals.drawer_expenses));
    expect(Number(g.json.totals.expected_cash)).toBe(31.5); // 40 - 6.5 - 2
  });

  it("the owner sees them too", async () => {
    const g = await get(shiftsGet, ck.owner);
    expect(g.json.drawer_expense_lines).toHaveLength(2);
  });

  it("staff get no lines, no category, no note and no total (leak test on every staff response)", async () => {
    for (const route of [shiftsGet, snapshotGet, reviewGet]) {
      const g = await get(route, ck.staff);
      expect(g.status).toBe(200);
      const text = JSON.stringify(g.json);
      expect(text).not.toContain(NOTE);
      expect(text).not.toContain(CATEGORY);
      expect(text).not.toMatch(/drawer_expense|expense_lines|"expected_cash"/);
    }
    const g = await get(shiftsGet, ck.staff);
    expect(g.json.shift.id).toBe(shiftId);
    expect(g.json.totals).toBeNull();
    expect(g.json).not.toHaveProperty("drawer_expense_lines");
  });
});
