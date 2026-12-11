import { sendWhatsAppText, type SendResult } from "./send";

// W1: store every WhatsApp message; reply with one fixed test text, only to allowlisted numbers.
// All DB access goes through `WhatsAppStore`, so tests can run without a network.

export const TEST_REPLY = "Leo (test): aap ka paigham mil gaya.";
export const MAX_BODY_CHARS = 4000;

export type MessageRow = {
  restaurant_id: string;
  phone_number_id: string;
  wa_message_id: string | null;
  direction: "in" | "out";
  contact_phone: string;
  type: string;
  body: string | null;
  status: string;
  error: string | null;
};

export interface WhatsAppStore {
  findNumber(phoneNumberId: string): Promise<{ restaurant_id: string; active: boolean } | null>;
  agentEnabled(restaurantId: string): Promise<boolean>;
  /** "duplicate" when wa_message_id already exists. */
  insertMessage(row: MessageRow): Promise<"inserted" | "duplicate">;
  /** Only touches an 'out' row of this restaurant and number. */
  updateStatus(args: { restaurantId: string; phoneNumberId: string; waMessageId: string; status: string; error: string | null }): Promise<void>;
}

export type Sender = (a: { phoneNumberId: string; to: string; body: string }) => Promise<SendResult>;

export function parseAllowlist(raw: string | undefined): Set<string> {
  return new Set((raw ?? "").split(",").map((s) => s.replace(/\D/g, "")).filter(Boolean));
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Short, harmless text for non-text messages (never the media itself). */
export function bodyFor(msg: Record<string, unknown>): string | null {
  const type = str(msg.type);
  let text = "";
  if (type === "text") text = str(obj(msg.text).body);
  else if (type === "button") text = str(obj(msg.button).text);
  else if (type === "interactive") {
    const i = obj(msg.interactive);
    text = str(obj(i.button_reply).title) || str(obj(i.list_reply).title);
  } else if (type === "location") {
    const l = obj(msg.location);
    text = str(l.name) || str(l.address);
  } else if (["image", "video", "document", "audio", "voice", "sticker"].includes(type)) {
    text = str(obj(msg[type]).caption);
  }
  text = text.slice(0, MAX_BODY_CHARS);
  return text ? text : null;
}

/** Never log secrets: only a short fixed label plus the error name. */
function logSafe(label: string, e: unknown) {
  console.error(`[whatsapp] ${label}${e instanceof Error ? ` (${e.name})` : ""}`);
}

export async function handleWebhook(
  payload: unknown,
  deps: { store: WhatsAppStore; allowlist: Set<string>; send?: Sender },
): Promise<void> {
  const send: Sender = deps.send ?? ((a) => sendWhatsAppText(a));
  for (const entry of arr(obj(payload).entry)) {
    for (const change of arr(obj(entry).changes)) {
      try {
        const value = obj(obj(change).value);
        const phoneNumberId = str(obj(value.metadata).phone_number_id);
        if (!phoneNumberId) continue;
        const number = await deps.store.findNumber(phoneNumberId);
        if (!number || !number.active) continue;
        if (!(await deps.store.agentEnabled(number.restaurant_id))) continue;
        const rid = number.restaurant_id;

        for (const raw of arr(value.messages)) {
          try {
            const msg = obj(raw);
            const id = str(msg.id);
            const from = str(msg.from).replace(/\D/g, "");
            if (!id || !from) continue;
            const saved = await deps.store.insertMessage({
              restaurant_id: rid, phone_number_id: phoneNumberId, wa_message_id: id, direction: "in",
              contact_phone: from, type: str(msg.type).slice(0, 30) || "unknown", body: bodyFor(msg),
              status: "received", error: null,
            });
            if (saved === "duplicate") continue;
            if (!deps.allowlist.has(from)) continue;
            const result = await send({ phoneNumberId, to: from, body: TEST_REPLY });
            await deps.store.insertMessage({
              restaurant_id: rid, phone_number_id: phoneNumberId,
              wa_message_id: result.ok ? result.waMessageId : null, direction: "out",
              contact_phone: from, type: "text", body: TEST_REPLY,
              status: result.ok ? "sent" : "failed", error: result.ok ? null : result.error.slice(0, 300),
            });
          } catch (e) { logSafe("message failed", e); }
        }

        for (const raw of arr(value.statuses)) {
          try {
            const st = obj(raw);
            const id = str(st.id);
            const status = str(st.status);
            if (!id || !["sent", "delivered", "read", "failed"].includes(status)) continue;
            const err = obj(arr(st.errors)[0]);
            const errText = status === "failed" ? (str(err.title) || str(err.message) || "failed").slice(0, 300) : null;
            await deps.store.updateStatus({ restaurantId: rid, phoneNumberId, waMessageId: id, status, error: errText });
          } catch (e) { logSafe("status failed", e); }
        }
      } catch (e) { logSafe("change failed", e); }
    }
  }
}
