// W1b: the rules of a WhatsApp chat (states, handoff words, 24h window, alert order and colours).
// Pure module: no database, no network, no React. Used by the webhook, the staff routes and the screen.

export const CHAT_STATES = ["leo", "human_needed", "human_active", "closed"] as const;
export type ChatState = (typeof CHAT_STATES)[number];
export type ChatEvent = "inbound" | "handoff" | "staff_reply" | "give_leo" | "close";
export type Sender = "customer" | "leo" | "staff";
export type LeadType = "hot" | "warm" | "followup" | "converted";

/** A handoff only starts from these states; in the others a person already has the chat. */
export const HANDOFF_FROM: readonly ChatState[] = ["leo", "closed"];

export function nextState(state: ChatState, event: ChatEvent): ChatState {
  if (event === "handoff") return HANDOFF_FROM.includes(state) ? "human_needed" : state;
  if (event === "staff_reply") return "human_active";
  if (event === "give_leo") return "leo";
  if (event === "close") return "closed";
  // A customer writing again reopens a closed chat.
  return state === "closed" ? "leo" : state;
}

/** Leo (today: the fixed test reply) stays quiet while a person is needed or answering. */
export const leoMayReply = (state: ChatState) => state !== "human_needed" && state !== "human_active";

export const HANDOFF_ACK = "Staff ko bata diya hai, kuch der mein aap ko jawab milega.";

// Matched at the start of a word, so "refunded" and "managers" count too. "insaan" is the common other spelling.
const HANDOFF_WORDS = /\b(insan|insaan|human|staff|manager|shikayat|complaint|refund)/i;

/** The word that asks for a person, or null. */
export function handoffWord(text: string | null | undefined): string | null {
  return text ? (HANDOFF_WORDS.exec(text)?.[1].toLowerCase() ?? null) : null;
}

// ---- 24 hour window (Meta allows a free-form reply only within 24h of the customer's last message) ----

export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const WINDOW_CLOSED_ERROR = "24 ghante guzar gaye, is chat mein ab free jawab nahi ja sakta";

export function windowLeftMs(lastInboundAt: string | null | undefined, now: number): number {
  const at = lastInboundAt ? Date.parse(lastInboundAt) : NaN;
  return Number.isNaN(at) ? 0 : Math.max(0, at + WINDOW_MS - now);
}

export function windowLabel(lastInboundAt: string | null | undefined, now: number): string {
  const left = windowLeftMs(lastInboundAt, now);
  if (left <= 0) return "mohlat khatam, jawab band";
  const hours = Math.floor(left / 3_600_000);
  return hours >= 1 ? `${hours} ghante baqi` : `${Math.max(1, Math.floor(left / 60_000))} minute baqi`;
}

// ---- Alert ----

export const WAIT_RED_MINUTES = 5;

export function waitMinutes(handoffAt: string | null | undefined, now: number): number {
  const at = handoffAt ? Date.parse(handoffAt) : NaN;
  return Number.isNaN(at) ? 0 : Math.max(0, Math.floor((now - at) / 60_000));
}

export const waitTone = (minutes: number): "amber" | "red" => (minutes >= WAIT_RED_MINUTES ? "red" : "amber");

export const STATE_INFO: Record<ChatState, { label: string; color: "green" | "red" | "yellow" | "grey" }> = {
  leo: { label: "Leo chal raha hai", color: "green" },
  human_needed: { label: "insan chahiye", color: "red" },
  human_active: { label: "insan jawab de raha hai", color: "yellow" },
  closed: { label: "chat band", color: "grey" },
};

type Sortable = { state: ChatState; handoff_at: string | null; last_message_at: string };

/** "insan chahiye" first (longest waiting on top), then everything else, newest message first. */
export function sortChats<T extends Sortable>(chats: readonly T[]): T[] {
  return [...chats].sort((a, b) => {
    const needA = a.state === "human_needed";
    const needB = b.state === "human_needed";
    if (needA !== needB) return needA ? -1 : 1;
    if (needA) return Date.parse(a.handoff_at ?? a.last_message_at) - Date.parse(b.handoff_at ?? b.last_message_at);
    return Date.parse(b.last_message_at) - Date.parse(a.last_message_at);
  });
}

export const isUnread = (c: { last_inbound_at: string | null; staff_seen_at: string | null }) =>
  !!c.last_inbound_at && (!c.staff_seen_at || Date.parse(c.last_inbound_at) > Date.parse(c.staff_seen_at));

/** The sound repeats until somebody opens the chat (opened = seen after the handoff). */
export const needsRing = (c: { state: ChatState; handoff_at: string | null; staff_seen_at: string | null }) =>
  c.state === "human_needed" && (!c.staff_seen_at || Date.parse(c.staff_seen_at) < Date.parse(c.handoff_at ?? c.staff_seen_at));

export const displayName = (c: { contact_name: string | null; contact_phone: string }) => c.contact_name?.trim() || `+${c.contact_phone}`;
