"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, MessageCircle, MessageSquareText, Phone, Send } from "lucide-react";
import { Badge, Button, Card, EmptyState, cn } from "@/components/ui";
import {
  STATE_INFO, WINDOW_CLOSED_ERROR, displayName, isUnread, needsRing, sortChats, waitMinutes, waitTone, windowLabel, windowLeftMs,
  type ChatState, type LeadType,
} from "@/lib/whatsapp/chat-state";
import type { ChatRow, ThreadMessage } from "@/lib/whatsapp/staff-actions";
import { EnableSoundButton, useWhatsAppAlert } from "../whatsapp-alert";

// Conversations screen: filters on top, the chats on the left and the open chat on the right
// (on a phone: the list first, the chat after a tap). WhatsApp chats come from
// /api/staff/whatsapp, polled every 5 s while the tab is visible. Phone calls are not stored yet.

const POLL_MS = 5_000;
const REPLY_MAX = 1000; // same limit as the server (lib/whatsapp/staff-actions.ts)

// What each lead type means. Shown in the "?" tooltip next to every chip.
const LEADS: { key: LeadType; label: string; meaning: string; tone: "hot" | "preparing" | "new" | "ready" }[] = [
  { key: "hot", label: "Hot", tone: "hot", meaning: "Wanted to order, book or plan an event, but did not finish." },
  { key: "warm", label: "Warm", tone: "preparing", meaning: "Asked about the menu, prices or opening times. Not ready to commit yet." },
  { key: "followup", label: "Follow-up", tone: "new", meaning: "A complaint, refund or callback. A person needs to reply." },
  { key: "converted", label: "Converted", tone: "ready", meaning: "The order or booking was completed." },
];

const DOT: Record<(typeof STATE_INFO)[ChatState]["color"], string> = {
  green: "border-success/50 text-success",
  red: "border-danger/60 bg-danger/15 text-danger",
  yellow: "border-warning/60 text-warning",
  grey: "border-line text-ink-faint",
};

type Channel = "all" | "whatsapp" | "phone";
type Detail = { chat: ChatRow; messages: ThreadMessage[] };

/** Calls `load` now and every 5 s while the tab is visible (again as soon as it becomes visible). */
function usePoll(load: () => Promise<void>) {
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void load();
    };
    void load();
    const id = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);
}

function when(iso: string, timeZone: string) {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, day: "2-digit", month: "short" });
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(d);
  return day.format(d) === day.format(new Date()) ? time : `${day.format(d)}, ${time}`;
}

async function post(url: string, body: unknown): Promise<string | null> {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) return null;
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    return json?.error ?? "Nahi ho saka, dobara koshish karein";
  } catch {
    return "Internet ka masla, dobara koshish karein";
  }
}

export function ConversationsView({ timeZone }: { timeZone: string }) {
  // The open chat lives in the URL (?chat=id), so the banner link opens it too.
  const selectedId = useSearchParams().get("chat");
  const select = (id: string | null) => window.history.replaceState(null, "", id ? `?chat=${id}` : window.location.pathname);

  const alert = useWhatsAppAlert();
  const [chats, setChats] = useState<ChatRow[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [channel, setChannel] = useState<Channel>("all");
  const [state, setState] = useState<ChatState | "all">("all");
  const [lead, setLead] = useState<LeadType | "all">("all");
  const [now, setNow] = useState(0);

  const loadList = useCallback(async () => {
    try {
      const res = await fetch("/api/staff/whatsapp", { cache: "no-store" });
      if (!res.ok) return setLoadError(true);
      const json = (await res.json()) as { enabled: boolean; chats: ChatRow[] };
      setChats(json.chats);
      setEnabled(json.enabled);
      setLoadError(false);
      setNow(Date.now());
    } catch {
      setLoadError(true);
    }
  }, []);
  usePoll(loadList);

  const all = chats ?? [];
  const visible = sortChats(
    all.filter((c) => channel !== "phone" && (state === "all" || c.state === state) && (lead === "all" || c.lead_type === lead)),
  );

  return (
    <div>
      {/* On a phone the filters step aside while a chat is open. */}
      <div className={cn("mb-4 flex-col gap-2 lg:flex", selectedId ? "hidden" : "flex")}>
        <div className="flex flex-wrap items-center gap-2">
          <Filters label="Channel" value={channel} onChange={setChannel} options={[["all", "All channels"], ["whatsapp", "WhatsApp"], ["phone", "Phone call"]]} />
          {/* While a chat is waiting, the button is in the banner instead. */}
          {!alert?.count && <EnableSoundButton className="ml-auto" />}
        </div>
        <Filters
          label="State"
          value={state}
          onChange={setState}
          options={[["all", "All states"], ...(Object.keys(STATE_INFO) as ChatState[]).map((k): [ChatState, string] => [k, STATE_INFO[k].label])]}
        />
        <Filters label="Lead type" value={lead} onChange={setLead} options={[["all", "All leads"], ...LEADS.map((l): [LeadType, string, string] => [l.key, l.label, l.meaning])]} />
      </div>

      {!enabled && <p className="mb-4 rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">WhatsApp is restaurant ke liye band hai: purani chats parh sakte hain, jawab nahi bhej sakte.</p>}
      {loadError && <p role="alert" className="mb-4 text-sm text-danger">Chats load nahi ho rahin. Dobara koshish ho rahi hai.</p>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        {/* List. Hidden on a phone while a chat is open. */}
        <Card className={cn("lg:col-span-2", selectedId && "hidden lg:block")}>
          {visible.length === 0 ? (
            <EmptyState
              className="min-h-72"
              icon={<MessageSquareText size={20} />}
              title={chats === null ? "Loading chats" : "No conversations yet"}
              message={channel === "phone" ? "Phone calls are not saved here yet." : "When customers write on WhatsApp, their chats show up here."}
            />
          ) : (
            <ul className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto">
              {visible.map((c) => (
                <li key={c.id}>
                  <ChatCard chat={c} active={c.id === selectedId} now={now} timeZone={timeZone} onSelect={() => select(c.id)} />
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Chat. On a phone it only shows once a conversation is tapped. */}
        <Card className={cn("lg:col-span-3", !selectedId && "hidden lg:block")}>
          {selectedId ? (
            <ChatThread key={selectedId} chatId={selectedId} enabled={enabled} timeZone={timeZone} onBack={() => select(null)} onChanged={loadList} />
          ) : (
            <EmptyState className="min-h-72" icon={<MessageSquareText size={20} />} title="No chat selected" message="Pick a conversation from the list to read it here." />
          )}
        </Card>
      </div>
    </div>
  );
}

function Filters<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: [T, string, string?][];
}) {
  return (
    <div role="group" aria-label={label} className="flex max-w-full gap-2 overflow-x-auto sm:flex-wrap sm:overflow-visible">
      {options.map(([key, text, hint]) => (
        <button
          key={key}
          type="button"
          title={hint}
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-full border px-4 text-sm font-medium transition-colors duration-200",
            value === key ? "border-brand-line bg-brand-tint text-brand-ink" : "border-line bg-raised text-ink-muted hover:border-line-strong hover:text-ink",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function LeadBadge({ lead }: { lead: LeadType | null }) {
  const info = LEADS.find((l) => l.key === lead);
  return info ? <Badge tone={info.tone}>{info.label}</Badge> : null;
}

function StateChip({ chat, now }: { chat: ChatRow; now: number }) {
  const info = STATE_INFO[chat.state];
  const minutes = waitMinutes(chat.handoff_at, now);
  const waiting = chat.state === "human_needed";
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold", DOT[info.color])}>
      <span aria-hidden className="size-2 rounded-full bg-current" />
      {info.label}
      {waiting && <span className={cn("tabular-nums", waitTone(minutes) === "red" ? "font-bold text-danger" : "text-warning")}>· {minutes} min</span>}
    </span>
  );
}

function ChatCard({ chat: c, active, now, timeZone, onSelect }: { chat: ChatRow; active: boolean; now: number; timeZone: string; onSelect: () => void }) {
  const unread = isUnread(c);
  const who = c.last_message_sender === "staff" ? "Staff: " : c.last_message_sender === "leo" ? "Leo: " : "";
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      className={cn(
        "flex w-full flex-col gap-2 rounded-xl border p-4 text-left transition-colors duration-200",
        active ? "border-brand-line bg-brand-tint" : "border-line bg-raised hover:border-line-strong",
        c.state === "human_needed" && "border-danger/60",
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <MessageCircle size={14} aria-label="WhatsApp" className="shrink-0 text-success" />
          <span className="truncate">{displayName(c)}</span>
          {unread && <span aria-label="Unread" className="size-2.5 shrink-0 rounded-full bg-highlight" />}
        </span>
        <span className="shrink-0 text-xs text-ink-faint">{when(c.last_message_at, timeZone)}</span>
      </div>
      <p className={cn("truncate text-xs", unread ? "font-semibold text-ink" : "text-ink-muted")}>
        {who}
        {c.last_message_preview}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Badge>WhatsApp</Badge>
        <StateChip chat={c} now={now} />
        <LeadBadge lead={c.lead_type} />
      </div>
    </button>
  );
}

function ChatThread({
  chatId,
  enabled,
  timeZone,
  onBack,
  onChanged,
}: {
  chatId: string;
  enabled: boolean;
  timeZone: string;
  onBack: () => void;
  onChanged: () => Promise<void>;
}) {
  const alert = useWhatsAppAlert();
  const refreshAlert = alert?.refresh;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [missing, setMissing] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const box = useRef<HTMLUListElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/staff/whatsapp?chat=${encodeURIComponent(chatId)}`, { cache: "no-store" });
      if (res.status === 404) return setMissing(true);
      if (!res.ok) return;
      const json = (await res.json()) as Detail;
      setDetail({ chat: json.chat, messages: json.messages });
      setNow(Date.now());
      // Open and on screen = read: this also stops the alert sound on every device.
      if (document.visibilityState === "visible" && (isUnread(json.chat) || needsRing(json.chat))) {
        await post("/api/staff/whatsapp/chat", { chat_id: chatId, action: "seen" });
        refreshAlert?.();
        await onChanged();
      }
    } catch {
      /* next poll tries again */
    }
  }, [chatId, onChanged, refreshAlert]);
  usePoll(load);

  // New message: scroll to the bottom.
  const lastId = detail?.messages.at(-1)?.id;
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lastId]);

  const run = async (url: string, body: unknown, after?: () => void) => {
    setBusy(true);
    const failed = await post(url, body);
    setError(failed);
    if (!failed) after?.();
    await load();
    await onChanged();
    refreshAlert?.();
    setBusy(false);
  };

  const back = (
    <button type="button" onClick={onBack} aria-label="Back to the list" className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-raised text-ink-muted hover:text-ink lg:hidden">
      <ArrowLeft size={18} aria-hidden />
    </button>
  );
  if (missing || !detail) {
    return (
      <div>
        {back}
        <EmptyState className="min-h-72" icon={<MessageSquareText size={20} />} title={missing ? "Chat nahi mili" : "Loading chat"} />
      </div>
    );
  }

  const { chat, messages } = detail;
  const open = windowLeftMs(chat.last_inbound_at, now) > 0;
  const blocked = !enabled ? "WhatsApp is restaurant ke liye band hai, jawab nahi bheja ja sakta." : !open ? WINDOW_CLOSED_ERROR : null;
  const send = () => {
    if (busy || blocked || !text.trim()) return;
    void run("/api/staff/whatsapp/reply", { chat_id: chatId, text }, () => setText(""));
  };
  const profile = `/dashboard/customers?phone=${chat.contact_phone}`;
  const link = "inline-flex min-h-11 items-center text-sm font-semibold text-brand-ink hover:underline";

  return (
    <div>
      <div className="mb-3 flex items-start gap-3 border-b border-line pb-3">
        {back}
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Phone size={14} aria-hidden className="shrink-0 text-ink-faint" />
            <span className="truncate">
              {displayName(chat)}
              {chat.contact_name && <span className="font-normal text-ink-faint"> · +{chat.contact_phone}</span>}
            </span>
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StateChip chat={chat} now={now} />
            <LeadBadge lead={chat.lead_type} />
            <span className={cn("text-xs font-semibold", open ? "text-ink-muted" : "text-danger")}>{windowLabel(chat.last_inbound_at, now)}</span>
          </div>
          {chat.handoff_reason && <p className="mt-1 text-xs text-ink-muted">Wajah: {chat.handoff_reason}</p>}
          <div className="flex flex-wrap gap-x-4">
            <Link href={profile} className={link}>Customer ki profile</Link>
            <Link href={`${profile}#orders`} className={link}>Pichle orders</Link>
          </div>
        </div>
      </div>

      <ul ref={box} className="flex max-h-[55vh] min-h-40 flex-col gap-3 overflow-y-auto pr-1">
        {messages.map((m) => {
          const ours = m.sender !== "customer";
          return (
            <li key={m.id} className={cn("flex", ours ? "justify-end" : "justify-start")}>
              <div
                className={cn(
                  "max-w-[85%] rounded-2xl border px-4 py-2.5 text-sm leading-relaxed",
                  ours ? "rounded-br-sm text-ink" : "rounded-bl-sm border-line bg-raised text-ink",
                  m.sender === "leo" && "border-brand-line bg-brand-tint",
                  m.sender === "staff" && "border-warning/50 bg-warning/10",
                )}
              >
                <p className="text-[11px] font-bold text-ink-muted">{m.sender === "staff" ? (m.staff_name ?? "Staff") : m.sender === "leo" ? "Leo" : "Customer"}</p>
                <p className="whitespace-pre-wrap break-words">{m.body ?? `[${m.type}]`}</p>
                <p className="mt-1 text-[11px] text-ink-faint">
                  {when(m.created_at, timeZone)}
                  {m.status === "failed" && <span className="font-bold text-danger"> · nahi gaya</span>}
                </p>
              </div>
            </li>
          );
        })}
      </ul>

      <form
        className="mt-3 border-t border-line pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {blocked && <p className="mb-2 text-sm text-danger">{blocked}</p>}
        {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}
        <div className="flex items-end gap-2">
          <textarea
            aria-label="Jawab"
            className="field min-h-11 flex-1"
            rows={2}
            maxLength={REPLY_MAX}
            placeholder={blocked ? "Jawab band hai" : "Jawab likhein"}
            disabled={!!blocked}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          <Button type="submit" variant="primary" disabled={busy || !!blocked || !text.trim()} className="min-h-11">
            <Send size={16} aria-hidden />
            Send
          </Button>
        </div>
      </form>

      <div className="mt-3 flex flex-wrap gap-2">
        {chat.state !== "leo" && (
          <Button variant="secondary" disabled={busy} onClick={() => void run("/api/staff/whatsapp/chat", { chat_id: chatId, action: "give_leo" })}>
            Leo ko wapas do
          </Button>
        )}
        {chat.state !== "closed" && (
          <Button variant="ghost" disabled={busy} onClick={() => void run("/api/staff/whatsapp/chat", { chat_id: chatId, action: "close" })}>
            Chat band karo
          </Button>
        )}
      </div>
    </div>
  );
}
