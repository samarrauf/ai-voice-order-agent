import { handleWebhook, parseAllowlist } from "@/lib/whatsapp/handler";
import { safeEqual, verifySignature } from "@/lib/whatsapp/signature";
import { supabaseStore } from "@/lib/whatsapp/store";

// Meta WhatsApp Cloud API webhook (W1). Auth = Meta's HMAC signature, not x-tool-secret / staff login.
// POST always answers 200 once the signature is good (so Meta does not retry); bad signature = 401, nothing stored.

export const maxDuration = 30;

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const ok = q.get("hub.mode") === "subscribe" && safeEqual(q.get("hub.verify_token"), process.env.WHATSAPP_VERIFY_TOKEN);
  const challenge = q.get("hub.challenge");
  if (!ok || challenge === null) return new Response("forbidden", { status: 403 });
  return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
}

export async function POST(request: Request) {
  const raw = await request.text();
  if (!verifySignature(raw, request.headers.get("x-hub-signature-256"), process.env.WHATSAPP_APP_SECRET)) {
    return new Response("invalid signature", { status: 401 });
  }
  try {
    const payload = JSON.parse(raw);
    await handleWebhook(payload, { store: supabaseStore, allowlist: parseAllowlist(process.env.WHATSAPP_TEST_ALLOWLIST) });
  } catch (e) {
    console.error(`[whatsapp] webhook failed${e instanceof Error ? ` (${e.name})` : ""}`);
  }
  return new Response("ok", { status: 200 });
}
