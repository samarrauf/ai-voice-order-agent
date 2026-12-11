"use client";

import { cloneElement, useEffect, useRef, useState } from "react";
import { Minus, Plus, ShoppingBag, Trash2, X } from "lucide-react";
import {
  availableTypes,
  belowMinimum,
  buildLineInput,
  confirmationFor,
  createSubmitter,
  deliveryFeeFor,
  emptyForm,
  estimateSummary,
  extrasForSize,
  hasErrors,
  hasUnavailable,
  lineTotalPence,
  needsDialog,
  ORDER_TYPE_LABEL,
  paymentText,
  pence,
  validateForm,
  type CheckoutForm,
  type EnabledOptions,
  type Failure,
  type FormErrors,
  type ItemChoice,
  type OrderType,
} from "@/lib/web-order";
import { useOrder } from "./order-provider";

// The customer-facing parts of D4: the Add button on every menu row, the size/extras dialog, the floating cart
// button, and the cart -> order type -> details -> review -> confirmation sheet. All dialogs are native <dialog>
// elements (focus stays inside, Escape closes, the page behind is inert), styled in order.css in the Olive colours.

/** Opens a native <dialog> while `open` is true and calls onClose when it closes (Escape, backdrop, button). */
function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const handler = () => close.current();
    d.addEventListener("close", handler);
    return () => d.removeEventListener("close", handler);
  }, []);
  return ref;
}

// ---------------------------------------------------------------------
// Add button + the dialog for size / extras
// ---------------------------------------------------------------------

export function AddButton({ choice }: { choice: ItemChoice }) {
  const order = useOrder();
  if (!order || !order.options || !order.options.enabled) return null;
  const onClick = () => {
    if (needsDialog(choice)) return order.openItem(choice);
    const input = buildLineInput(choice, choice.sizes[0]?.label ?? null, [], 1, "");
    if (input) order.add(input);
  };
  return (
    <button type="button" className="ons-ord-add" onClick={onClick} aria-label={`Add ${choice.name} to your order`}>
      <Plus size={15} strokeWidth={2} aria-hidden /> Add
    </button>
  );
}

export function ItemDialog() {
  const order = useOrder();
  const choice = order?.itemDialog ?? null;
  const ref = useDialog(!!choice, () => order?.closeItem());
  return (
    <dialog ref={ref} className="ons-ord-dialog ons-ord-small" aria-labelledby="ons-ord-item-title" onClick={(e) => e.target === ref.current && order?.closeItem()}>
      {choice && order && <ItemForm key={choice.id} choice={choice} />}
    </dialog>
  );
}

function ItemForm({ choice }: { choice: ItemChoice }) {
  const order = useOrder()!;
  const [size, setSize] = useState<string | null>(choice.sizes[0]?.label ?? null);
  const [extras, setExtras] = useState<string[]>([]);
  const [qty, setQty] = useState(1);
  const shown = extrasForSize(choice, size);
  const picked = extras.filter((n) => shown.some((x) => x.name === n));
  const input = buildLineInput(choice, size, picked, qty, "");
  return (
    <form
      method="dialog"
      onSubmit={(e) => {
        e.preventDefault();
        if (input) order.add(input);
        order.closeItem();
      }}
    >
      <header className="ons-ord-head">
        <h2 id="ons-ord-item-title" className="ons-display">
          {choice.name}
        </h2>
        <button type="button" className="ons-ord-icon" onClick={order.closeItem} aria-label="Close">
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="ons-ord-body">
        {choice.sizes.length > 1 && (
          <fieldset className="ons-ord-fieldset">
            <legend>Size</legend>
            {choice.sizes.map((s) => (
              <label key={s.label ?? "one"} className="ons-ord-choice">
                <input type="radio" name="size" checked={size === s.label} onChange={() => setSize(s.label)} />
                <span>{s.label}</span>
                <span className="ons-ord-price">{order.fmt(pence(s.amount))}</span>
              </label>
            ))}
          </fieldset>
        )}
        {shown.length > 0 && (
          <fieldset className="ons-ord-fieldset">
            <legend>Extras (optional)</legend>
            {shown.map((x) => (
              <label key={x.name} className="ons-ord-choice">
                <input
                  type="checkbox"
                  checked={extras.includes(x.name)}
                  onChange={(e) => setExtras((cur) => (e.target.checked ? [...cur, x.name] : cur.filter((n) => n !== x.name)))}
                />
                <span>{x.label}</span>
                <span className="ons-ord-price">+ {order.fmt(pence(x.amount))}</span>
              </label>
            ))}
          </fieldset>
        )}
        <Stepper label={choice.name} qty={qty} onChange={setQty} />
      </div>
      <footer className="ons-ord-foot">
        <button type="submit" className="ons-btn ons-btn-olive ons-ord-wide" disabled={!input}>
          Add to cart{input ? ` · ${order.fmt(input.unitPence * qty)}` : ""}
        </button>
      </footer>
    </form>
  );
}

function Stepper({ label, qty, onChange, min = 1 }: { label: string; qty: number; onChange: (n: number) => void; min?: number }) {
  return (
    <div className="ons-ord-stepper" role="group" aria-label={`Quantity of ${label}`}>
      <button type="button" onClick={() => onChange(qty - 1)} disabled={qty <= min && min > 0} aria-label={`One less ${label}`}>
        <Minus size={16} aria-hidden />
      </button>
      <output aria-live="polite">{qty}</output>
      <button type="button" onClick={() => onChange(qty + 1)} disabled={qty >= 20} aria-label={`One more ${label}`}>
        <Plus size={16} aria-hidden />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------
// The floating cart button
// ---------------------------------------------------------------------

export function CartBar() {
  const order = useOrder();
  if (!order) return null;
  // Ordering switched OFF (options loaded and not enabled): the menu is a plain menu, with no cart bar and no cart / checkout dialog in the page at all.
  if (order.options && !order.options.enabled) return null;
  const visible = order.count > 0 || (order.options?.enabled ?? false);
  return (
    <>
      <p className="ons-ord-live" role="status" aria-live="polite">
        {order.announcement}
      </p>
      {visible && order.count > 0 && (
        <div className="ons-ord-bar">
          <button type="button" className="ons-ord-bar-btn" onClick={order.openCart}>
            <ShoppingBag size={18} aria-hidden />
            <span>
              View cart · {order.count} {order.count === 1 ? "item" : "items"}
            </span>
            <strong>{order.fmt(order.subtotal)}</strong>
          </button>
        </div>
      )}
      {visible && <ItemDialog />}
      {visible && <CartSheet />}
    </>
  );
}

// ---------------------------------------------------------------------
// Cart -> type -> details -> review -> done
// ---------------------------------------------------------------------

type Step = "cart" | "type" | "details" | "review" | "done";

function CartSheet() {
  const order = useOrder()!;
  const [step, setStep] = useState<Step>("cart");
  const [type, setType] = useState<OrderType | null>(null);
  const [form, setForm] = useState<CheckoutForm>(emptyForm);
  const [errors, setErrors] = useState<FormErrors>({});
  const [trap, setTrap] = useState("");
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [done, setDone] = useState<{ number: string; type: OrderType; phone: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [submitter] = useState(() => createSubmitter((url, init) => fetch(url, init)));

  const close = () => {
    order.closeCart();
    // After a finished order the next visit starts at the cart again; an unfinished checkout keeps its place.
    if (step === "done") {
      setStep("cart");
      setDone(null);
      setForm((f) => ({ ...emptyForm, name: f.name, phone: f.phone }));
    }
  };
  const ref = useDialog(order.cartOpen, close);

  // Every time the cart opens, ask the server again whether ordering is on and the restaurant is open.
  useEffect(() => {
    if (order.cartOpen) void order.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.cartOpen]);

  const o = order.options && order.options.enabled ? (order.options as EnabledOptions) : null;
  const types = o ? availableTypes(o) : [];
  const block = order.block;
  const lines = order.lines;
  const noItems = lines.length === 0;
  const unavailable = hasUnavailable(lines);
  const tooSmall = o ? belowMinimum(lines, o.min_order) : false;
  const canCheckout = !block && !noItems && !unavailable && !tooSmall && !!o;

  const chooseType = (t: OrderType) => {
    setType(t);
    setErrors({});
    setFailure(null);
    setStep("details");
  };

  const toReview = () => {
    if (!type || !o) return;
    const e = validateForm(type, form, o.delivery);
    setErrors(e);
    if (hasErrors(e)) {
      requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }
    setFailure(null);
    setStep("review");
  };

  const place = async () => {
    if (!type || sending || submitter.busy) return;
    setSending(true);
    setFailure(null);
    const result = await submitter.send({ slug: order.slug, type, lines, form, honeypot: trap });
    setSending(false);
    if (!result) return;
    if (result.ok) {
      setDone({ number: result.orderNumber, type, phone: form.phone.trim() });
      order.clear();
      setStep("done");
      return;
    }
    setFailure(result);
    if (result.kind === "unavailable") {
      order.flag(result);
      setStep("cart");
    }
    if (result.kind === "closed") void order.refresh();
  };

  const copyNumber = async (n: string) => {
    try {
      await navigator.clipboard.writeText(`#${n}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  const summary = o && type ? estimateSummary(lines, type, o, form.area) : null;
  const fee = o && type === "delivery" ? deliveryFeeFor(o.delivery, form.area) : null;
  const set = (k: keyof CheckoutForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const titles: Record<Step, string> = { cart: "Your order", type: "How would you like it?", details: "Your details", review: "Check your order", done: "Order placed" };

  return (
    <dialog ref={ref} className="ons-ord-dialog" aria-labelledby="ons-ord-title" onClick={(e) => e.target === ref.current && close()}>
      <header className="ons-ord-head">
        <h2 id="ons-ord-title" className="ons-display">
          {titles[step]}
        </h2>
        <button type="button" className="ons-ord-icon" onClick={close} aria-label="Close">
          <X size={18} aria-hidden />
        </button>
      </header>

      <div className="ons-ord-body">
        {block && step !== "done" && (
          <p className="ons-ord-alert" role="alert">
            {block}
          </p>
        )}
        {order.optionsFailed && !o && step !== "done" && (
          <p className="ons-ord-alert" role="alert">
            We could not check if ordering is open. Please check your internet connection.
          </p>
        )}
        {failure && step !== "done" && (
          <p className="ons-ord-alert" role="alert">
            {failure.message}
          </p>
        )}

        {step === "cart" && (
          <>
            {noItems ? (
              <p className="ons-ord-empty">Your cart is empty. Tap “Add” on a dish to start.</p>
            ) : (
              <ul className="ons-ord-lines">
                {lines.map((l) => (
                  <li key={l.key} className="ons-ord-line" data-bad={l.unavailable ? "" : undefined}>
                    <div className="ons-ord-line-top">
                      <div>
                        <strong>{l.name}</strong>
                        {l.size && <span className="ons-ord-sub"> · {l.size}</span>}
                        {l.options.length > 0 && <p className="ons-ord-sub">+ {l.options.map((x) => x.label).join(", ")}</p>}
                        {l.unavailable && <p className="ons-ord-bad">No longer available. Please remove it.</p>}
                      </div>
                      <span className="ons-ord-price">{order.fmt(lineTotalPence(l))}</span>
                    </div>
                    <div className="ons-ord-line-bottom">
                      <Stepper label={l.name} qty={l.qty} min={1} onChange={(n) => order.setQty(l.key, n)} />
                      <button type="button" className="ons-ord-link" onClick={() => order.remove(l.key)} aria-label={`Remove ${l.name} from your cart`}>
                        <Trash2 size={15} aria-hidden /> Remove
                      </button>
                    </div>
                    <label className="ons-ord-note">
                      <span className="ons-ord-sr">Note for {l.name}</span>
                      <input type="text" maxLength={200} placeholder="Note for this dish (optional)" value={l.note} onChange={(e) => order.setNote(l.key, e.target.value)} />
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {tooSmall && o && <p className="ons-ord-alert">The minimum order is {order.fmt(pence(o.min_order))}. Please add a little more.</p>}
          </>
        )}

        {step === "type" && (
          <div className="ons-ord-types" role="group" aria-label="Order type">
            {types.map((t) => (
              <button key={t} type="button" className="ons-ord-type" onClick={() => chooseType(t)}>
                {ORDER_TYPE_LABEL[t]}
              </button>
            ))}
          </div>
        )}

        {step === "details" && o && type && (
          <form
            className="ons-ord-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              toReview();
            }}
          >
            <p className="ons-ord-sub">{ORDER_TYPE_LABEL[type]}</p>
            <Field label="Name" error={errors.name}>
              <input type="text" autoComplete="name" value={form.name} onChange={set("name")} maxLength={80} aria-invalid={!!errors.name} aria-describedby={errors.name ? "e-name" : undefined} />
            </Field>
            <Field label="Phone" error={errors.phone} hint="e.g. 0300 1234567">
              <input type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={set("phone")} maxLength={30} aria-invalid={!!errors.phone} aria-describedby={errors.phone ? "e-phone" : undefined} />
            </Field>
            {type === "dine_in" && (
              <Field label="Table" error={errors.table}>
                <select value={form.table} onChange={set("table")} aria-invalid={!!errors.table} aria-describedby={errors.table ? "e-table" : undefined}>
                  <option value="">Choose your table</option>
                  {o.tables.map((t) => (
                    <option key={t.id} value={t.id}>
                      Table {t.number} ({t.seats} seats)
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {type === "delivery" && (
              <>
                <Field label="Delivery address" error={errors.address}>
                  <textarea rows={2} autoComplete="street-address" value={form.address} onChange={set("address")} maxLength={200} aria-invalid={!!errors.address} aria-describedby={errors.address ? "e-address" : undefined} />
                </Field>
                {o.delivery?.mode === "area_list" && (
                  <Field label="Area" error={errors.area}>
                    <select value={form.area} onChange={set("area")} aria-invalid={!!errors.area} aria-describedby={errors.area ? "e-area" : undefined}>
                      <option value="">Choose your area</option>
                      {o.delivery.areas.map((a) => (
                        <option key={a.label} value={a.label}>
                          {a.label}
                          {a.fee !== null ? ` · delivery ${order.fmt(pence(a.fee))}` : ""}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {o.delivery?.mode === "postcode" && (
                  <Field label="Postcode" error={errors.postcode}>
                    <input type="text" autoComplete="postal-code" value={form.postcode} onChange={set("postcode")} maxLength={12} aria-invalid={!!errors.postcode} aria-describedby={errors.postcode ? "e-postcode" : undefined} />
                  </Field>
                )}
                {fee !== null && <p className="ons-ord-sub">Delivery fee: {order.fmt(pence(fee))}</p>}
              </>
            )}
            <Field label="Note (optional)" error={errors.note}>
              <textarea rows={2} value={form.note} onChange={set("note")} maxLength={300} />
            </Field>
            {/* Honeypot: hidden from people and screen readers; only a bot fills it. */}
            <div className="ons-ord-trap" aria-hidden="true">
              <label>
                Website
                <input type="text" name="website" tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} />
              </label>
            </div>
          </form>
        )}

        {step === "review" && o && type && (
          <div className="ons-ord-review">
            <ul className="ons-ord-lines">
              {lines.map((l) => (
                <li key={l.key} className="ons-ord-sum-line">
                  <span>
                    {l.qty} × {l.name}
                    {l.size ? ` (${l.size})` : ""}
                    {l.options.length > 0 && <small> + {l.options.map((x) => x.label).join(", ")}</small>}
                    {l.note && <small> “{l.note}”</small>}
                  </span>
                  <span>{order.fmt(lineTotalPence(l))}</span>
                </li>
              ))}
            </ul>
            <dl className="ons-ord-totals">
              <Row k="Subtotal" v={order.fmt(summary?.subtotalPence ?? order.subtotal)} />
              {type === "dine_in" && summary && summary.serviceChargePence > 0 && <Row k="Service charge" v={order.fmt(summary.serviceChargePence)} />}
              {type === "delivery" && <Row k="Delivery fee" v={order.fmt(summary?.deliveryPence ?? pence(fee ?? 0))} />}
              {summary && summary.taxPence > 0 && <Row k="Tax" v={order.fmt(summary.taxPence)} />}
              {summary && summary.roundingPence !== 0 && <Row k="Rounding" v={order.fmt(summary.roundingPence)} />}
              <Row k="Total" v={summary ? order.fmt(summary.totalPence) : "—"} strong />
            </dl>
            <p className="ons-ord-pay">Payment: {paymentText(type)}</p>
            <p className="ons-ord-sub">
              {form.name.trim()} · {form.phone.trim()}
              {type === "dine_in" && ` · Table ${o.tables.find((t) => t.id === form.table)?.number ?? ""}`}
              {type === "delivery" && ` · ${form.address.trim()}${form.area ? `, ${form.area}` : ""}`}
            </p>
          </div>
        )}

        {step === "done" && done && (
          <div className="ons-ord-done" role="status">
            <p className="ons-ord-number" aria-label={`Order number ${done.number}`}>
              #{done.number}
            </p>
            <p>{confirmationFor(done.type, done.number, done.phone).message}</p>
            {confirmationFor(done.type, done.number, done.phone).note && <p className="ons-ord-sub">{confirmationFor(done.type, done.number, done.phone).note}</p>}
            <button type="button" className="ons-btn ons-btn-cream ons-ord-copy" onClick={() => copyNumber(done.number)}>
              {copied ? "Copied" : "Copy order number"}
            </button>
          </div>
        )}
      </div>

      <footer className="ons-ord-foot">
        {step === "cart" && (
          <>
            <div className="ons-ord-total-row">
              <span>Subtotal</span>
              <strong>{order.fmt(order.subtotal)}</strong>
            </div>
            <button
              type="button"
              className="ons-btn ons-btn-olive ons-ord-wide"
              disabled={!canCheckout}
              onClick={() => (types.length === 1 ? chooseType(types[0]) : setStep("type"))}
            >
              Checkout
            </button>
            {!canCheckout && !noItems && (
              <p className="ons-ord-sub">
                {block ?? (unavailable ? "Remove the unavailable items to continue." : tooSmall ? "Add a little more to reach the minimum order." : "")}
              </p>
            )}
          </>
        )}
        {step === "type" && (
          <button type="button" className="ons-ord-link" onClick={() => setStep("cart")}>
            Back to cart
          </button>
        )}
        {step === "details" && (
          <>
            <button type="button" className="ons-btn ons-btn-olive ons-ord-wide" onClick={toReview} disabled={!!block}>
              Review order
            </button>
            <button type="button" className="ons-ord-link" onClick={() => setStep(types.length > 1 ? "type" : "cart")}>
              Back
            </button>
          </>
        )}
        {step === "review" && (
          <>
            <button type="button" className="ons-btn ons-btn-gold ons-ord-wide" onClick={place} disabled={sending || !!block || !canCheckout} aria-busy={sending}>
              {sending ? "Placing your order…" : failure?.retry ? "Try again" : "Place order"}
            </button>
            <button type="button" className="ons-ord-link" onClick={() => setStep("details")} disabled={sending}>
              Back
            </button>
          </>
        )}
        {step === "done" && (
          <button type="button" className="ons-btn ons-btn-olive ons-ord-wide" onClick={close}>
            Close
          </button>
        )}
      </footer>
    </dialog>
  );
}

function Field({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: React.ReactElement<{ id?: string }> }) {
  const id = `f-${label.toLowerCase().replace(/[^a-z]+/g, "")}`;
  const errId = `e-${label.toLowerCase().replace(/[^a-z]+/g, "").replace(/^deliveryaddress$/, "address")}`;
  return (
    <div className="ons-ord-field" data-error={error ? "" : undefined}>
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
      {hint && !error && <p className="ons-ord-hint">{hint}</p>}
      {error && (
        <p className="ons-ord-error" id={errId}>
          {error}
        </p>
      )}
    </div>
  );
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className="ons-ord-row" data-strong={strong ? "" : undefined}>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}
