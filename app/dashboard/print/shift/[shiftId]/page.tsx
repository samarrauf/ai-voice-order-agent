import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { brandingFromRow, readableOn } from "@/lib/branding";
import { DEFAULT_CURRENCY, formatMoney } from "@/lib/money";
import { formatPlacedAt, safeLogoUrl } from "@/lib/receipt";
import { DIFFERENCE_LABELS, differenceKind, methodRows, nonCashNet } from "@/lib/shifts";
import { loadDrawerExpenseLines, loadShift, loadShiftTotals, staffNames } from "@/lib/shifts-data";
import { requireCapabilityPage } from "@/lib/staff-page";
import { supabaseAdmin } from "@/lib/supabase/server";
import { PrintControls } from "../../print-controls";
import { isA4, pageRule } from "../../load";

export const metadata: Metadata = { title: "Z-report", robots: { index: false } };

// B6: the Z-report of a CLOSED shift (80mm paper; ?size=a4 for A4). Owner/manager only
// (close_shift). The shift must belong to the login's restaurant (else 404). Every number
// comes from the snapshot saved when the shift was closed (close_shift_tx), so a reprint
// next week shows exactly what was counted that night.
export default async function ZReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ shiftId: string }>;
  searchParams: Promise<{ size?: string | string[] }>;
}) {
  const [{ shiftId }, { size }] = await Promise.all([params, searchParams]);
  const me = await requireCapabilityPage("close_shift");
  const rid = me.restaurantId;
  const a4 = isA4(size);

  const shift = await loadShift(rid, shiftId);
  if (!shift) notFound();

  const otherSize = { label: a4 ? "80mm paper" : "A4 paper", href: `/dashboard/print/shift/${shiftId}${a4 ? "" : "?size=a4"}` };
  if (shift.status !== "closed") {
    return (
      <article className={`paper ${a4 ? "paper-a4" : "paper-80"}`}>
        <p className="status">Shift still open</p>
        <p className="center">Close the shift first; the Z-report is printed after the drawer is counted.</p>
      </article>
    );
  }

  const [restaurant, totals, names, expenseLines] = await Promise.all([
    supabaseAdmin
      .from("restaurants")
      .select("name, tagline, parent_group_name, logo_url, address_line, city, postcode, phone, currency, timezone, theme_primary, theme_accent")
      .eq("id", rid)
      .maybeSingle(),
    loadShiftTotals(rid, shift),
    staffNames(rid, [shift.opened_by, shift.closed_by]),
    // B9b: each drawer expense (this page is close_shift only: owner/manager).
    loadDrawerExpenseLines(rid, shift),
  ]);
  const r = restaurant.data ?? {};
  const brand = brandingFromRow(r);
  const currency = (r as { currency?: string }).currency ?? DEFAULT_CURRENCY;
  const tz = (r as { timezone?: string }).timezone;
  const money = (n: number) => formatMoney(n, currency);
  const logo = safeLogoUrl((r as { logo_url?: string | null }).logo_url);
  const rr = r as { address_line?: string | null; city?: string | null; postcode?: string | null; phone?: string | null };
  const address = [rr.address_line, rr.city, rr.postcode].filter((x) => x && x.trim()).join(", ");
  const diff = shift.difference ?? 0;
  const kind = differenceKind(diff);

  return (
    <>
      <style>{pageRule(a4)}</style>
      <PrintControls otherSize={otherSize} />
      <article
        className={`paper ${a4 ? "paper-a4" : "paper-80"}`}
        style={
          {
            "--brand-primary": brand.primary,
            "--brand-accent": brand.accent,
            "--brand-on-primary": readableOn(brand.primary),
          } as React.CSSProperties
        }
      >
        {/* a div, not <header>: print.css hides every <header> on print pages */}
        <div className="brand-head">
          {logo ? (
            <span className="brand-pill">
              {/* eslint-disable-next-line @next/next/no-img-element -- print page: plain img so the logo is loaded before the print dialog */}
              <img className="brand-logo" src={logo} alt={brand.name} />
            </span>
          ) : (
            <div className="brand-name">{brand.name}</div>
          )}
          {brand.tagline && <div className="brand-tagline">{brand.tagline}</div>}
        </div>
        <div className="center brand-address">
          {address && <div>{address}</div>}
          {rr.phone && <div>Tel: {rr.phone}</div>}
        </div>

        <hr className="rule" />
        <div className="status">Z-REPORT · SHIFT CLOSE</div>
        <div className="meta"><span>Opened</span><span>{formatPlacedAt(shift.opened_at, tz)}</span></div>
        <div className="meta"><span>Opened by</span><span>{(shift.opened_by && names[shift.opened_by]) || "-"}</span></div>
        <div className="meta"><span>Closed</span><span>{shift.closed_at ? formatPlacedAt(shift.closed_at, tz) : ""}</span></div>
        <div className="meta"><span>Closed by</span><span>{(shift.closed_by && names[shift.closed_by]) || "-"}</span></div>

        {totals && (
          <>
            <hr className="rule" />
            <div className="meta"><strong>Payments by method</strong><span /></div>
            {methodRows(totals).length === 0 && <div className="detail">No payments in this shift</div>}
            {methodRows(totals).map((m) => (
              <div key={m.method}>
                <div className="row"><span>{m.label}</span><span>{money(m.totals.payments)}</span></div>
                {m.totals.refunds > 0 && (
                  <div className="row detail"><span>{m.label} refunds</span><span>-{money(m.totals.refunds)}</span></div>
                )}
              </div>
            ))}
            <div className="row"><span>Payments / refunds</span><span>{totals.payment_count} / {totals.refund_count}</span></div>
            <div className="row"><span>Card/online/other (not in drawer)</span><span>{money(nonCashNet(totals))}</span></div>

            <hr className="rule" />
            <div className="meta"><strong>Cash drawer</strong><span /></div>
            <div className="row"><span>Opening float</span><span>{money(totals.opening_float)}</span></div>
            <div className="row"><span>+ Cash payments</span><span>{money(totals.cash_payments)}</span></div>
            <div className="row"><span>- Cash refunds</span><span>{money(totals.cash_refunds)}</span></div>
            <div className="row"><span>- Cash expenses</span><span>{money(totals.drawer_expenses)}</span></div>
            {expenseLines.map((e) => (
              <div key={e.id} className="row detail"><span>{e.category}{e.note ? ` · ${e.note}` : ""}</span><span>-{money(e.amount)}</span></div>
            ))}
          </>
        )}
        <div className="row row-total"><span>Expected cash</span><span>{money(shift.expected_cash ?? 0)}</span></div>
        <div className="row"><span>Counted cash</span><span>{money(shift.counted_cash ?? 0)}</span></div>
        <div className="row row-total">
          <span>Difference ({DIFFERENCE_LABELS[kind]})</span>
          <span>{kind === "short" ? "-" : kind === "over" ? "+" : ""}{money(Math.abs(diff))}</span>
        </div>
        {shift.notes && (
          <>
            <hr className="rule" />
            <div className="detail">Notes: {shift.notes}</div>
          </>
        )}
      </article>
    </>
  );
}
