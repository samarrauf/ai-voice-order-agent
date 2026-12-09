"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarHeart, Clock, MessageCircle, Phone, TriangleAlert, Users } from "lucide-react";
import { useDialogs } from "../confirm-dialog";
import { useOffline } from "../offline/offline-provider";
import { EventMuteButton, useEventEnquiriesAlert } from "../event-enquiries-alert";
import { Badge, Button, Card, EmptyState, FilterChips, Notice, cn } from "@/components/ui";
import { can, type StaffRole } from "@/lib/permissions";
import { telHref } from "@/lib/online-inbox";
import {
  EVENT_POLL_MS,
  REASON_MIN,
  STATUS_LABEL,
  filterOf,
  formatEventDate,
  sortFor,
  timeLabel,
  waLinkFor,
  type EnquiryAction,
  type EnquiryFilter,
  type EnquiryStatus,
} from "@/lib/event-enquiry";
import type { EnquiryList, EventEnquiry } from "@/lib/event-enquiry-server";

// D4b: Bookings > Event enquiries. Enquiries from the website's Events page, newest first.
//   - New (still open) / Confirmed (coming up, soonest first) / Past;
//   - Contacted: every role. Confirm, Decline (reason needed) and Cancel: owner and manager (decide_event_enquiries);
//   - every change is saved with who and when (migration 0041) and the list refreshes by itself every 12 s;
//   - the internet is needed: offline the list stays readable but the buttons are off.

const CHIPS = [
  { key: "new", label: "New" },
  { key: "confirmed", label: "Confirmed" },
  { key: "past", label: "Past" },
] as const satisfies readonly { key: EnquiryFilter; label: string }[];

const TONE: Record<EnquiryStatus, "new" | "preparing" | "ready" | "danger" | "done"> = {
  new: "new",
  contacted: "preparing",
  confirmed: "ready",
  declined: "danger",
  cancelled: "done",
};

const EMPTY: Record<EnquiryFilter, string> = {
  new: "No new event enquiries",
  confirmed: "No confirmed events coming up",
  past: "Nothing here yet",
};

const sentAt = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });

export function EventEnquiriesBoard({ initial, role }: { initial: EnquiryList; role: StaffRole }) {
  const dialogs = useDialogs();
  const alert = useEventEnquiriesAlert();
  const online = useOffline()?.online ?? true;
  const decide = can(role, "decide_event_enquiries");
  const [data, setData] = useState(initial);
  const [filter, setFilter] = useState<EnquiryFilter>("new");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Enquiries that were not on the page when it opened ("Just in") get a stronger highlight.
  const seen = useRef(new Set(initial.enquiries.map((e) => e.id)));
  const [justIn, setJustIn] = useState<Set<string>>(new Set());

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/staff/event-enquiries", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as EnquiryList & { success: boolean };
      if (!json.success) return;
      setData(json);
      const fresh = json.enquiries.filter((e) => !seen.current.has(e.id));
      if (fresh.length) {
        for (const e of fresh) seen.current.add(e.id);
        setJustIn((s) => new Set([...s, ...fresh.map((e) => e.id)]));
      }
      alert?.report(json.newCount);
    } catch {
      /* network blip: try again next time */
    }
  }, [alert]);

  useEffect(() => {
    if (!online) return;
    const t = window.setInterval(() => void refresh(), EVENT_POLL_MS);
    return () => window.clearInterval(t);
  }, [online, refresh]);

  async function act(e: EventEnquiry, action: EnquiryAction, extra: { note?: string; reason?: string } = {}) {
    setBusyId(e.id);
    setError(null);
    try {
      const res = await fetch("/api/staff/event-enquiries", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: e.id, action, ...extra }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(res.status === 401 ? "You were logged out. Please log in again." : (json?.error ?? "Something went wrong."));
      }
    } catch {
      setError("Network problem. Try again.");
    }
    setJustIn((s) => {
      const next = new Set(s);
      next.delete(e.id);
      return next;
    });
    await refresh();
    setBusyId(null);
  }

  async function confirmEvent(e: EventEnquiry) {
    const note = await dialogs.prompt({
      title: `Confirm ${e.reference}?`,
      message: `${e.name}, ${formatEventDate(e.event_date)}, ${e.guests} guests. Add a note for your team (optional).`,
      confirmLabel: "Confirm event",
    });
    if (note !== null) void act(e, "confirm", { note: note.trim() });
  }

  async function declineEvent(e: EventEnquiry) {
    const reason = await dialogs.prompt({ title: `Decline ${e.reference}?`, message: "A reason is needed (kept in the history).", confirmLabel: "Decline" });
    if (reason === null) return;
    if (reason.trim().length < REASON_MIN) {
      setError(`Please write a reason (at least ${REASON_MIN} letters) to decline.`);
      return;
    }
    void act(e, "decline", { reason: reason.trim() });
  }

  async function cancelEvent(e: EventEnquiry) {
    const ok = await dialogs.confirm({ title: `Cancel ${e.reference}?`, message: "This confirmed event will be marked cancelled.", confirmLabel: "Yes, cancel", danger: true });
    if (ok) void act(e, "cancel");
  }

  const today = data.today;
  const all = data.enquiries;
  const counts: Record<EnquiryFilter, number> = { new: 0, confirmed: 0, past: 0 };
  for (const e of all) counts[filterOf(e, today)] += 1;
  const visible = sortFor(
    filter,
    all.filter((e) => filterOf(e, today) === filter),
  );
  const chips = CHIPS.map((c) => ({ ...c, label: counts[c.key] ? `${c.label} (${counts[c.key]})` : c.label }));

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <FilterChips label="Event enquiries" chips={chips} value={filter} onChange={setFilter} />
        <EventMuteButton />
      </div>

      {!data.enabled && (
        <Notice tone="error" className="mb-4">
          The website form is switched off, so no new enquiries arrive. The owner can switch it on in Settings.
        </Notice>
      )}
      {!online && (
        <Notice tone="error" className="mb-4">
          No internet. You can read this list, but the buttons work only when you are online.
        </Notice>
      )}
      {error && (
        <Notice tone="error" className="mb-4">
          {error}
        </Notice>
      )}

      {visible.length === 0 ? (
        <Card className="anim-rise">
          <EmptyState
            className="min-h-64"
            icon={<CalendarHeart size={20} />}
            title={EMPTY[filter]}
            message="Enquiries from the website's Events page appear here by themselves."
          />
        </Card>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((e) => {
            const busy = busyId === e.id;
            const fresh = e.status === "new";
            const phone = telHref(e.phone);
            const time = timeLabel(e.event_time);
            const open = e.status === "new" || e.status === "contacted" || e.status === "confirmed";
            return (
              <li
                key={e.id}
                className={cn(
                  "glass-flat lift anim-rise flex min-w-0 flex-col rounded-card p-5",
                  fresh && "border-2 border-highlight",
                  justIn.has(e.id) && "dot-pulse",
                  !open && "opacity-70",
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-xl font-bold tabular-nums">{e.reference}</p>
                    <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-faint">
                      <Clock size={13} aria-hidden />
                      <span>Received {sentAt(e.created_at, data.timeZone)}</span>
                      {justIn.has(e.id) && <Badge tone="hot">Just in</Badge>}
                    </p>
                  </div>
                  <Badge tone={TONE[e.status]} dot live={fresh}>
                    {STATUS_LABEL[e.status]}
                  </Badge>
                </div>

                <div className="mt-4 flex-1 space-y-2 border-t border-line pt-4 text-sm">
                  <p className="font-semibold">{e.name}</p>
                  <div className="flex flex-wrap gap-x-4">
                    <a href={phone} className="flex min-h-11 w-fit items-center gap-1.5 text-ink-muted hover:text-ink">
                      <Phone size={13} aria-hidden />
                      <span className="tabular-nums">{e.phone}</span>
                    </a>
                    <a
                      href={waLinkFor(e.phone, data.restaurantName, e.reference)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-11 w-fit items-center gap-1.5 text-ink-muted hover:text-ink"
                    >
                      <MessageCircle size={13} aria-hidden />
                      WhatsApp
                    </a>
                  </div>
                  <p className="text-base font-semibold">
                    {e.event_type}
                  </p>
                  <p className="font-semibold tabular-nums">
                    {formatEventDate(e.event_date)}
                    {time && <span className="font-normal text-ink-muted"> · {time}</span>}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Badge>
                      <Users size={13} aria-hidden />
                      {e.guests} {e.guests === 1 ? "guest" : "guests"}
                    </Badge>
                  </div>
                  {e.message && <p className="whitespace-pre-line pt-1 text-ink-muted">“{e.message}”</p>}
                  {open && e.same_date.length > 0 && (
                    <p role="note" className="flex items-start gap-1.5 rounded-xl border border-highlight/50 bg-highlight/10 px-3 py-2 text-xs">
                      <TriangleAlert size={14} aria-hidden className="mt-0.5 shrink-0" />
                      Another event is already confirmed on this date ({e.same_date.join(", ")}).
                    </p>
                  )}
                  {e.staff_note && <p className="text-xs text-ink-faint">Note: {e.staff_note}</p>}
                  {e.decline_reason && <p className="text-xs text-ink-faint">Reason: {e.decline_reason}</p>}
                  {e.handled_by_name && e.handled_at && (
                    <p className="text-xs text-ink-faint">
                      {STATUS_LABEL[e.status]} by {e.handled_by_name}, {sentAt(e.handled_at, data.timeZone)}
                    </p>
                  )}
                </div>

                {e.status === "new" && (
                  <Button size="lg" onClick={() => act(e, "contacted")} disabled={busy || !online} className="mt-4 w-full">
                    {busy ? "Saving..." : "Mark contacted"}
                  </Button>
                )}
                {(e.status === "new" || e.status === "contacted") && decide && (
                  <div className="mt-2 flex gap-2">
                    <Button variant="primary" onClick={() => confirmEvent(e)} disabled={busy || !online} className="flex-1">
                      Confirm
                    </Button>
                    <Button onClick={() => declineEvent(e)} disabled={busy || !online} className="flex-1">
                      Decline
                    </Button>
                  </div>
                )}
                {e.status === "confirmed" && decide && (
                  <Button onClick={() => cancelEvent(e)} disabled={busy || !online} className="mt-4 w-full">
                    Cancel event
                  </Button>
                )}
                {!decide && (e.status === "new" || e.status === "contacted") && (
                  <p className="mt-3 text-xs text-ink-faint">A manager or the owner confirms or declines this.</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
