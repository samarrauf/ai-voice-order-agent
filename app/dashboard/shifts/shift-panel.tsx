"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Banknote } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, Notice } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import { DIFFERENCE_LABELS, differenceKind, methodRows, nonCashNet, type ShiftTotals } from "@/lib/shifts";

// B6: the Shifts page. Open a shift (every role with take_payment), see the drawer
// and close it (owner/manager). All sums come from the server (shift_totals).

export type OpenShiftView = {
  id: string;
  openedAt: string;
  openedBy: string;
  openingFloat: number;
  notes: string | null;
  /** Only for close_shift roles. */
  totals: ShiftTotals | null;
  /** B9b: each drawer expense of the shift. Only for close_shift roles (staff get an empty list). */
  drawerExpenses: { id: string; at: string; category: string; note: string; amount: number }[];
};

export type ShiftListRow = {
  id: string;
  openedAt: string;
  closedAt: string;
  openedBy: string;
  closedBy: string;
  openingFloat: number;
  expected: number;
  counted: number;
  difference: number;
  notes: string | null;
};

const FIELD = "field";

type Closed = { shiftId: string; expected: number; counted: number; difference: number };

async function postShift(body: Record<string, unknown>) {
  const res = await fetch("/api/staff/shifts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { res, json };
}

function errorText(status: number, json: { error?: unknown } | null): string {
  if (status === 401) return "You were logged out. Please log in again.";
  if (status === 403) return "You are not allowed to do that.";
  return typeof json?.error === "string" ? json.error : "Could not save. Try again.";
}

function DifferenceBadge({ difference, currency }: { difference: number; currency: string }) {
  const kind = differenceKind(difference);
  const tone = kind === "short" ? "danger" : kind === "over" ? "preparing" : "ready";
  const amount = kind === "exact" ? "" : ` ${formatMoney(Math.abs(difference), currency)}`;
  return <Badge tone={tone}>{`${DIFFERENCE_LABELS[kind]}${amount}`}</Badge>;
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <span className="text-ink-muted">{label}</span>
      <span className={strong ? "font-semibold text-ink" : "text-ink"}>{value}</span>
    </div>
  );
}

export function ShiftPanel({ shift, currency, canClose }: { shift: OpenShiftView | null; currency: string; canClose: boolean }) {
  const router = useRouter();
  const [float, setFloat] = useState("");
  const [counted, setCounted] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState<Closed | null>(null);
  const money = (n: number) => formatMoney(n, currency);

  async function open() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { res, json } = await postShift({ action: "open", opening_float: Number(float), notes: notes.trim() || null });
      if (res.ok && json?.success) {
        setFloat("");
        setNotes("");
        router.refresh();
      } else {
        setError(errorText(res.status, json));
      }
    } catch {
      setError("Network problem. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    if (busy || !shift) return;
    setBusy(true);
    setError(null);
    try {
      const { res, json } = await postShift({
        action: "close",
        shift_id: shift.id,
        counted_cash: Number(counted),
        notes: notes.trim() || null,
      });
      if (res.ok && json?.success) {
        setClosed({ shiftId: json.shift_id, expected: json.expected_cash, counted: json.counted_cash, difference: json.difference });
        setCounted("");
        setNotes("");
        router.refresh();
      } else {
        setError(errorText(res.status, json));
      }
    } catch {
      setError("Network problem. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const err = error && (
    <Notice tone="error" className="mt-3">
      {error}
    </Notice>
  );

  if (closed) {
    return (
      <Card>
        <CardHeader title="Shift closed" hint="The drawer count is saved" />
        <Row label="Expected cash" value={money(closed.expected)} />
        <Row label="Counted cash" value={money(closed.counted)} />
        <div className="flex items-center justify-between gap-3 py-1 text-sm">
          <span className="text-ink-muted">Difference</span>
          <DifferenceBadge difference={closed.difference} currency={currency} />
        </div>
        <div className="mt-4 flex flex-wrap gap-3">
          <Button variant="primary" onClick={() => window.open(`/dashboard/print/shift/${closed.shiftId}`, "_blank", "noopener")}>
            Print Z-report
          </Button>
          <Button variant="ghost" onClick={() => setClosed(null)}>
            Done
          </Button>
        </div>
      </Card>
    );
  }

  if (!shift) {
    const valid = float.trim() !== "" && Number(float) >= 0;
    return (
      <Card>
        <CardHeader title="No shift open" hint="Count the cash in the drawer, then open a shift" />
        <div className="grid gap-4 sm:grid-cols-2">
          <label>
            <span className="mb-1 block text-xs font-medium text-ink-muted">Opening float (cash in drawer)</span>
            <input className={FIELD} type="number" inputMode="decimal" min={0} step="0.01" value={float} onChange={(e) => setFloat(e.target.value)} />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium text-ink-muted">Notes (optional)</span>
            <input className={FIELD} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>
        <div className="mt-5">
          <Button variant="primary" onClick={open} disabled={busy || !valid}>
            {busy ? "Opening..." : "Open shift"}
          </Button>
        </div>
        {err}
      </Card>
    );
  }

  const t = shift.totals;
  const validCount = counted.trim() !== "" && Number(counted) >= 0;
  return (
    <Card>
      <CardHeader title="Shift open" hint={`Since ${shift.openedAt} · by ${shift.openedBy}`} action={<Badge tone="ready" dot live>Open</Badge>} />
      <Row label="Opening float" value={money(shift.openingFloat)} />
      {shift.notes && <Row label="Notes" value={shift.notes} />}

      {canClose && t && (
        <>
          <hr className="my-3 border-line" />
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">Cash drawer</p>
          <Row label="Cash payments" value={`+ ${money(t.cash_payments)}`} />
          <Row label="Cash refunds" value={`- ${money(t.cash_refunds)}`} />
          <Row label="Cash expenses (from drawer)" value={`- ${money(t.drawer_expenses)}`} />
          {shift.drawerExpenses.length > 0 && (
            <ul aria-label="Drawer expenses" className="mb-1 ml-3 space-y-0.5 border-l border-line pl-3 text-xs text-ink-muted">
              {shift.drawerExpenses.map((e) => (
                <li key={e.id} className="flex justify-between gap-3">
                  <span>
                    {e.at} · {e.category}
                    {e.note && <> · {e.note}</>}
                  </span>
                  <span className="tabular-nums">- {money(e.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          <Row label="Expected cash in drawer" value={money(t.expected_cash)} strong />
          <hr className="my-3 border-line" />
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">Not in the drawer</p>
          {methodRows(t)
            .filter((r) => r.method !== "cash")
            .map((r) => (
              <Row key={r.method} label={r.label} value={money(r.totals.net)} />
            ))}
          <Row label="Card / online / other total" value={money(nonCashNet(t))} strong />
        </>
      )}

      {canClose ? (
        <>
          <hr className="my-3 border-line" />
          <div className="grid gap-4 sm:grid-cols-2">
            <label>
              <span className="mb-1 block text-xs font-medium text-ink-muted">Counted cash (real count)</span>
              <input className={FIELD} type="number" inputMode="decimal" min={0} step="0.01" value={counted} onChange={(e) => setCounted(e.target.value)} />
            </label>
            <label>
              <span className="mb-1 block text-xs font-medium text-ink-muted">Notes (optional)</span>
              <input className={FIELD} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
          </div>
          {t && validCount && (
            <div className="mt-3 flex items-center justify-between gap-3 text-sm">
              <span className="text-ink-muted">Difference if you close now</span>
              <DifferenceBadge difference={(Math.round(Number(counted) * 100) - Math.round(t.expected_cash * 100)) / 100} currency={currency} />
            </div>
          )}
          <div className="mt-5">
            <Button variant="primary" onClick={close} disabled={busy || !validCount}>
              {busy ? "Closing..." : "Close shift"}
            </Button>
          </div>
        </>
      ) : (
        <p className="mt-3 text-sm text-ink-muted">A manager or the owner counts the drawer and closes the shift.</p>
      )}
      {err}
    </Card>
  );
}

export function ShiftList({ rows, currency }: { rows: ShiftListRow[]; currency: string }) {
  const money = (n: number) => formatMoney(n, currency);
  return (
    <Card className="mt-4">
      <CardHeader title="Past shifts" hint="Last 50" />
      {rows.length === 0 ? (
        <EmptyState icon={<Banknote className="size-5" />} title="No closed shifts yet" message="Closed shifts and their cash count show here." />
      ) : (
        <div className="overflow-x-auto">
          <table className="table-cards w-full text-left text-sm sm:min-w-[640px]">
            <thead className="text-xs text-ink-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">Opened</th>
                <th className="py-2 pr-3 font-medium">Closed</th>
                <th className="py-2 pr-3 text-right font-medium">Float</th>
                <th className="py-2 pr-3 text-right font-medium">Expected</th>
                <th className="py-2 pr-3 text-right font-medium">Counted</th>
                <th className="py-2 pr-3 font-medium">Difference</th>
                <th className="py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-line align-top">
                  <td data-label="Opened" className="py-2 pr-3">
                    <div>
                      {r.openedAt}
                      <div className="text-xs text-ink-faint">{r.openedBy}</div>
                    </div>
                  </td>
                  <td data-label="Closed" className="py-2 pr-3">
                    <div>
                      {r.closedAt}
                      <div className="text-xs text-ink-faint">{r.closedBy}</div>
                      {r.notes && <div className="text-xs text-ink-faint">{r.notes}</div>}
                    </div>
                  </td>
                  <td data-label="Float" className="py-2 pr-3 text-right">{money(r.openingFloat)}</td>
                  <td data-label="Expected" className="py-2 pr-3 text-right">{money(r.expected)}</td>
                  <td data-label="Counted" className="py-2 pr-3 text-right">{money(r.counted)}</td>
                  <td data-label="Difference" className="py-2 pr-3">
                    <DifferenceBadge difference={r.difference} currency={currency} />
                  </td>
                  <td className="py-2">
                    <a className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-ink underline" href={`/dashboard/print/shift/${r.id}`} target="_blank" rel="noopener">
                      Z-report
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
