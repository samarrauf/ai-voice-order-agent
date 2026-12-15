import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/staff-auth";
import { chatStore } from "@/lib/whatsapp/chats-store";

// W1b: what the Conversations tab and the "insan chahiye" alert poll. Never cached.
//   GET                 { enabled, chats }
//   GET ?view=summary   { enabled, needed }   (every dashboard page)
//   GET ?chat=<id>      { enabled, chat, messages }
// The restaurant always comes from the login session.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ success: false, error }, { status, headers });

export async function GET(request: Request) {
  const auth = await requireCapability(request, "handle_conversations");
  if (!auth.ok) return auth.response;
  const rid = auth.staff.restaurantId;
  const q = new URL(request.url).searchParams;
  try {
    const enabled = await chatStore.agentEnabled(rid);
    const chatId = q.get("chat");
    if (chatId) {
      const chat = UUID.test(chatId) ? await chatStore.getChat(rid, chatId) : null;
      if (!chat) return fail("Chat nahi mili", 404);
      return NextResponse.json({ success: true, enabled, chat, messages: await chatStore.thread(rid, chat.contact_phone) }, { headers });
    }
    if (q.get("view") === "summary") {
      return NextResponse.json({ success: true, enabled, needed: await chatStore.neededChats(rid) }, { headers });
    }
    return NextResponse.json({ success: true, enabled, chats: await chatStore.listChats(rid) }, { headers });
  } catch (error) {
    console.error(`[whatsapp] staff load failed${error instanceof Error ? ` (${error.name})` : ""}`);
    return fail("chats load nahi huin", 500);
  }
}
