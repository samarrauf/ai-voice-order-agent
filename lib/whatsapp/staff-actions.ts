// W1b: what staff can do in the Conversations tab. All database and Meta access comes in through
// `ChatStore` and `Sender`, so tests run without a network. The restaurant id is always the caller's
// session restaurant: every lookup is by (restaurant, id), so another restaurant's chat is simply "not found".

import { z } from "zod";
import { WINDOW_CLOSED_ERROR, nextState, windowLeftMs, type ChatState, type LeadType, type Sender as MessageSender } from "./chat-state";
import type { MessageRow, Sender } from "./handler";

export const REPLY_MAX_CHARS = 1000;
export const REPLIES_PER_MINUTE = 20;

export type ChatRow = {
  id: string;
  contact_phone: string;
  contact_name: string | null;
  phone_number_id: string;
  state: ChatState;
  handoff_reason: string | null;
  handoff_at: string | null;
  last_inbound_at: string | null;
  last_message_at: string;
  last_message_preview: string | null;
  last_message_sender: MessageSender | null;
  staff_seen_at: string | null;
  lead_type: LeadType | null;
};

export type ThreadMessage = {
  id: string;
  sender: MessageSender;
  staff_name: string | null;
  type: string;
  body: string | null;
  status: string;
  created_at: string;
};

export type ChatPatch = Partial<
  Pick<ChatRow, "state" | "handoff_reason" | "handoff_at" | "last_message_at" | "last_message_preview" | "last_message_sender" | "staff_seen_at">
> & { last_staff_reply_at?: string };

export interface ChatStore {
  agentEnabled(restaurantId: string): Promise<boolean>;
  listChats(restaurantId: string): Promise<ChatRow[]>;
  neededChats(restaurantId: string): Promise<ChatRow[]>;
  getChat(restaurantId: string, chatId: string): Promise<ChatRow | null>;
  thread(restaurantId: string, phone: string): Promise<ThreadMessage[]>;
  staffRepliesSince(restaurantId: string, staffId: string, sinceIso: string): Promise<number>;
  saveMessage(row: MessageRow): Promise<void>;
  updateChat(restaurantId: string, chatId: string, patch: ChatPatch): Promise<void>;
}

export const replySchema = z.object({ chat_id: z.string().uuid(), text: z.string(), restaurant_id: z.string().nullish() });
export const chatActionSchema = z.object({
  chat_id: z.string().uuid(),
  action: z.enum(["give_leo", "close", "seen"]),
  restaurant_id: z.string().nullish(),
});

export type ActionResult = { status: number; body: { success: boolean; error?: string } };
const ok: ActionResult = { status: 200, body: { success: true } };
const fail = (status: number, error: string): ActionResult => ({ status, body: { success: false, error } });
const NOT_FOUND = () => fail(404, "Chat nahi mili");

export async function sendStaffReply(
  who: { restaurantId: string; staffId: string },
  input: { chatId: string; text: string },
  deps: { store: ChatStore; send: Sender; now?: number },
): Promise<ActionResult> {
  const { store, send } = deps;
  const now = deps.now ?? Date.now();
  const text = input.text.trim();
  if (!text) return fail(400, "Paigham khali hai");
  if (text.length > REPLY_MAX_CHARS) return fail(400, `Paigham ${REPLY_MAX_CHARS} harf se lamba nahi ho sakta`);

  const chat = await store.getChat(who.restaurantId, input.chatId);
  if (!chat) return NOT_FOUND();
  if (!(await store.agentEnabled(who.restaurantId))) return fail(403, "WhatsApp is restaurant ke liye band hai, jawab nahi bheja ja sakta");
  if (windowLeftMs(chat.last_inbound_at, now) <= 0) return fail(409, WINDOW_CLOSED_ERROR);
  const sent = await store.staffRepliesSince(who.restaurantId, who.staffId, new Date(now - 60_000).toISOString());
  if (sent >= REPLIES_PER_MINUTE) return fail(429, "Bohat zyada paigham, ek minute ruk kar bhejein");

  const result = await send({ phoneNumberId: chat.phone_number_id, to: chat.contact_phone, body: text });
  await store.saveMessage({
    restaurant_id: who.restaurantId, phone_number_id: chat.phone_number_id,
    wa_message_id: result.ok ? result.waMessageId : null, direction: "out", contact_phone: chat.contact_phone,
    type: "text", body: text, status: result.ok ? "sent" : "failed", error: result.ok ? null : result.error.slice(0, 300),
    sender: "staff", staff_user_id: who.staffId,
  });
  if (!result.ok) return fail(502, "Paigham nahi gaya, dobara koshish karein");

  const at = new Date(now).toISOString();
  await store.updateChat(who.restaurantId, chat.id, {
    state: nextState(chat.state, "staff_reply"),
    last_staff_reply_at: at,
    last_message_at: at,
    last_message_preview: text.slice(0, 160),
    last_message_sender: "staff",
    staff_seen_at: at,
  });
  return ok;
}

export async function chatAction(
  restaurantId: string,
  input: { chatId: string; action: "give_leo" | "close" | "seen" },
  deps: { store: ChatStore; now?: number },
): Promise<ActionResult> {
  const chat = await deps.store.getChat(restaurantId, input.chatId);
  if (!chat) return NOT_FOUND();
  const patch: ChatPatch =
    input.action === "seen"
      ? { staff_seen_at: new Date(deps.now ?? Date.now()).toISOString() }
      : { state: nextState(chat.state, input.action), handoff_reason: null, handoff_at: null };
  await deps.store.updateChat(restaurantId, chat.id, patch);
  return ok;
}
