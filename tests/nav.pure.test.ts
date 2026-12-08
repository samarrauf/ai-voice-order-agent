import { describe, expect, it } from "vitest";
import { NAV_ITEMS, PHONE_BAR_COUNT, isNavActive, navFor, pageTitleFor, phoneBarItems } from "@/lib/nav";
import { STAFF_ROLES } from "@/lib/permissions";

const ids = (role: Parameters<typeof navFor>[0]) => navFor(role).map((i) => i.id);

describe("navFor (role filter via can())", () => {
  it("staff do not see Settings or Staff", () => {
    expect(ids("staff")).not.toContain("settings");
    expect(ids("staff")).not.toContain("staff");
  });
  it("manager does not see Settings or Staff either (owner-only capabilities)", () => {
    expect(ids("manager")).not.toContain("settings");
    expect(ids("manager")).not.toContain("staff");
  });
  it("owner sees everything", () => {
    expect(ids("owner")).toEqual(NAV_ITEMS.map((i) => i.id));
  });
  it("every role sees the everyday pages", () => {
    for (const role of STAFF_ROLES) {
      expect(ids(role)).toEqual(expect.arrayContaining(["home", "orders", "bookings", "calls", "customers", "tables"]));
    }
  });
  it("Reports (view_reports) replaced Overview and is for owner and manager only", () => {
    expect(ids("owner")).toContain("reports");
    expect(ids("manager")).toContain("reports");
    expect(ids("staff")).not.toContain("reports");
    expect(NAV_ITEMS.some((i) => i.id === "overview" || i.href === "/dashboard/overview")).toBe(false);
    expect(NAV_ITEMS.find((i) => i.id === "reports")?.href).toBe("/dashboard/reports");
    expect(pageTitleFor("/dashboard/reports")).toBe("Reports");
  });
  it("Menu (menu_edit) is for owner and manager only", () => {
    expect(ids("owner")).toContain("menu");
    expect(ids("manager")).toContain("menu");
    expect(ids("staff")).not.toContain("menu");
  });
  it("no role (logged out / unknown) never sees the owner-only items", () => {
    expect(ids(null)).not.toContain("settings");
    expect(ids(undefined)).not.toContain("staff");
  });
  it("can be limited to the main or foot group", () => {
    expect(navFor("owner", "foot").map((i) => i.id)).toEqual(["staff", "settings"]);
    expect(navFor("staff", "foot")).toEqual([]);
  });
  it("ids and routes are unique and every route is under /dashboard", () => {
    expect(new Set(NAV_ITEMS.map((i) => i.id)).size).toBe(NAV_ITEMS.length);
    expect(new Set(NAV_ITEMS.map((i) => i.href)).size).toBe(NAV_ITEMS.length);
    for (const i of NAV_ITEMS) expect(i.href.startsWith("/dashboard")).toBe(true);
  });
});

describe("rail groups and phone bar keep every role's list", () => {
  it("main + foot is exactly the role's list, so no item is lost between the two rail groups", () => {
    for (const role of STAFF_ROLES) {
      expect([...navFor(role, "main"), ...navFor(role, "foot")]).toEqual(navFor(role));
    }
  });
  it("the phone bar is the start of the role's own list (the drawer shows all of it)", () => {
    for (const role of STAFF_ROLES) {
      expect(phoneBarItems(role)).toHaveLength(PHONE_BAR_COUNT);
      expect(phoneBarItems(role)).toEqual(navFor(role).slice(0, PHONE_BAR_COUNT));
    }
    expect(phoneBarItems("staff").map((i) => i.id)).not.toContain("reports");
  });
  it("every item has a name to show", () => {
    for (const i of NAV_ITEMS) expect(i.label.trim().length).toBeGreaterThan(0);
  });
});

describe("active item and page title", () => {
  const home = NAV_ITEMS.find((i) => i.id === "home")!;
  const orders = NAV_ITEMS.find((i) => i.id === "orders")!;
  it("Home is active only on its exact path", () => {
    expect(isNavActive("/dashboard", home)).toBe(true);
    expect(isNavActive("/dashboard/orders", home)).toBe(false);
    expect(isNavActive("/dashboard/bookings", home)).toBe(false);
  });
  it("Orders lives at /dashboard/orders (the board moved off /dashboard)", () => {
    expect(orders.href).toBe("/dashboard/orders");
    expect(isNavActive("/dashboard/orders", orders)).toBe(true);
    expect(isNavActive("/dashboard", orders)).toBe(false);
  });
  it("other items are active on sub paths too", () => {
    const bookings = NAV_ITEMS.find((i) => i.id === "bookings")!;
    expect(isNavActive("/dashboard/bookings", bookings)).toBe(true);
    expect(isNavActive("/dashboard/bookings/x", bookings)).toBe(true);
    expect(isNavActive("/dashboard/bookingsX", bookings)).toBe(false);
  });
  it("page titles", () => {
    expect(pageTitleFor("/dashboard")).toBe("Home");
    expect(pageTitleFor("/dashboard/orders")).toBe("Orders");
    expect(pageTitleFor("/dashboard/settings")).toBe("Settings");
    expect(pageTitleFor("/dashboard/pos")).toBe("New order");
    expect(pageTitleFor("/dashboard/password")).toBe("Password");
    expect(pageTitleFor("/dashboard/nowhere")).toBe("Dashboard");
  });
});
