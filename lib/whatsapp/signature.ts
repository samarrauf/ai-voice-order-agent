import { createHmac, timingSafeEqual } from "crypto";

/** Checks Meta's X-Hub-Signature-256 ("sha256=<hex>") against the RAW body. Missing secret or header = false. */
export function verifySignature(rawBody: string, header: string | null, appSecret: string | undefined): boolean {
  if (!appSecret || !header) return false;
  const m = /^sha256=([0-9a-fA-F]{64})$/.exec(header.trim());
  if (!m) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest();
  const got = Buffer.from(m[1], "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Constant-time string compare (for the verify token). */
export function safeEqual(a: string | null | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const ha = createHmac("sha256", "cmp").update(a).digest();
  const hb = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(ha, hb);
}
