"use client";

import { useState } from "react";
import { Button, cn } from "@/components/ui";
import { PaymentStatusBadge } from "@/components/ui/payment-status-badge";
import { formatMoney } from "@/lib/money";
import { PrintButtons } from "../print-buttons";
import { ThankYouPanel } from "../thankyou-button";
import { ErrorNote, Modal, type SentOrder } from "./dialogs";
import { FIELD, METHODS, type Method } from "./pay-methods";
import { SplitBill } from "./split-bill";
import { useOffline } from "../offline/offline-provider";

const SHIFT_REQUIRED_TEXT = "No shift is open. Open a shift first (Shifts page), then take the payment.";

type PayState = { status: string; paid: number; balance: number };
const field = FIELD;

/**
 * "Take payment" for a just-sent order. One payment at a time; if the customer
 * pays in parts, the form comes back for the rest. THE MONEY RULE: the amount
 * still owed, the paid amount and the status are always what the server
 * answered. This screen only sends what was handed over (method, amount).
 */
export function PaymentDialog({
  order,
  restaurantId,
  currency,
  onBack,
  onClose,
  alreadyPaid = 0,
  onPaid,
}: {
  /** Money already taken on this order (Tables page: a part-paid order). Default 0 = a fresh order. */
  alreadyPaid?: number;
  /** Called when the server says the order is now fully paid. */
  onPaid?: () => void;
  order: SentOrder;
  restaurantId: string;
  currency: string;
  onBack: () => void;
  onClose: () => void;
}) {
  // `order.total` is the total the server saved when the order was created.
  const startBalance = Math.max(0, Math.round(order.total * 100) - Math.round(alreadyPaid * 100)) / 100;
  const [state, setState] = useState<PayState>({ status: alreadyPaid > 0 ? "partial" : "unpaid", paid: alreadyPaid, balance: startBalance });
  const [method, setMethod] = useState<Method>("cash");
  const [amount, setAmount] = useState(startBalance.toFixed(2));
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One fresh key per payment. A double click re-sends the SAME key, so the
  // server records it only once; a new key is made after each successful payment.
  const [key, setKey] = useState(() => crypto.randomUUID());
  // B4c: the Split bill screen inside this same popup.
  const [splitting, setSplitting] = useState(false);
  // P10: no internet. The payment is saved on this device with THIS key and recorded when back online
  // (record_payment_tx dedupes by key, so a request that did reach the server is never taken twice).
  const off = useOffline();
  const offline = !!off && !off.online;
  const [savedOffline, setSavedOffline] = useState<string | null>(null);
  const [netFailed, setNetFailed] = useState(false);

  async function queueOffline() {
    if (!off || busy) return;
    if (method === "online") {
      setError("Online payments need the internet. Use cash, card or other.");
      return;
    }
    const n = Number(amount);
    if (!(n > 0) || Math.round(n * 100) > Math.round(state.balance * 100)) {
      setError("That is more than the amount still owed.");
      return;
    }
    setBusy(true);
    try {
      await off.enqueuePayment({ orderId: order.orderId, orderNumber: order.orderNumber, method, amount: n, reference: reference.trim() || null, key });
      setSavedOffline(`${formatMoney(n, currency)} (${method}) saved on this device. It is recorded on order ${order.orderNumber} when the internet is back.`);
      setError(null);
      setNetFailed(false);
      setKey(crypto.randomUUID());
    } catch {
      setError("Could not save the payment on this device. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    if (offline) return queueOffline();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/staff/record-payment", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          restaurant_id: restaurantId,
          order_id: order.orderId,
          method,
          amount: Number(amount),
          reference: reference.trim() || null,
          idempotency_key: key,
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setState({ status: json.payment_status, paid: json.paid_amount, balance: json.balance });
        setAmount(Number(json.balance).toFixed(2));
        setReference("");
        setKey(crypto.randomUUID());
        if (json.payment_status === "paid") onPaid?.();
      } else if (res.status === 401) {
        setError("You were logged out. Please log in again.");
      } else if (res.status === 400 && typeof json?.error === "string" && json.error.startsWith("payment is more")) {
        setError("That is more than the amount still owed.");
      } else if (res.status === 400) {
        setError("Check the amount and try again.");
      } else if (res.status === 409 && json?.code === "shift_required") {
        // B6: the restaurant takes payments only while a cash-drawer shift is open.
        setError(SHIFT_REQUIRED_TEXT);
      } else if (res.status === 409) {
        setError("This order cannot take a payment (already paid or cancelled).");
      } else {
        setError("Could not record the payment. Try again.");
      }
    } catch {
      off?.reportNetwork(false);
      setNetFailed(true);
      setError("Network problem. Tap again; the same payment will not be taken twice. No internet? Save it on this device.");
    } finally {
      setBusy(false);
    }
  }

  const paid = state.status === "paid";
  const valid = Number(amount) > 0;

  if (splitting) {
    return (
      <Modal title={`Split bill · ${order.orderNumber}`} onClose={onClose}>
        <SplitBill
          orderId={order.orderId}
          restaurantId={restaurantId}
          currency={currency}
          onPayment={(s) => {
            setState(s);
            setAmount(s.balance.toFixed(2));
            if (s.status === "paid") onPaid?.();
          }}
          onBack={() => setSplitting(false)}
          onClose={onClose}
        />
      </Modal>
    );
  }

  return (
    <Modal title={`Payment · ${order.orderNumber}`} onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <div className="space-y-1.5 rounded-card border border-line bg-raised p-4 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-ink-muted">Order total</span>
            <span className="font-semibold tabular-nums">{formatMoney(order.total, currency)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-ink-muted">Paid so far</span>
            <span className="font-semibold tabular-nums">{formatMoney(state.paid, currency)}</span>
          </div>
          <div className="flex items-center justify-between border-t border-line pt-1.5">
            <span className="flex items-center gap-2 text-ink-muted">
              Still to pay <PaymentStatusBadge status={state.status} />
            </span>
            <span className="text-3xl font-bold tabular-nums text-highlight-ink">{formatMoney(state.balance, currency)}</span>
          </div>
        </div>

        {paid ? (
          <>
            <p className="py-2 text-center text-sm text-ink-muted">This order is fully paid.</p>
            {/* B4d: thank-you + Google review on WhatsApp (staff press Send there). */}
            <ThankYouPanel orderId={order.orderId} />
          </>
        ) : (
          <>
            <div role="group" aria-label="Payment method" className="grid grid-cols-4 gap-2">
              {METHODS.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  aria-pressed={method === m.key}
                  onClick={() => setMethod(m.key)}
                  className={cn(
                    "min-h-14 rounded-xl border text-sm font-semibold transition-colors duration-200",
                    method === m.key ? "border-brand bg-brand text-on-brand" : "border-line bg-raised hover:border-line-strong",
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="decimal"
                aria-label="Amount to take"
                className={cn(field, "text-base font-semibold tabular-nums")}
              />
              <Button onClick={() => setAmount(state.balance.toFixed(2))}>Full balance</Button>
            </div>
            <input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="Reference (optional)"
              aria-label="Payment reference (optional)"
              maxLength={100}
              className={field}
            />
            <p className="text-xs text-ink-faint">Paying in parts? Take the first amount and the form comes back for the rest.</p>
          </>
        )}
        {error && (
          <ErrorNote>
            {error}
            {error === SHIFT_REQUIRED_TEXT && (
              <>
                {" "}
                <a className="font-semibold underline" href="/dashboard/shifts">
                  Open a shift
                </a>
              </>
            )}
          </ErrorNote>
        )}
        {savedOffline && <p className="rounded-xl bg-sage/15 px-3 py-2 text-sm">{savedOffline}</p>}
        {netFailed && off && !paid && (
          <Button className="w-full" onClick={queueOffline} disabled={busy || !valid}>
            Save payment offline
          </Button>
        )}
        {!paid && (
          <Button className="w-full" onClick={() => setSplitting(true)} disabled={busy || offline} title={offline ? "Needs the internet" : undefined}>
            Split bill
          </Button>
        )}
        <PrintButtons orderId={order.orderId} />
      </div>
      <div className="flex shrink-0 gap-3 border-t border-line px-5 py-4">
        {paid ? (
          <Button variant="primary" size="lg" className="flex-1" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button size="lg" onClick={state.paid > 0 ? onClose : onBack} disabled={busy}>
              {state.paid > 0 ? "Later" : "Back"}
            </Button>
            <Button variant="primary" size="lg" className="flex-1" onClick={pay} disabled={busy || !valid}>
              {busy ? "Saving..." : `${offline ? "Save offline" : "Take"} ${valid ? formatMoney(Number(amount), currency) : "payment"}`}
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}
