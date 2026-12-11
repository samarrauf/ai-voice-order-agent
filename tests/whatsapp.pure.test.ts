import { createHmac } from "crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { MessageRow, WhatsAppStore } from "@/lib/whatsapp/handler";

// In-memory store: no network, no Supabase. Meta/Graph calls are mocked via fetch.
const mem = vi.hoisted(() => ({
  numbers: new Map<string, { restaurant_id: string; active: boolean }>(),
  flags: new Map<string, boolean>(),
  rows: [] as MessageRow[],
}));
vi.mock("@/lib/whatsapp/store", () => {
  const store: WhatsAppStore = {
    async findNumber(id) { return mem.numbers.get(id) ?? null; },
    async agentEnabled(r) { return mem.flags.get(r) === true; },
    async insertMessage(row) {
      if (row.wa_message_id && mem.rows.some((x) => x.wa_message_id === row.wa_message_id)) return "duplicate";
      mem.rows.push({ ...row });
      return "inserted";
    },
    async updateStatus(a) {
      for (const r of mem.rows) {
        if (r.wa_message_id === a.waMessageId && r.restaurant_id === a.restaurantId && r.phone_number_id === a.phoneNumberId && r.direction === "out") {
          r.status = a.status; r.error = a.error;
        }
      }
    },
  };
  return { supabaseStore: store };
});

import { GET, POST } from "@/app/api/whatsapp/webhook/route";
import { sendWhatsAppText } from "@/lib/whatsapp/send";

const SECRET = "app-secret-for-tests";
const TOKEN_SECRET = "SUPER-SECRET-ACCESS-TOKEN";
const PNID_A = "1000000001", PNID_B = "1000000002";
const RID_A = "rid-a", RID_B = "rid-b";
const ALLOWED = "447700900001", OTHER = "447700900002";

const sign = (body: string, secret = SECRET) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const inbound = (pnid: string, from: string, id: string, extra: Record<string, unknown> = { type: "text", text: { body: "hi" } }) =>
  JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: pnid }, messages: [{ id, from, ...extra }] } }] }] });
const status = (pnid: string, id: string, st: string) =>
  JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: pnid }, statuses: [{ id, status: st }] } }] }] });
const post = (body: string, sig: string | null = sign(body)) =>
  POST(new Request("http://localhost/api/whatsapp/webhook", { method: "POST", headers: sig ? { "x-hub-signature-256": sig } : {}, body }));

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  process.env.WHATSAPP_APP_SECRET = SECRET;
  process.env.WHATSAPP_VERIFY_TOKEN = "verify-me";
  process.env.WHATSAPP_ACCESS_TOKEN = TOKEN_SECRET;
  process.env.WHATSAPP_TEST_ALLOWLIST = `+${ALLOWED}, 44 7700 900003`;
  delete process.env.WHATSAPP_GRAPH_VERSION;
  mem.numbers.clear(); mem.flags.clear(); mem.rows.length = 0;
  mem.numbers.set(PNID_A, { restaurant_id: RID_A, active: true });
  mem.numbers.set(PNID_B, { restaurant_id: RID_B, active: true });
  mem.flags.set(RID_A, true); mem.flags.set(RID_B, true);
  let n = 0;
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: `wamid.OUT${++n}` }] }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("GET verification", () => {
  const get = (q: string) => GET(new Request(`http://localhost/api/whatsapp/webhook?${q}`));
  it("right token returns the challenge", async () => {
    const r = await get("hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345");
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("12345");
  });
  it("wrong or missing token = 403", async () => {
    expect((await get("hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1")).status).toBe(403);
    expect((await get("hub.mode=subscribe&hub.challenge=1")).status).toBe(403);
  });
  it("403 when the server token is not configured", async () => {
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    expect((await get("hub.mode=subscribe&hub.verify_token=&hub.challenge=1")).status).toBe(403);
  });
});

describe("POST signature", () => {
  it("good signature is stored", async () => {
    const r = await post(inbound(PNID_A, OTHER, "wamid.1"));
    expect(r.status).toBe(200);
    expect(mem.rows).toHaveLength(1);
    expect(mem.rows[0]).toMatchObject({ direction: "in", restaurant_id: RID_A, body: "hi", contact_phone: OTHER });
  });
  it("wrong signature = 401, nothing stored or sent", async () => {
    const body = inbound(PNID_A, ALLOWED, "wamid.2");
    expect((await post(body, sign(body, "other-secret"))).status).toBe(401);
    expect(mem.rows).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("missing or malformed signature = 401", async () => {
    const body = inbound(PNID_A, ALLOWED, "wamid.3");
    expect((await post(body, null)).status).toBe(401);
    expect((await post(body, "sha256=zz")).status).toBe(401);
    expect(mem.rows).toHaveLength(0);
  });
  it("401 when the app secret is not configured", async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    const body = inbound(PNID_A, ALLOWED, "wamid.4");
    expect((await post(body, sign(body))).status).toBe(401);
  });
  it("signature covers the raw body (a changed body fails)", async () => {
    const body = inbound(PNID_A, ALLOWED, "wamid.5");
    expect((await post(body + " ", sign(body))).status).toBe(401);
  });
  it("signed garbage JSON still answers 200", async () => {
    expect((await post("not json")).status).toBe(200);
    expect(mem.rows).toHaveLength(0);
  });
});

describe("routing and flag", () => {
  it("unknown phone_number_id: 200, nothing stored", async () => {
    expect((await post(inbound("999", ALLOWED, "wamid.6"))).status).toBe(200);
    expect(mem.rows).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("inactive number: nothing stored", async () => {
    mem.numbers.set(PNID_A, { restaurant_id: RID_A, active: false });
    await post(inbound(PNID_A, ALLOWED, "wamid.7"));
    expect(mem.rows).toHaveLength(0);
  });
  it("flag OFF: nothing stored, nothing sent, even for an allowlisted number", async () => {
    mem.flags.set(RID_A, false);
    expect((await post(inbound(PNID_A, ALLOWED, "wamid.8"))).status).toBe(200);
    expect(mem.rows).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("one restaurant's message never lands in the other's rows", async () => {
    await post(inbound(PNID_A, OTHER, "wamid.9"));
    await post(inbound(PNID_B, OTHER, "wamid.10"));
    expect(mem.rows.find((r) => r.wa_message_id === "wamid.9")?.restaurant_id).toBe(RID_A);
    expect(mem.rows.find((r) => r.wa_message_id === "wamid.10")?.restaurant_id).toBe(RID_B);
  });
});

describe("storage and reply", () => {
  it("duplicate wa_message_id: one row, one reply", async () => {
    const body = inbound(PNID_A, ALLOWED, "wamid.11");
    await post(body); await post(body);
    expect(mem.rows.filter((r) => r.direction === "in")).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("allowlisted number gets the fixed test reply, saved as 'out' with Meta's id", async () => {
    await post(inbound(PNID_A, ALLOWED, "wamid.12"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain(`/${PNID_A}/messages`);
    expect(JSON.parse(init.body).text.body).toBe("Leo (test): aap ka paigham mil gaya.");
    expect(JSON.parse(init.body).to).toBe(ALLOWED);
    const out = mem.rows.find((r) => r.direction === "out")!;
    expect(out).toMatchObject({ wa_message_id: "wamid.OUT1", status: "sent", restaurant_id: RID_A });
  });
  it("number outside the allowlist: stored, but nothing sent", async () => {
    await post(inbound(PNID_A, OTHER, "wamid.13"));
    expect(mem.rows).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("empty allowlist sends to nobody", async () => {
    process.env.WHATSAPP_TEST_ALLOWLIST = "";
    await post(inbound(PNID_A, ALLOWED, "wamid.14"));
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a failed send is logged as a failed 'out' row without the token", async () => {
    fetchMock.mockImplementation(async () => new Response("{}", { status: 400 }));
    expect((await post(inbound(PNID_A, ALLOWED, "wamid.15"))).status).toBe(200);
    const out = mem.rows.find((r) => r.direction === "out")!;
    expect(out.status).toBe("failed");
    expect(JSON.stringify(out)).not.toContain(TOKEN_SECRET);
  });
  it("voice, image, location, sticker and unknown types do not crash", async () => {
    const types: Record<string, unknown>[] = [
      { type: "audio", audio: { id: "m1", voice: true } },
      { type: "image", image: { id: "m2", caption: "pic" } },
      { type: "location", location: { latitude: 1, longitude: 2, name: "Home" } },
      { type: "sticker", sticker: { id: "m3" } },
      { type: "weird_new_type" },
      { type: "text", text: { body: "x".repeat(9000) } },
    ];
    for (const [i, t] of types.entries()) expect((await post(inbound(PNID_A, OTHER, `wamid.t${i}`, t))).status).toBe(200);
    expect(mem.rows).toHaveLength(types.length);
    expect(mem.rows[1].body).toBe("pic");
    expect(mem.rows[2].body).toBe("Home");
    expect(mem.rows[0].body).toBeNull();
    expect(mem.rows[5].body).toHaveLength(4000);
  });
});

describe("status updates", () => {
  it("updates the matching 'out' row only", async () => {
    await post(inbound(PNID_A, ALLOWED, "wamid.20"));
    await post(status(PNID_A, "wamid.OUT1", "delivered"));
    expect(mem.rows.find((r) => r.direction === "out")?.status).toBe("delivered");
    await post(status(PNID_A, "wamid.OUT1", "read"));
    expect(mem.rows.find((r) => r.direction === "out")?.status).toBe("read");
  });
  it("another restaurant's number cannot change the row; inbound rows are untouched", async () => {
    await post(inbound(PNID_A, ALLOWED, "wamid.21"));
    await post(status(PNID_B, "wamid.OUT1", "failed"));
    expect(mem.rows.find((r) => r.direction === "out")?.status).toBe("sent");
    await post(status(PNID_A, "wamid.21", "read"));
    expect(mem.rows.find((r) => r.direction === "in")?.status).toBe("received");
  });
  it("flag OFF ignores status updates too", async () => {
    await post(inbound(PNID_A, ALLOWED, "wamid.22"));
    mem.flags.set(RID_A, false);
    await post(status(PNID_A, "wamid.OUT1", "read"));
    expect(mem.rows.find((r) => r.direction === "out")?.status).toBe("sent");
  });
});

describe("sendWhatsAppText", () => {
  it("uses the default stable version and a Bearer header", async () => {
    const r = await sendWhatsAppText({ phoneNumberId: PNID_A, to: ALLOWED, body: "x" });
    expect(r).toEqual({ ok: true, waMessageId: "wamid.OUT1" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/^https:\/\/graph\.facebook\.com\/v\d+\.\d+\//);
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN_SECRET}`);
  });
  it("honours WHATSAPP_GRAPH_VERSION", async () => {
    process.env.WHATSAPP_GRAPH_VERSION = "v99.0";
    await sendWhatsAppText({ phoneNumberId: PNID_A, to: ALLOWED, body: "x" });
    expect(String(fetchMock.mock.calls[0][0])).toContain("/v99.0/");
  });
  it("errors never contain the token (http error, network error, timeout, no id, no token)", async () => {
    const cases: (() => Promise<Response>)[] = [
      async () => new Response(`bad ${TOKEN_SECRET}`, { status: 401 }),
      async () => { throw new Error(`boom ${TOKEN_SECRET}`); },
      async () => { throw Object.assign(new Error(`slow ${TOKEN_SECRET}`), { name: "TimeoutError" }); },
      async () => new Response("{}", { status: 200 }),
    ];
    for (const c of cases) {
      fetchMock.mockImplementationOnce(c);
      const r = await sendWhatsAppText({ phoneNumberId: PNID_A, to: ALLOWED, body: "x" });
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toContain(TOKEN_SECRET);
      expect(JSON.stringify(r)).not.toContain("SECRET");
    }
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    const r = await sendWhatsAppText({ phoneNumberId: PNID_A, to: ALLOWED, body: "x" });
    expect(r.ok).toBe(false);
  });
  it("sets an 8 second timeout signal and does not retry", async () => {
    fetchMock.mockImplementationOnce(async () => new Response("{}", { status: 500 }));
    await sendWhatsAppText({ phoneNumberId: PNID_A, to: ALLOWED, body: "x" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
  it("console logs from the webhook never contain the token", async () => {
    fetchMock.mockImplementation(async () => { throw new Error(TOKEN_SECRET); });
    await post(inbound(PNID_A, ALLOWED, "wamid.30"));
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).not.toContain(TOKEN_SECRET);
  });
});
