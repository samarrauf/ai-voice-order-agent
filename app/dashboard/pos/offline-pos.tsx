"use client";

import { useState } from "react";
import { CloudOff, Printer, TriangleAlert } from "lucide-react";
import { Badge, Button, cn } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import { printBillHref } from "@/lib/print-links";
import {
  OFFLINE_METHODS,
  balanceOf,
  needsRoleEntries,
  needsRoleText,
  offlineReceiptText,
  type OfflineMethod,
  type OfflineOrderEntry,
  type QueueEntry,
} from "@/lib/offline-queue";
import { useDialogs } from "../confirm-dialog";
import { useOffline, type ReviewRow } from "../offline/offline-provider";
import { ErrorNote, Modal, Stepper } from "./dialogs";
import { OPTION_LABELS, type ReviewOption } from "@/lib/offline-review";
import { ROLE_LABELS } from "@/lib/permissions";
import { FIELD } from "./pay-methods";

// P10 offline POS pieces: the "saved offline" popup, the offline payment form, the 80mm text
// receipt (from the queued data only) and the "Offline orders" panel with the review list.
// Every number shown here is either the provisional offline bill (lib/offline-pricing.ts) or
// what the server answered. Nothing here has cost or profit.

const METHOD_LABEL: Record<OfflineMethod, string> = { cash: "Cash", card: "Card", other: "Other" };

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Prints plain text on an 80mm roll through a hidden frame (works with no internet). */
export function printReceiptText(text: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) return;
  doc.open();
  doc.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>Receipt</title><style>@page{size:80mm auto;margin:3mm}body{margin:0}pre{font:12px/1.35 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;width:74mm;margin:0;color:#000}</style></head><body><pre>${escapeHtml(text)}</pre></body></html>`,
  );
  doc.close();
  setTimeout(() => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  }, 150);
}

function useReceipt(currency: string) {
  const off = useOffline();
  return (entry: OfflineOrderEntry) =>
    printReceiptText(offlineReceiptText(entry, off?.snapshot?.restaurantName ?? "", currency, off?.snapshot?.timeZone ?? undefined));
}

/** Cash / card / other for an offline order. Saved on the device; the server records it on sync (by its own key). */
function OfflinePaymentForm({ entry, currency, onDone }: { entry: OfflineOrderEntry; currency: string; onDone: (e: OfflineOrderEntry) => void }) {
  const off = useOffline();
  const balance = balanceOf(entry);
  const [method, setMethod] = useState<OfflineMethod>("cash");
  const [amount, setAmount] = useState(balance.toFixed(2));
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const n = Number(amount);
  const valid = n > 0 && Math.round(n * 100) <= Math.round(balance * 100) && Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
  // P10b: the restaurant takes payments only in an open shift: offline too (this device's view).
  const shiftNeeded = !!off?.snapshot?.requireShift && !off.localShift.open;

  async function save() {
    if (!off || !valid || busy || shiftNeeded) return;
    setBusy(true);
    setError(null);
    try {
      const next = await off.addPayment(entry.key, { method, amount: n, reference: reference.trim() || null });
      if (next && next.kind === "order") onDone(next);
      else setError("This offline order is no longer on this device.");
    } catch {
      setError("Could not save the payment on this device. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Payment method">
        {OFFLINE_METHODS.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={method === m}
            onClick={() => setMethod(m)}
            className={cn(
              "min-h-11 rounded-xl border text-sm font-semibold",
              method === m ? "border-brand-line bg-brand-tint text-brand-ink" : "border-line bg-raised",
            )}
          >
            {METHOD_LABEL[m]}
          </button>
        ))}
      </div>
      <input className={FIELD} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
      <input className={FIELD} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} placeholder="Reference (optional)" aria-label="Reference" />
      {!valid && amount !== "" && <p className="text-xs text-ink-faint">Up to {formatMoney(balance, currency)}, at most 2 decimals.</p>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {shiftNeeded && <ErrorNote>This restaurant takes payments only in an open shift. Open a shift first (Offline tools: Open shift).</ErrorNote>}
      <Button variant="primary" size="lg" className="w-full" disabled={!valid || busy || shiftNeeded} onClick={save}>
        {busy ? "Saving..." : `Save ${METHOD_LABEL[method].toLowerCase()} payment (offline)`}
      </Button>
    </div>
  );
}

/** After "Save offline": the local number, the provisional total, receipt and payment. */
export function OfflineSentDialog({ entry: first, currency, onClose }: { entry: OfflineOrderEntry; currency: string; onClose: () => void }) {
  const [entry, setEntry] = useState(first);
  const [paying, setPaying] = useState(false);
  const print = useReceipt(currency);
  const balance = balanceOf(entry);
  return (
    <Modal title="Saved offline" onClose={onClose}>
      <div className="flex flex-col items-center px-5 pb-4 pt-7 text-center">
        <span className="flex size-14 items-center justify-center rounded-full border border-line bg-raised">
          <CloudOff size={26} aria-hidden />
        </span>
        <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint">Offline order</p>
        <p className="mt-1 font-display text-4xl font-semibold tabular-nums tracking-tight">{entry.localNumber}</p>
        <p className="mt-2 text-sm text-ink-muted">
          {entry.where} · <span className="font-semibold tabular-nums text-ink">{formatMoney(entry.bill.total, currency)}</span>
          {entry.payments.length > 0 && <> · balance {formatMoney(balance, currency)}</>}
        </p>
        <p className="mt-3 max-w-sm text-xs leading-relaxed text-ink-faint">
          Saved on this device. It is sent when the internet is back; the real order number and the final bill come then. The kitchen ticket is
          not printed offline: tell the kitchen or hand them the receipt.
        </p>
      </div>
      {paying ? (
        <div className="px-5 pb-4">
          <OfflinePaymentForm
            entry={entry}
            currency={currency}
            onDone={(e) => {
              setEntry(e);
              setPaying(false);
            }}
          />
        </div>
      ) : null}
      <div className="flex shrink-0 flex-wrap gap-3 border-t border-line px-5 py-4">
        <Button size="lg" onClick={() => print(entry)}>
          <Printer size={17} aria-hidden />
          Receipt
        </Button>
        <Button size="lg" onClick={onClose}>
          New order
        </Button>
        {balance > 0 && !paying && (
          <Button variant="primary" size="lg" className="flex-1" onClick={() => setPaying(true)}>
            Take payment
          </Button>
        )}
      </div>
    </Modal>
  );
}

const STATUS: Record<QueueEntry["status"], { label: string; tone: "preparing" | "ready" | "danger" }> = {
  pending: { label: "Waiting to send", tone: "preparing" },
  synced: { label: "Sent", tone: "ready" },
  needs_review: { label: "Needs review", tone: "danger" },
  rejected: { label: "Refused", tone: "danger" },
};

/** One line of the device queue, whatever its kind. */
function entryTitle(e: QueueEntry, currency: string): { title: string; detail: string } {
  switch (e.kind) {
    case "order":
      return { title: e.localNumber, detail: `${e.where} · ${formatMoney(e.bill.total, currency)}` };
    case "payment":
      return { title: `Payment · ${e.orderNumber}`, detail: `${METHOD_LABEL[e.payment.method]} ${formatMoney(e.payment.amount, currency)}` };
    case "shift":
      return e.action === "open"
        ? { title: "Shift open", detail: `Float ${formatMoney(e.amount, currency)}` }
        : {
            title: "Shift close",
            detail: `Counted ${formatMoney(e.amount, currency)}${typeof e.difference === "number" ? ` · difference ${formatMoney(e.difference, currency)}` : ""}`,
          };
    case "expense":
      return { title: `Expense · ${e.expense.category_name}`, detail: `${e.expense.description || "—"} · ${formatMoney(e.expense.amount, currency)}` };
  }
}

const REVIEW_TITLE: Record<ReviewRow["kind"], (r: ReviewRow) => string> = {
  order: (r) => `${r.local_number} needs review`,
  shift_open: () => "Offline shift open needs review",
  shift_close: () => "Offline shift close needs review",
  expense: () => "Offline expense needs review",
};

/** "Choose another table": a free table on the server now, and the party size. */
function OtherTableDialog({ row, onPick, onClose }: { row: ReviewRow; onPick: (tableId: string, party: number) => void; onClose: () => void }) {
  const off = useOffline();
  const [tableId, setTableId] = useState<string | null>(null);
  const [party, setParty] = useState(2);
  const free = off?.freeTables ?? [];
  const chosen = free.find((t) => t.id === tableId) ?? null;
  return (
    <Modal title={`Another table for ${row.local_number}`} onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {free.length === 0 ? (
          <p className="text-sm text-ink-muted">No table is free right now. Add it to the table&apos;s bill instead, or wait for a table.</p>
        ) : (
          <ul className="grid grid-cols-3 gap-2">
            {free.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  aria-pressed={tableId === t.id}
                  onClick={() => {
                    setTableId(t.id);
                    setParty((p) => Math.min(p, t.seats));
                  }}
                  className={cn("w-full rounded-xl border p-3 text-left", tableId === t.id ? "border-brand-line bg-brand-tint" : "border-line bg-raised")}
                >
                  <span className="text-lg font-bold">{t.number}</span>
                  <span className="block text-xs text-ink-faint">{t.seats} seats</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {chosen && (
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm font-semibold">How many people?</p>
            <Stepper label="Party size" value={party} max={chosen.seats} onChange={setParty} />
          </div>
        )}
      </div>
      <div className="flex shrink-0 gap-3 border-t border-line px-5 py-4">
        <Button size="lg" onClick={onClose}>
          Back
        </Button>
        <Button variant="primary" size="lg" className="flex-1" disabled={!chosen} onClick={() => chosen && onPick(chosen.id, party)}>
          {chosen ? `Put it on table ${chosen.number}` : "Choose a table"}
        </Button>
      </div>
    </Modal>
  );
}

/** The POS panel: this device's offline queue (orders, payments, shift, expenses) and the server's review list. */
export function OfflineQueuePanel({ currency }: { currency: string }) {
  const off = useOffline();
  const { confirm } = useDialogs();
  const print = useReceipt(currency);
  const [paying, setPaying] = useState<OfflineOrderEntry | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [moving, setMoving] = useState<ReviewRow | null>(null);
  if (!off) return null;
  const shown = off.entries.slice(0, 12);
  // B9b: items this login may not send (e.g. a manager's shift close on a waiter's login).
  const waitingForRole = needsRoleEntries(off.entries, off.restaurantId);
  if (shown.length === 0 && off.reviews.length === 0) return null;

  async function resolve(r: ReviewRow, decision: ReviewOption, table?: { id: string; party: number }) {
    if (!off || busyKey) return;
    if (decision === "discard") {
      const ok = await confirm({
        title: "Discard offline order?",
        message: `Discard offline order ${r.local_number}? No order is made. Do this only if it was entered again by hand or never happened.`,
        confirmLabel: "Discard",
        danger: true,
      });
      if (!ok) return;
    }
    setBusyKey(r.client_key);
    setMessage(null);
    try {
      const res = await fetch("/api/staff/offline-sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "resolve",
          restaurant_id: off.restaurantId,
          client_key: r.client_key,
          decision,
          ...(table ? { table_id: table.id, party_size: table.party } : {}),
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        if (decision === "create" || decision === "other_table" || decision === "add_to_table")
          setMessage(
            `${r.local_number} is now ${decision === "add_to_table" ? "on" : ""} order ${json.order_number} (${formatMoney(json.total, currency)}).${json.payments_not_recorded ? ` Payment NOT recorded (${json.payments_not_recorded}): take it on that order.` : ""}`,
          );
        else setMessage(`${r.local_number}: ${decision === "discard" ? "discarded" : "marked as checked"}.`);
      } else if (res.status === 401) setMessage("You were logged out. Log in again.");
      else setMessage(typeof json?.error === "string" ? json.error : "Could not do that. Try again.");
    } catch {
      off.reportNetwork(false);
      setMessage("Network problem. Try again when online.");
    } finally {
      setBusyKey(null);
      await off.refreshReviews();
    }
  }

  const label = (r: ReviewRow, o: ReviewOption) =>
    o === "add_to_table" && r.table ? `Add to table ${r.table.number}'s bill` : o === "checked" && r.kind === "order" ? "Payment taken by hand: mark checked" : OPTION_LABELS[o];

  return (
    <section id="offline-review" aria-label="Offline orders" className="mb-5 space-y-3 rounded-2xl border border-line bg-surface p-4">
      <h2 className="flex items-center gap-2 text-sm font-bold">
        <CloudOff size={16} aria-hidden />
        Offline items on this device
      </h2>
      {message && <p className="rounded-xl bg-sage/15 px-3 py-2 text-sm">{message}</p>}

      {waitingForRole.length > 0 && (
        <div role="status" className="rounded-xl border border-highlight/40 bg-highlight/10 p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2 font-semibold">
            <TriangleAlert size={15} aria-hidden />
            {[...new Set(waitingForRole.map((e) => needsRoleText(e.needsRole!)))].join(" · ")}
          </p>
          <p className="mt-1 text-ink-muted">
            Saved on this device and kept safe. This login cannot send them; log in on this device with that role and they are sent. Everything else keeps syncing.
          </p>
          <ul className="mt-2 space-y-1">
            {waitingForRole.map((e) => (
              <li key={e.key} className="tabular-nums">
                {entryTitle(e, currency).title} <span className="text-ink-muted">{entryTitle(e, currency).detail}</span>
                {e.queuedBy && <span className="text-xs text-ink-faint"> · queued by {e.queuedBy.username ?? ROLE_LABELS[e.queuedBy.role].toLowerCase()}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {off.reviews.length > 0 && (
        <ul className="space-y-2">
          {off.reviews.map((r) => (
            <li key={r.client_key} className="rounded-xl border border-danger/40 bg-danger/5 p-3 text-sm">
              <p className="flex flex-wrap items-center gap-2 font-semibold">
                <TriangleAlert size={15} aria-hidden className="text-danger" />
                {REVIEW_TITLE[r.kind](r)}
                {r.order_number && <span className="font-normal text-ink-muted">· order {r.order_number}</span>}
                {r.table && <span className="font-normal text-ink-muted">· table {r.table.number}</span>}
                {r.device && <span className="font-normal text-ink-faint">· device {r.device}</span>}
              </p>
              <p className="mt-1 text-ink-muted">{r.review_reason}</p>
              <p className="mt-1 tabular-nums">
                {r.kind === "order" ? "Offline total" : "Amount"} {formatMoney(r.client_total, currency)}
                {r.kind === "order" && r.server_total !== null && <> · today {formatMoney(r.server_total, currency)}</>}
                {r.payments.length > 0 && <> · paid offline {r.payments.map((p) => `${formatMoney(p.amount, currency)} ${p.method}`).join(", ")}</>}
              </p>
              {r.lines.length > 0 && (
                <p className="mt-1 text-xs text-ink-faint">{r.lines.map((l) => `${l.quantity} x ${l.name}${l.sizeName ? ` (${l.sizeName})` : ""}`).join(", ")}</p>
              )}
              {r.description && <p className="mt-1 text-xs text-ink-faint">{r.description}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {r.options.map((o, i) => (
                  <Button
                    key={o}
                    variant={i === 0 && o !== "discard" ? "primary" : undefined}
                    disabled={!off.online || busyKey === r.client_key}
                    onClick={() => (o === "other_table" ? setMoving(r) : resolve(r, o))}
                  >
                    {label(r, o)}
                  </Button>
                ))}
                {r.options.length === 0 && <span className="text-xs text-ink-faint">An owner or manager has to deal with this one.</span>}
              </div>
            </li>
          ))}
        </ul>
      )}

      {shown.length > 0 && (
        <ul className="divide-y divide-line">
          {shown.map((e) => {
            const t = entryTitle(e, currency);
            return (
              <li key={e.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-sm">
                <span className="font-semibold tabular-nums">
                  {t.title}
                  {e.kind === "order" && e.serverOrderNumber && <span className="font-normal text-ink-muted"> → {e.serverOrderNumber}</span>}
                </span>
                <span className="tabular-nums text-ink-muted">{t.detail}</span>
                <Badge tone={STATUS[e.status].tone} dot>
                  {STATUS[e.status].label}
                </Badge>
                {e.lastError && e.status !== "synced" && <span className="w-full text-xs text-ink-faint">{e.lastError}</span>}
                <span className="ml-auto flex gap-2">
                  {e.kind === "order" && <Button onClick={() => print(e)}>Receipt</Button>}
                  {e.kind === "order" && e.serverOrderId && off.online && (
                    <a href={printBillHref(e.serverOrderId)} target="_blank" rel="noopener" className="inline-flex min-h-9 items-center rounded-xl border border-line px-3 text-sm font-semibold">
                      Final bill
                    </a>
                  )}
                  {e.kind === "order" && e.status !== "rejected" && balanceOf(e) > 0 && <Button onClick={() => setPaying(e)}>Take payment</Button>}
                  {e.status === "rejected" && <Button onClick={() => off.removeEntry(e.key)}>Remove</Button>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {off.pending > 0 && off.online && (
        <Button disabled={off.syncing} onClick={() => off.syncNow()}>
          {off.syncing ? "Sending..." : "Send now"}
        </Button>
      )}

      {paying && (
        <Modal title={`Payment · ${paying.localNumber}`} onClose={() => setPaying(null)}>
          <div className="px-5 py-5">
            <p className="mb-3 text-sm text-ink-muted">
              Balance {formatMoney(balanceOf(paying), currency)} of {formatMoney(paying.bill.total, currency)}. Saved on this device and recorded on the
              order when it reaches the server.
            </p>
            <OfflinePaymentForm entry={paying} currency={currency} onDone={() => setPaying(null)} />
          </div>
        </Modal>
      )}
      {moving && (
        <OtherTableDialog
          row={moving}
          onClose={() => setMoving(null)}
          onPick={(id, party) => {
            const r = moving;
            setMoving(null);
            void resolve(r, "other_table", { id, party });
          }}
        />
      )}
    </section>
  );
}
