import { Card, PageHeader } from "@/components/ui";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { can } from "@/lib/permissions";
import { formatPlacedAt } from "@/lib/receipt";
import { requireCapabilityPage } from "@/lib/staff-page";
import { listShifts, loadDrawerExpenseLines, loadOpenShift, loadShiftTotals, staffNames } from "@/lib/shifts-data";
import { supabaseAdmin } from "@/lib/supabase/server";
import { ShiftPanel, ShiftList, type ShiftListRow, type OpenShiftView } from "./shift-panel";

// B6: shifts and cash drawer. Every role with take_payment can open a shift (opening float).
// Expected cash, closing and the list of past shifts are for close_shift (owner/manager).
// The restaurant comes from the login session.

async function loadPage(rid: string, manager: boolean) {
  try {
    const [restaurant, open, past] = await Promise.all([
      supabaseAdmin.from("restaurants").select("currency, timezone, require_shift").eq("id", rid).maybeSingle(),
      loadOpenShift(rid),
      manager ? listShifts(rid, 50) : Promise.resolve([]),
    ]);
    if (restaurant.error || !restaurant.data) throw new Error(restaurant.error?.message ?? "restaurant not found");
    const currency = restaurant.data.currency ?? DEFAULT_CURRENCY;
    const timeZone = restaurant.data.timezone || "Europe/London";
    const [totals, expenseLines] = open && manager ? await Promise.all([loadShiftTotals(rid, open), loadDrawerExpenseLines(rid, open)]) : [null, []];
    const names = await staffNames(rid, [open?.opened_by ?? null, ...past.flatMap((s) => [s.opened_by, s.closed_by])]);

    const openView: OpenShiftView | null = open && {
      id: open.id,
      openedAt: formatPlacedAt(open.opened_at, timeZone),
      openedBy: (open.opened_by && names[open.opened_by]) || "-",
      openingFloat: open.opening_float,
      notes: open.notes,
      totals,
      drawerExpenses: expenseLines.map((l) => ({ ...l, at: formatPlacedAt(l.at, timeZone) })),
    };
    const rows: ShiftListRow[] = past
      .filter((s) => s.status === "closed")
      .map((s) => ({
        id: s.id,
        openedAt: formatPlacedAt(s.opened_at, timeZone),
        closedAt: s.closed_at ? formatPlacedAt(s.closed_at, timeZone) : "",
        openedBy: (s.opened_by && names[s.opened_by]) || "-",
        closedBy: (s.closed_by && names[s.closed_by]) || "-",
        openingFloat: s.opening_float,
        expected: s.expected_cash ?? 0,
        counted: s.counted_cash ?? 0,
        difference: s.difference ?? 0,
        notes: s.notes,
      }));

    return { openView, rows, currency, requireShift: Boolean(restaurant.data.require_shift) };
  } catch (e) {
    console.error("shifts page: could not load", e);
    return null;
  }
}

export default async function ShiftsPage() {
  const me = await requireCapabilityPage("take_payment");
  const manager = can(me.role, "close_shift");
  const data = await loadPage(me.restaurantId, manager);

  if (!data) {
    return (
      <div className="anim-rise">
        <PageHeader title="Shifts" />
        <Card>
          <p className="text-sm text-ink-muted">Could not load the shifts. Please refresh the page.</p>
        </Card>
      </div>
    );
  }
  return (
    <div className="anim-rise">
      <PageHeader
        title="Shifts"
        subtitle={
          data.requireShift
            ? "Payments need an open shift. Open one with the cash in the drawer, count it at the end."
            : "Open a shift with the cash in the drawer; count it when you close."
        }
      />
      <ShiftPanel shift={data.openView} currency={data.currency} canClose={manager} />
      {manager && <ShiftList rows={data.rows} currency={data.currency} />}
    </div>
  );
}
