import { describe, expect, it } from "vitest";
import { navFor } from "@/lib/nav";
import { can } from "@/lib/permissions";
import { SECTIONS, parseSettings } from "@/lib/settings";
import { differenceKind, methodRows, nonCashNet, parseShiftTotals, shiftActionSchema } from "@/lib/shifts";

// B6: shifts and cash drawer, the network-free parts.

describe("shift request schema", () => {
  it("accepts open and close with money of at most 2 decimals", () => {
    expect(shiftActionSchema.safeParse({ action: "open", opening_float: 50 }).success).toBe(true);
    expect(shiftActionSchema.safeParse({ action: "open", opening_float: 0, notes: "  " }).data).toMatchObject({ notes: null });
    expect(shiftActionSchema.safeParse({ action: "close", shift_id: "00000000-0000-4000-8000-000000000000", counted_cash: 12.5 }).success).toBe(true);
  });

  it("refuses negative amounts, 3 decimals, unknown fields and a close without a shift id", () => {
    expect(shiftActionSchema.safeParse({ action: "open", opening_float: -1 }).success).toBe(false);
    expect(shiftActionSchema.safeParse({ action: "open", opening_float: 1.005 }).success).toBe(false);
    expect(shiftActionSchema.safeParse({ action: "open", opening_float: 1, expected_cash: 5 }).success).toBe(false);
    expect(shiftActionSchema.safeParse({ action: "close", counted_cash: 1 }).success).toBe(false);
    expect(shiftActionSchema.safeParse({ action: "delete" }).success).toBe(false);
  });
});

describe("totals helpers", () => {
  const raw = {
    opening_float: "50.00",
    cash_payments: "45.00",
    cash_refunds: "5.00",
    drawer_expenses: "7.00",
    expected_cash: "83.00",
    methods: {
      cash: { payments: "45.00", refunds: "5.00", net: "40.00" },
      card: { payments: 20.1, refunds: 0, net: 20.1 },
      online: { payments: 10.2, refunds: 0, net: 10.2 },
    },
    payment_count: 4,
    refund_count: 1,
  };

  it("reads the database jsonb (numbers as strings too)", () => {
    const t = parseShiftTotals(raw)!;
    expect(t.expected_cash).toBe(83);
    expect(t.methods.cash).toEqual({ payments: 45, refunds: 5, net: 40 });
    expect(parseShiftTotals(null)).toBeNull();
  });

  it("lists methods cash first and sums card/online/other exactly (no float drift)", () => {
    const t = parseShiftTotals(raw)!;
    expect(methodRows(t).map((r) => r.method)).toEqual(["cash", "card", "online"]);
    expect(nonCashNet(t)).toBe(30.3);
  });

  it("difference: minus = short, plus = over", () => {
    expect(differenceKind(-3)).toBe("short");
    expect(differenceKind(0.01)).toBe("over");
    expect(differenceKind(0)).toBe("exact");
    expect(differenceKind(-0.001)).toBe("exact");
  });
});

describe("roles, nav and settings", () => {
  it("everyone may open a shift (take_payment); only owner/manager close it", () => {
    for (const role of ["owner", "manager", "staff"] as const) expect(can(role, "take_payment")).toBe(true);
    expect(can("owner", "close_shift")).toBe(true);
    expect(can("manager", "close_shift")).toBe(true);
    expect(can("staff", "close_shift")).toBe(false);
  });

  it("Shifts is in the nav for every role", () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      expect(navFor(role).find((i) => i.id === "shifts")?.href).toBe("/dashboard/shifts");
    }
  });

  it("require_shift is its own owner Settings section, boolean only", () => {
    expect(SECTIONS).toContain("shifts");
    expect(parseSettings({ section: "shifts", values: { require_shift: true } })).toMatchObject({ ok: true });
    expect(parseSettings({ section: "shifts", values: { require_shift: "yes" } }).ok).toBe(false);
    expect(parseSettings({ section: "shifts", values: { require_shift: true, name: "x" } }).ok).toBe(false);
  });
});
