import { NextResponse } from "next/server";
import { requireCapability, restaurantMismatch } from "@/lib/staff-auth";
import { chatStore } from "@/lib/whatsapp/chats-store";
import { sendWhatsAppText } from "@/lib/whatsapp/send";
import { replySchema, sendStaffReply } from "@/lib/whatsapp/staff-actions";

// W1b: a staff member's WhatsApp reply (free text, only inside Meta's 24h window; no templates).

export const maxDuration = 30;

export async function POST(request: Request) {
  const auth = await requireCapability(request, "handle_conversations");
  if (!auth.ok) return auth.response;

  const parsed = replySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: "invalid body" }, { status: 400 });
  const mismatch = restaurantMismatch(parsed.data.restaurant_id, auth.staff);
  if (mismatch) return mismatch;

  try {
    const result = await sendStaffReply(
      auth.staff,
      { chatId: parsed.data.chat_id, text: parsed.data.text },
      { store: chatStore, send: (a) => sendWhatsAppText(a) },
    );
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error(`[whatsapp] staff reply failed${error instanceof Error ? ` (${error.name})` : ""}`);
    return NextResponse.json({ success: false, error: "jawab bhejne mein masla hua" }, { status: 500 });
  }
}
