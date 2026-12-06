"use client";

import { useState } from "react";
import { Receipt, Wallet, WifiOff } from "lucide-react";
import { Badge, Button } from "@/components/ui";
import { maxAmountFor } from "@/lib/money";
import { can } from "@/lib/permissions";
import { PAID_FROM, PAID_FROM_LABELS, todayKey, type PaidFrom } from "@/lib/expenses";
import { useOffline } from "../offline/offline-provider";
import { ErrorNote, Modal } from "./dialogs";
import { FIELD } from "./pay-methods";

// P10b: what works offline besides orders: shift open/close and a new expense, queued on this
// device and sent in order (shift open, orders/payments, expenses, shift close). The server
// checks the role and works out expected cash when the close arrives. Everything else that
// changes money or settings needs the internet, and says so in one line.

/** One line: what needs the internet (shown on the POS while offline). */
export const NEEDS_INTERNET =
  "Needs internet: split bill, move or merge tables, hold, delivery, cancel/void/refund, menu, settings, staff, new bookings, editing expenses.";

const twoDecimals = (n: number) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6;

function AmountDialog({
  title,
  help,
  cta,
  currency,
  allowZero,
  onSave,
  onClose,
}: {
  title: string;
  help: string;
  cta: string;
  currency: string;
  allowZero: boolean;
  onSave: (amount: number, notes: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = Number(amount);
  const valid = amount.trim() !== "" && Number.isFinite(n) && (allowZero ? n >= 0 : n > 0) && twoDecimals(n) && n <= maxAmountFor(currency);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-3 px-5 py-5">
        <p className="text-sm text-ink-muted">{help}</p>
        <input className={FIELD} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" aria-label="Amount" />
        <input className={FIELD} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="Note (optional)" aria-label="Note" />
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button
          variant="primary"
          size="lg"
          className="w-full"
          disabled={!valid || busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onSave(n, notes.trim() || null);
              onClose();
            } catch {
              setError("Could not save it on this device. Try again.");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Saving..." : cta}
        </Button>
      </div>
    </Modal>
  );
}

function ExpenseDialog({ currency, onClose }: { currency: string; onClose: () => void }) {
  const off = useOffline();
  const cats = off?.snapshot?.expenseCategories ?? [];
  const [categoryId, setCategoryId] = useState(cats[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [paidFrom, setPaidFrom] = useState<PaidFrom>("drawer_cash");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const n = Number(amount);
  const valid = !!categoryId && amount.trim() !== "" && n > 0 && twoDecimals(n) && n <= maxAmountFor(currency);
  async function save() {
    if (!off || !valid) return;
    setBusy(true);
    setError(null);
    try {
      const tz = off.snapshot?.timeZone ?? "Europe/London";
      await off.enqueueExpense({
        expense_date: todayKey(new Date(), tz),
        category_id: categoryId,
        category_name: cats.find((c) => c.id === categoryId)?.name ?? "",
        description: description.trim(),
        amount: n,
        paid_from: paidFrom,
      });
      onClose();
    } catch {
      setError("Could not save it on this device. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="New expense (offline)" onClose={onClose}>
      <div className="space-y-3 px-5 py-5">
        <p className="text-sm text-ink-muted">Saved on this device and added when the internet is back. Changing or voiding an expense needs the internet.</p>
        <select className={FIELD} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} aria-label="Category">
          {cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <input className={FIELD} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" aria-label="Amount" />
        <input className={FIELD} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder="What for (optional)" aria-label="Description" />
        <select className={FIELD} value={paidFrom} onChange={(e) => setPaidFrom(e.target.value as PaidFrom)} aria-label="Paid from">
          {PAID_FROM.map((p) => (
            <option key={p} value={p}>
              {PAID_FROM_LABELS[p]}
            </option>
          ))}
        </select>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button variant="primary" size="lg" className="w-full" disabled={!valid || busy} onClick={save}>
          {busy ? "Saving..." : "Save expense (offline)"}
        </Button>
      </div>
    </Modal>
  );
}

/** The POS strip shown while offline: shift state, open/close shift, add expense, and what needs the internet. */
export function OfflineTools({ currency }: { currency: string }) {
  const off = useOffline();
  const [dialog, setDialog] = useState<null | "open" | "close" | "expense">(null);
  if (!off || off.online) return null;
  const snap = off.snapshot;
  const role = snap?.role ?? "staff";
  const shift = off.localShift;
  const canClose = can(role, "close_shift");
  const canExpense = can(role, "manage_expenses") && (snap?.expenseCategories.length ?? 0) > 0;

  return (
    <section aria-label="Offline tools" className="mb-4 space-y-2 rounded-2xl border border-line bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <WifiOff size={16} aria-hidden />
        <span className="font-semibold">Offline tools</span>
        <Badge tone={shift.open ? "ready" : "preparing"} dot>
          {shift.open ? "Shift open" : "No shift open"}
          {shift.unsentChange ? " · on this device, not sent" : ""}
        </Badge>
        <span className="ml-auto flex flex-wrap gap-2">
          {!shift.open && (
            <Button onClick={() => setDialog("open")}>
              <Wallet size={15} aria-hidden /> Open shift
            </Button>
          )}
          {shift.open && canClose && (
            <Button onClick={() => setDialog("close")}>
              <Wallet size={15} aria-hidden /> Close shift
            </Button>
          )}
          {canExpense && (
            <Button onClick={() => setDialog("expense")}>
              <Receipt size={15} aria-hidden /> Add expense
            </Button>
          )}
        </span>
      </div>
      {snap?.requireShift && !shift.open && (
        <p className="text-xs text-danger">This restaurant takes orders and payments only in an open shift: open a shift first.</p>
      )}
      <p className="text-xs text-ink-faint">{NEEDS_INTERNET}</p>

      {dialog === "open" && (
        <AmountDialog
          title="Open shift (offline)"
          help="Count the cash in the drawer. The shift opens on the server when the internet is back; if another device already opened one, staff will see it to check."
          cta="Open shift"
          currency={currency}
          allowZero
          onSave={async (amount, notes) => void (await off.enqueueShift({ action: "open", amount, notes }))}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "close" && (
        <AmountDialog
          title="Close shift (offline)"
          help="Count the cash in the drawer. The expected cash and the difference are worked out on the server, after every offline payment and expense taken before this close has been sent."
          cta="Close shift"
          currency={currency}
          allowZero
          onSave={async (amount, notes) => void (await off.enqueueShift({ action: "close", amount, notes }))}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "expense" && <ExpenseDialog currency={currency} onClose={() => setDialog(null)} />}
    </section>
  );
}
