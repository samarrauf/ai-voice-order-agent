// Sends a plain text WhatsApp message through Meta's Graph API (Cloud API).
// Never throws; never puts the access token in an error. No retry (Meta may have delivered it anyway).

const DEFAULT_GRAPH_VERSION = "v23.0";
const TIMEOUT_MS = 8000;

export type SendResult = { ok: true; waMessageId: string } | { ok: false; error: string };

export async function sendWhatsAppText(args: {
  phoneNumberId: string;
  to: string;
  body: string;
  fetchImpl?: typeof fetch;
}): Promise<SendResult> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!token) return { ok: false, error: "whatsapp access token is not configured" };
  const version = process.env.WHATSAPP_GRAPH_VERSION?.trim() || DEFAULT_GRAPH_VERSION;
  if (!/^v\d+\.\d+$/.test(version)) return { ok: false, error: "invalid graph version setting" };
  if (!/^\d{5,20}$/.test(args.phoneNumberId)) return { ok: false, error: "invalid phone number id" };

  const doFetch = args.fetchImpl ?? fetch;
  try {
    const res = await doFetch(`https://graph.facebook.com/${version}/${args.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: args.to,
        type: "text",
        text: { body: args.body, preview_url: false },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, error: `meta send failed (http ${res.status})` };
    const json = (await res.json().catch(() => null)) as { messages?: { id?: unknown }[] } | null;
    const id = json?.messages?.[0]?.id;
    if (typeof id !== "string" || !id) return { ok: false, error: "meta send returned no message id" };
    return { ok: true, waMessageId: id };
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { ok: false, error: timedOut ? "meta send timed out" : "meta send failed (network)" };
  }
}
