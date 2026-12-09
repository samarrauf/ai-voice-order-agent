"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bike, Check, Clock, Globe, MessageCircle, Phone, ShoppingBag, Utensils, WifiOff, X } from "lucide-react";
import { Badge, Button, Card, EmptyState, FilterChips, Notice, PageHeader, cn } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import { can, type StaffRole } from "@/lib/permissions";
import {
  ORDER_TYPE_LABEL,
  POLL_MS,
  REJECT_NOTE_MAX,
  REJECT_REASONS,
  agoText,
  isLate,
  rejectLabel,
  telHref,
  whatsappHref,
  type RejectReason,
} from "@/lib/online-inbox";
import type { Inbox, InboxOrder, InboxTable } from "@/lib/online-inbox-server";
import { useOffline } from "../offline/offline-provider";
import { useDialogs } from "../confirm-dialog";
import { Modal } from "../pos/dialogs";
import { PrintButtons } from "../print-buttons";
import { MuteButton, useOnlineOrdersAlert } from "../online-orders-alert";

// D2: the inbox. Three tabs (Pending, today's Accepted, today's Rejected/Expired). Refreshes every
// 12 s; new orders flash. Accept makes a normal POS order (or adds to a table's running bill);
// Reject needs a reason. Offline: read-only, Accept/Reject are switched off (the server decides).

type Tab = "pending" | "accepted" | "closed";
type Flash = { ok: boolean; text: string; orderId?: string; kotEventId?: string | null } | null;
type AcceptOpts = { tableId?: string | null; addTo?: string | null; ack?: boolean };

const TYPE_ICON = { dine_in: Utensils, pickup: ShoppingBag, delivery: Bike } as const;

const fmtTime = (iso: string | null, timeZone: string) =>
  iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone }) : "";

export function OnlineInbox({
  initial,
  restaurantId,
  role,
  serverNow,
}: {
  initial: Inbox;
  restaurantId: string;
  role: StaffRole;
  serverNow: string;
}) {
  const [data, setData] = useState<Inbox>(initial);
  const [tab, setTab] = useState<Tab>("pending");
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => new Date(serverNow));
  const [busyId, setBusyId] = useState<string | null>(null);
  const [flash, setFlash] = useState<Flash>(null);
  const [loadError, setLoadError] = useState(false);
  const [rejecting, setRejecting] = useState<InboxOrder | null>(null);
  const [choosing, setChoosing] = useState<{ order: InboxOrder; tableId: string; ack: boolean } | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const seen = useRef(new Set(initial.pending.map((o) => o.id)));
  const offline = !(useOffline()?.online ?? true);
  const report = useOnlineOrdersAlert()?.report;
  const dialogs = useDialogs();
  const canAct = can(role, "handle_online_orders");
  const money = (n: number) => formatMoney(n, data.currency);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/staff/online-orders", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const json = (await res.json()) as Inbox;
      const added = json.pending.filter((o) => !seen.current.has(o.id)).map((o) => o.id);
      for (const o of json.pending) seen.current.add(o.id);
      setData(json);
      setLoadError(false);
      if (added.length) setFresh((prev) => new Set([...prev, ...added]));
      report?.(json.pending.length);
    } catch {
      setLoadError(true);
    }
  }, [report]);

  // Tell the badge what we have now; then refresh every 12 s while online.
  useEffect(() => {
    report?.(initial.pending.length);
  }, [report, initial.pending.length]);

  useEffect(() => {
    if (offline) return;
    const id = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(id);
  }, [offline, load]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const tables = useMemo(() => new Map(data.tables.map((t) => [t.id, t])), [data.tables]);

  const lists: Record<Tab, InboxOrder[]> = { pending: data.pending, accepted: data.accepted, closed: data.closed };
  const q = query.trim().toLowerCase();
  const digits = q.replace(/\D/g, "");
  const matches = (o: InboxOrder) =>
    !q ||
    o.order_number.toLowerCase().includes(q) ||
    o.customer_name.toLowerCase().includes(q) ||
    (o.pos_order_number ?? "").toLowerCase().includes(q) ||
    (digits.length >= 4 && o.customer_phone.replace(/\D/g, "").includes(digits));
  // A search looks in all three tabs, so "W-0042" is found wherever it is.
  const shown = q ? [...data.pending, ...data.accepted, ...data.closed].filter(matches) : lists[tab];

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/staff/online-orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, restaurant_id: restaurantId }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, status: res.status, json };
  }

  async function accept(order: InboxOrder, opts: AcceptOpts = {}) {
    let ack = opts.ack ?? false;
    // Items switched off since the customer ordered: say so before anything is made.
    if (!ack && order.unavailable.length) {
      const yes = await dialogs.confirm({
        title: "Kuch items ab available nahi",
        message: `${order.unavailable.join(", ")}\n\nCustomer ko phone karke batayein. Phir bhi accept karein? (Total wahi rahega jo customer ko dikhaya gaya.)`,
        confirmLabel: "Accept anyway",
      });
      if (!yes) return;
      ack = true;
    }
    // Dine-in on a busy table: staff choose (add to that bill, or another table) before we try.
    const tableId = opts.tableId ?? order.table_id;
    if (order.order_type === "dine_in" && !opts.addTo && tableId && tables.get(tableId)?.busy) {
      setChoosing({ order, tableId, ack });
      return;
    }
    setBusyId(order.id);
    setFlash(null);
    try {
      const r = await post({ action: "accept", id: order.id, table_id: opts.tableId ?? null, add_to_order_id: opts.addTo ?? null, acknowledge_unavailable: ack });
      if (r.ok) {
        setChoosing(null);
        setFlash({
          ok: true,
          text: `${order.order_number} accepted: POS order ${String(r.json.order_number)}${r.json.mode === "added_to_bill" ? " (added to the running bill)" : ""}.`,
          orderId: String(r.json.order_id),
          kotEventId: (r.json.kot_event_id as string | null) ?? null,
        });
      } else if (r.json.code === "items_unavailable") {
        setBusyId(null);
        const items = (r.json.items as string[] | undefined) ?? [];
        await accept({ ...order, unavailable: items.length ? items : ["(unknown item)"] }, { ...opts, ack: false });
        return;
      } else if (r.json.code === "table_busy") {
        await load();
        setChoosing({ order, tableId: String(r.json.table_id ?? tableId), ack });
        return;
      } else {
        setChoosing(null);
        setFlash({ ok: false, text: `${order.order_number}: ${String(r.json.error ?? "could not accept")}` });
      }
    } catch {
      setFlash({ ok: false, text: "No connection. Nothing was saved; try again." });
    } finally {
      setBusyId(null);
      void load();
    }
  }

  async function reject(order: InboxOrder, reason: RejectReason, note: string) {
    setBusyId(order.id);
    setFlash(null);
    try {
      const r = await post({ action: "reject", id: order.id, reason, note: note || null });
      if (r.ok) {
        setRejecting(null);
        setFlash({ ok: true, text: `${order.order_number} rejected (${rejectLabel(reason)}). Customer ko phone ya WhatsApp se bata dein.` });
      } else {
        setFlash({ ok: false, text: `${order.order_number}: ${String(r.json.error ?? "could not reject")}` });
        if (r.json.code === "already_handled" || r.json.code === "expired") setRejecting(null);
      }
    } catch {
      setFlash({ ok: false, text: "No connection. Nothing was saved; try again." });
    } finally {
      setBusyId(null);
      void load();
    }
  }

  const chips = [
    { key: "pending" as const, label: `Pending (${data.pending.length})` },
    { key: "accepted" as const, label: `Accepted today (${data.accepted.length})` },
    { key: "closed" as const, label: `Rejected / expired (${data.closed.length})` },
  ];

  return (
    <div className="anim-rise">
      <PageHeader
        title="Online Orders"
        subtitle="Website orders wait here until you accept or reject them. Payment: cash at the restaurant or on delivery."
        actions={<MuteButton />}
      />

      {offline && (
        <Notice tone="error" className="mb-4">
          <span className="inline-flex items-center gap-2 font-semibold">
            <WifiOff size={16} aria-hidden /> Inbox ko internet chahiye.
          </span>{" "}
          Accept aur Reject internet wapas aane tak band hain. Neeche purani list dikh rahi hai.
        </Notice>
      )}
      {!offline && loadError && (
        <Notice tone="error" className="mb-4">
          Could not refresh the inbox. Trying again every few seconds.
        </Notice>
      )}
      {!data.enabled && data.pending.length === 0 && (
        <Notice className="mb-4">
          Online ordering is off, so the website takes no orders.{" "}
          {can(role, "settings_edit") ? (
            <Link href="/dashboard/settings" className="font-semibold underline">
              Turn it on in Settings
            </Link>
          ) : (
            "The owner can turn it on in Settings."
          )}
        </Notice>
      )}
      {flash && (
        <Notice tone={flash.ok ? "ok" : "error"} className="mb-4">
          <p>{flash.text}</p>
          {flash.ok && flash.orderId && <PrintButtons orderId={flash.orderId} kotEventId={flash.kotEventId} className="mt-2 flex-wrap" />}
        </Notice>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <FilterChips chips={chips} value={tab} onChange={setTab} label="Online order lists" disabled={!!q} />
        <input
          className="field max-w-xs"
          placeholder="Search W-number, name or phone"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search online orders"
        />
      </div>

      {shown.length === 0 ? (
        <Card>
          <EmptyState
            className="min-h-48"
            icon={<Globe size={20} />}
            title={q ? "No online order matches" : tab === "pending" ? "No online orders waiting" : "Nothing here today"}
            message={tab === "pending" && !q ? "New website orders appear here with a beep." : undefined}
          />
        </Card>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((o) => (
            <OrderCard
              key={o.id}
              o={o}
              now={now}
              money={money}
              timeZone={data.timeZone}
              restaurantName={data.restaurantName}
              table={o.table_id ? tables.get(o.table_id) : undefined}
              isFresh={fresh.has(o.id)}
              disabled={offline || !canAct || busyId !== null}
              busy={busyId === o.id}
              onAccept={() => void accept(o)}
              onReject={() => setRejecting(o)}
            />
          ))}
        </ul>
      )}

      {rejecting && (
        <RejectDialog
          order={rejecting}
          busy={busyId === rejecting.id}
          disabled={offline}
          onClose={() => setRejecting(null)}
          onReject={(reason, note) => void reject(rejecting, reason, note)}
        />
      )}
      {choosing && (
        <TableDialog
          order={choosing.order}
          busyTable={tables.get(choosing.tableId)}
          freeTables={data.tables.filter((t) => !t.busy)}
          money={money}
          working={busyId === choosing.order.id}
          disabled={offline}
          onClose={() => setChoosing(null)}
          onAddTo={(orderId) => void accept(choosing.order, { addTo: orderId, ack: choosing.ack })}
          onOtherTable={(tableId) => void accept(choosing.order, { tableId, ack: choosing.ack })}
        />
      )}
    </div>
  );
}

function OrderCard({
  o,
  now,
  money,
  timeZone,
  restaurantName,
  table,
  isFresh,
  disabled,
  busy,
  onAccept,
  onReject,
}: {
  o: InboxOrder;
  now: Date;
  money: (n: number) => string;
  timeZone: string;
  restaurantName: string;
  table: InboxTable | undefined;
  isFresh: boolean;
  disabled: boolean;
  busy: boolean;
  onAccept: () => void;
  onReject: () => void;
}) {
  const pending = o.status === "pending_approval";
  const late = pending && isLate(o.created_at, now);
  const Icon = TYPE_ICON[o.order_type];
  return (
    <li
      className={cn(
        "glass-flat flex min-w-0 flex-col rounded-card border-t-4! p-5",
        isFresh && pending ? "order-new border-highlight" : "anim-rise",
        pending ? (late ? "border-t-danger" : "border-t-status-new") : o.status === "accepted" ? "border-t-status-ready" : "border-t-line",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-xl font-bold tabular-nums">{o.order_number}</p>
          <p className={cn("mt-1 flex items-center gap-1.5 text-xs", late ? "font-semibold text-danger" : "text-ink-faint")}>
            <Clock size={13} aria-hidden />
            <span className="tabular-nums" suppressHydrationWarning>
              {fmtTime(o.created_at, timeZone)} · {agoText(o.created_at, now)}
            </span>
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <Badge tone={o.order_type === "delivery" ? "preparing" : "neutral"}>
            <Icon size={13} aria-hidden />
            {ORDER_TYPE_LABEL[o.order_type]}
            {o.order_type === "dine_in" && ` · Table ${o.table_number ?? "?"}`}
          </Badge>
          {pending && o.order_type === "dine_in" && table?.busy && <Badge tone="hot">Table busy</Badge>}
          {isFresh && pending && (
            <Badge tone="new" dot live>
              New
            </Badge>
          )}
        </div>
      </div>

      <div className="mt-3 space-y-1 text-sm">
        <p className="font-semibold">{o.customer_name}</p>
        <p className="flex flex-wrap items-center gap-3">
          <a href={telHref(o.customer_phone)} className="inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline">
            <Phone size={14} aria-hidden /> {o.customer_phone}
          </a>
          <a
            href={whatsappHref(o.customer_phone, restaurantName, o.order_number)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-success underline-offset-2 hover:underline"
          >
            <MessageCircle size={14} aria-hidden /> WhatsApp
          </a>
        </p>
        {o.order_type === "delivery" && (
          <p className="text-ink-muted">
            {o.delivery_address}
            {o.delivery_area && !String(o.delivery_address ?? "").includes(o.delivery_area) ? ` · ${o.delivery_area}` : ""}
          </p>
        )}
      </div>

      <ul className="mt-3 flex-1 space-y-1.5 border-t border-line pt-3 text-sm">
        {o.items.map((i, n) => (
          <li key={n} className="flex justify-between gap-3">
            <span className="min-w-0">
              <span className="font-semibold tabular-nums">{i.quantity}×</span> {i.item_name}
              {i.size_name ? ` (${i.size_name})` : ""}
              {(i.options ?? []).length > 0 && <span className="block text-xs text-ink-muted">+ {(i.options ?? []).map((x) => x.name).join(", ")}</span>}
              {i.notes && <span className="block text-xs italic text-ink-muted">Note: {i.notes}</span>}
              {o.unavailable.includes(i.item_name) && <span className="block text-xs font-semibold text-danger">Not available now</span>}
            </span>
            <span className="shrink-0 tabular-nums text-ink-muted">{money(Number(i.line_total))}</span>
          </li>
        ))}
      </ul>
      {o.notes && <p className="mt-2 rounded-xl bg-raised px-3 py-2 text-sm">Order note: {o.notes}</p>}

      <dl className="mt-3 space-y-0.5 border-t border-line pt-3 text-sm">
        {o.delivery_fee > 0 && <Row label="Delivery fee" value={money(o.delivery_fee)} />}
        {o.service_charge_amount > 0 && <Row label="Service charge" value={money(o.service_charge_amount)} />}
        {o.tax_amount > 0 && <Row label="Tax" value={money(o.tax_amount)} />}
        {o.rounding_amount !== 0 && <Row label="Rounding" value={money(o.rounding_amount)} />}
        <div className="flex justify-between text-base font-bold">
          <dt>Total</dt>
          <dd className="tabular-nums">{money(o.total)}</dd>
        </div>
        <p className="text-xs text-ink-muted">Payment: Cash</p>
      </dl>

      {pending ? (
        <div className="mt-4 flex gap-2">
          <Button variant="primary" className="flex-1" onClick={onAccept} disabled={disabled}>
            <Check size={16} aria-hidden /> {busy ? "Working..." : "Accept"}
          </Button>
          <Button variant="ghost" onClick={onReject} disabled={disabled}>
            <X size={16} aria-hidden /> Reject
          </Button>
        </div>
      ) : (
        <div className="mt-4 space-y-2 border-t border-line pt-3 text-sm">
          {o.status === "accepted" && (
            <>
              <p>
                Accepted{o.approved_by_name ? ` by ${o.approved_by_name}` : ""} at {fmtTime(o.approved_at, timeZone)}
                {o.pos_order_number && (
                  <>
                    {" "}
                    → POS order <strong className="tabular-nums">{o.pos_order_number}</strong>
                  </>
                )}
              </p>
              {o.order_id && <PrintButtons orderId={o.order_id} className="flex-wrap" />}
            </>
          )}
          {o.status === "rejected" && (
            <p className="text-danger">
              Rejected{o.rejected_by_name ? ` by ${o.rejected_by_name}` : ""} at {fmtTime(o.rejected_at, timeZone)}: {rejectLabel(o.rejected_reason)}
              {o.reject_note ? ` (${o.reject_note})` : ""}
            </p>
          )}
          {o.status === "expired" && <p className="text-ink-muted">Expired: nobody answered within 60 minutes.</p>}
        </div>
      )}
    </li>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-ink-muted">
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function RejectDialog({
  order,
  busy,
  disabled,
  onClose,
  onReject,
}: {
  order: InboxOrder;
  busy: boolean;
  disabled: boolean;
  onClose: () => void;
  onReject: (reason: RejectReason, note: string) => void;
}) {
  const [reason, setReason] = useState<RejectReason | null>(null);
  const [note, setNote] = useState("");
  const needsNote = reason === "other";
  const ready = !!reason && (!needsNote || note.trim().length > 0);
  return (
    <Modal title={`Reject · ${order.order_number}`} onClose={onClose}>
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-semibold">Wajah (zaroori)</legend>
        {REJECT_REASONS.map((r) => (
          <label key={r.key} className="flex items-center gap-3 text-sm">
            <input type="radio" name="reject-reason" className="size-5" checked={reason === r.key} onChange={() => setReason(r.key)} />
            {r.label}
          </label>
        ))}
      </fieldset>
      <label className="mt-3 block text-sm">
        <span className="text-xs font-medium text-ink-muted">{needsNote ? "Wajah likhein (zaroori)" : "Note (optional)"}</span>
        <textarea className="field mt-1 min-h-20" maxLength={REJECT_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <p className="mt-2 text-xs text-ink-muted">Customer ko abhi khud koi paigham nahi jata: phone ya WhatsApp se bata dein.</p>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!ready || busy || disabled} onClick={() => reason && onReject(reason, note.trim())}>
          {busy ? "Working..." : "Reject order"}
        </Button>
      </div>
    </Modal>
  );
}

function TableDialog({
  order,
  busyTable,
  freeTables,
  money,
  working,
  disabled,
  onClose,
  onAddTo,
  onOtherTable,
}: {
  order: InboxOrder;
  busyTable: InboxTable | undefined;
  freeTables: InboxTable[];
  money: (n: number) => string;
  working: boolean;
  disabled: boolean;
  onClose: () => void;
  onAddTo: (orderId: string) => void;
  onOtherTable: (tableId: string) => void;
}) {
  const [other, setOther] = useState(freeTables[0]?.id ?? "");
  const openOrders = busyTable?.open_orders ?? [];
  return (
    <Modal title={`Table ${busyTable?.table_number ?? order.table_number ?? "?"} is busy · ${order.order_number}`} onClose={onClose}>
      <p className="text-sm text-ink-muted">Is table par pehle se bill khula hai. Kya karein?</p>
      {openOrders.length > 0 ? (
        <div className="mt-3 space-y-2">
          {openOrders.map((b) => (
            <Button key={b.id} variant="primary" className="w-full justify-between" disabled={working || disabled} onClick={() => onAddTo(b.id)}>
              <span>Isi bill mein jodo · {b.order_number}</span>
              <span className="tabular-nums">{money(b.total)}</span>
            </Button>
          ))}
        </div>
      ) : (
        <p className="mt-3 text-sm">Is table ka bill paid hai ya band hai; is mein items nahi jud sakte.</p>
      )}
      <div className="mt-4 border-t border-line pt-4">
        <label className="block text-sm">
          <span className="text-xs font-medium text-ink-muted">Ya doosri (khali) table chunein</span>
          <select className="field mt-1" value={other} onChange={(e) => setOther(e.target.value)} disabled={freeTables.length === 0}>
            {freeTables.length === 0 && <option value="">No free table</option>}
            {freeTables.map((t) => (
              <option key={t.id} value={t.id}>
                Table {t.table_number}
              </option>
            ))}
          </select>
        </label>
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="secondary" disabled={!other || working || disabled} onClick={() => onOtherTable(other)}>
            {working ? "Working..." : "Open on this table"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
