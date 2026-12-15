import "server-only";
import { supabaseAdmin } from "@/lib/supabase/server";
import type { ChatRow, ChatStore, ThreadMessage } from "./staff-actions";
import { supabaseStore } from "./store";

// W1b: Supabase side of the Conversations tab (service role; every query is filtered by restaurant_id).

const CHAT_COLUMNS =
  "id, contact_phone, contact_name, phone_number_id, state, handoff_reason, handoff_at, last_inbound_at, last_message_at, last_message_preview, last_message_sender, staff_seen_at, lead_type";

export const chatStore: ChatStore = {
  agentEnabled: (restaurantId) => supabaseStore.agentEnabled(restaurantId),
  async listChats(restaurantId) {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_chats").select(CHAT_COLUMNS).eq("restaurant_id", restaurantId)
      .order("last_message_at", { ascending: false }).limit(300);
    if (error) throw new Error("whatsapp chats load failed");
    return data as ChatRow[];
  },
  async neededChats(restaurantId) {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_chats").select(CHAT_COLUMNS).eq("restaurant_id", restaurantId).eq("state", "human_needed")
      .order("handoff_at", { ascending: true }).limit(50);
    if (error) throw new Error("whatsapp chats load failed");
    return data as ChatRow[];
  },
  async getChat(restaurantId, chatId) {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_chats").select(CHAT_COLUMNS).eq("restaurant_id", restaurantId).eq("id", chatId).maybeSingle();
    if (error) throw new Error("whatsapp chat load failed");
    return data as ChatRow | null;
  },
  async thread(restaurantId, phone) {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_messages")
      .select("id, direction, sender, staff_user_id, type, body, status, created_at")
      .eq("restaurant_id", restaurantId).eq("contact_phone", phone)
      .order("created_at", { ascending: false }).limit(200);
    if (error) throw new Error("whatsapp messages load failed");
    const ids = [...new Set(data.map((m) => m.staff_user_id).filter((id): id is string => !!id))];
    const names = new Map<string, string>();
    if (ids.length) {
      const staff = await supabaseAdmin.from("staff_accounts").select("id, username").eq("restaurant_id", restaurantId).in("id", ids);
      for (const s of staff.data ?? []) names.set(s.id, s.username);
    }
    return data.reverse().map(
      (m): ThreadMessage => ({
        id: m.id,
        sender: m.sender ?? (m.direction === "in" ? "customer" : "leo"),
        staff_name: m.staff_user_id ? (names.get(m.staff_user_id) ?? null) : null,
        type: m.type,
        body: m.body,
        status: m.status,
        created_at: m.created_at,
      }),
    );
  },
  async staffRepliesSince(restaurantId, staffId, sinceIso) {
    const { count, error } = await supabaseAdmin
      .from("whatsapp_messages").select("id", { count: "exact", head: true })
      .eq("restaurant_id", restaurantId).eq("staff_user_id", staffId).gte("created_at", sinceIso);
    if (error) throw new Error("whatsapp rate check failed");
    return count ?? 0;
  },
  async saveMessage(row) {
    await supabaseStore.insertMessage(row);
  },
  async updateChat(restaurantId, chatId, patch) {
    const { error } = await supabaseAdmin.from("whatsapp_chats").update(patch).eq("restaurant_id", restaurantId).eq("id", chatId);
    if (error) throw new Error("whatsapp chat update failed");
  },
};
