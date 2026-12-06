"use client";

import { useState } from "react";
import { CloudOff, Printer, TriangleAlert } from "lucide-react";
import { Badge, Button, cn } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import { printBillHref } from "@/lib/print-links";
import {
  OFFLINE_METHODS,
  balanceOf,
  offlineReceiptText,
  type OfflineMethod,
  type OfflineOrderEntry,
  type QueueEntry,
} from "@/lib/offline-queue";
import { useOffline, type ReviewRow } from "../offline/offline-provider";
import { ErrorNote, Modal } from "./dialogs";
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

  async function save() {
    if (!off || !valid || busy) return;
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
      <Button variant="primary" size="lg" className="w-full" disabled={!valid || busy} onClick={save}>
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

/** The POS panel: this device's offline orders/payments and the server's review list. */
export function OfflineQueuePanel({ currency }: { currency: string }) {
  const off = useOffline();
  const print = useReceipt(currency);
  const [paying, setPaying] = useState<OfflineOrderEntry | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  if (!off) return null;
  const shown = off.entries.slice(0, 12);
  if (shown.length === 0 && off.reviews.length === 0) return null;

  async function resolve(r: ReviewRow, decision: "create" | "discard" | "checked") {
    if (!off || busyKey) return;
    if (decision === "discard" && !window.confirm(`Discard offline order ${r.local_number}? No order is made. Do this only if it was entered again by hand or never happened.`)) return;
    setBusyKey(r.client_key);
    setMessage(null);
    try {
      const res = await fetch("/api/staff/offline-sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "resolve", restaurant_id: off.restaurantId, client_key: r.client_key, decision }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        if (decision === "create")
          setMessage(
            `${r.local_number} is now order ${json.order_number} (${formatMoney(json.total, currency)}).${json.payments_not_recorded ? ` Payment NOT recorded (${json.payments_not_recorded}): take it on that order.` : ""}`,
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

  return (
    <section id="offline-review" aria-label="Offline orders" className="mb-5 space-y-3 rounded-2xl border border-line bg-surface p-4">
      <h2 className="flex items-center gap-2 text-sm font-bold">
        <CloudOff size={16} aria-hidden />
        Offline orders on this device
      </h2>
      {message && <p className="rounded-xl bg-sage/15 px-3 py-2 text-sm">{message}</p>}

      {off.reviews.length > 0 && (
        <ul className="space-y-2">
          {off.reviews.map((r) => (
            <li key={r.client_key} className="rounded-xl border border-danger/40 bg-danger/5 p-3 text-sm">
              <p className="flex flex-wrap items-center gap-2 font-semibold">
                <TriangleAlert size={15} aria-hidden className="text-danger" />
                {r.local_number} needs review
                {r.order_number && <span className="font-normal text-ink-muted">· order {r.order_number}</span>}
              </p>
              <p className="mt-1 text-ink-muted">{r.review_reason}</p>
              <p className="mt-1 tabular-nums">
                Offline total {formatMoney(r.client_total, currency)}
                {r.server_total !== null && <> · today {formatMoney(r.server_total, currency)}</>}
                {r.payments.length > 0 && <> · paid offline {r.payments.map((p) => `${formatMoney(p.amount, currency)} ${p.method}`).join(", ")}</>}
              </p>
              <p className="mt-1 text-xs text-ink-faint">
                {r.lines.map((l) => `${l.quantity} x ${l.name}${l.sizeName ? ` (${l.sizeName})` : ""}`).join(", ")}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {r.order_id ? (
                  <Button disabled={!off.online || busyKey === r.client_key} onClick={() => resolve(r, "checked")}>
                    Payment taken by hand: mark checked
                  </Button>
                ) : (
                  <>
                    <Button variant="primary" disabled={!off.online || busyKey === r.client_key} onClick={() => resolve(r, "create")}>
                      Create at today&apos;s price
                    </Button>
                    <Button disabled={!off.online || busyKey === r.client_key} onClick={() => resolve(r, "discard")}>
                      Discard (manager)
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {shown.length > 0 && (
        <ul className="divide-y divide-line">
          {shown.map((e) => (
            <li key={e.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2 text-sm">
              <span className="font-semibold tabular-nums">
                {e.kind === "order" ? e.localNumber : `Payment · ${e.orderNumber}`}
                {e.kind === "order" && e.serverOrderNumber && <span className="font-normal text-ink-muted"> → {e.serverOrderNumber}</span>}
              </span>
              <span className="tabular-nums text-ink-muted">
                {e.kind === "order" ? `${e.where} · ${formatMoney(e.bill.total, currency)}` : `${METHOD_LABEL[e.payment.method]} ${formatMoney(e.payment.amount, currency)}`}
              </span>
              <Badge tone={STATUS[e.status].tone} dot>
                {STATUS[e.status].label}
              </Badge>
              {e.lastError && e.status !== "synced" && <span className="w-full text-xs text-ink-faint">{e.lastError}</span>}
              <span className="ml-auto flex gap-2">
                {e.kind === "order" && (
                  <Button onClick={() => print(e)}>
                    Receipt
                  </Button>
                )}
                {e.kind === "order" && e.serverOrderId && off.online && (
                  <a href={printBillHref(e.serverOrderId)} target="_blank" rel="noopener" className="inline-flex min-h-9 items-center rounded-xl border border-line px-3 text-sm font-semibold">
                    Final bill
                  </a>
                )}
                {e.kind === "order" && e.status !== "rejected" && balanceOf(e) > 0 && (
                  <Button onClick={() => setPaying(e)}>
                    Take payment
                  </Button>
                )}
                {e.status === "rejected" && (
                  <Button onClick={() => off.removeEntry(e.key)}>
                    Remove
                  </Button>
                )}
              </span>
            </li>
          ))}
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
    </section>
  );
}
