import { NextResponse } from "next/server";
import { requireCapability, restaurantMismatch } from "@/lib/staff-auth";
import { chatStore } from "@/lib/whatsapp/chats-store";
import { chatAction, chatActionSchema } from "@/lib/whatsapp/staff-actions";

// W1b: POST { chat_id, action: "give_leo" | "close" | "seen" }. 'seen' = staff opened the chat (stops the sound).

export async function POST(request: Request) {
  const auth = await requireCapability(request, "handle_conversations");
  if (!auth.ok) return auth.response;

  const parsed = chatActionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: "invalid body" }, { status: 400 });
  const mismatch = restaurantMismatch(parsed.data.restaurant_id, auth.staff);
  if (mismatch) return mismatch;

  try {
    const result = await chatAction(auth.staff.restaurantId, { chatId: parsed.data.chat_id, action: parsed.data.action }, { store: chatStore });
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error(`[whatsapp] chat action failed${error instanceof Error ? ` (${error.name})` : ""}`);
    return NextResponse.json({ success: false, error: "tabdeeli save nahi hui" }, { status: 500 });
  }
}
