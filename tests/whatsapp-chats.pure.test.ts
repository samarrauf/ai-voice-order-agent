import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffSession } from "@/lib/session";
import type { ChatRow, ChatStore } from "@/lib/whatsapp/staff-actions";
import type { MessageRow } from "@/lib/whatsapp/handler";

// W1b staff side: chat rules, alert logic and the three staff routes. No network, no Supabase, no real numbers.

const mem = vi.hoisted(() => ({
  chats: [] as (ChatRow & { restaurant_id: string; last_staff_reply_at?: string })[],
  messages: [] as (MessageRow & { created_at: number })[],
  flags: new Map<string, boolean>(),
}));

vi.mock("@/lib/staff-active", () => ({ confirmStaffActive: async (s: StaffSession) => s }));
vi.mock("@/lib/whatsapp/chats-store", () => {
  const mine = (rid: string) => mem.chats.filter((c) => c.restaurant_id === rid);
  const chatStore: ChatStore = {
    async agentEnabled(rid) { return mem.flags.get(rid) === true; },
    async listChats(rid) { return mine(rid); },
    async neededChats(rid) { return mine(rid).filter((c) => c.state === "human_needed"); },
    async getChat(rid, id) { const c = mine(rid).find((x) => x.id === id); return c ? { ...c } : null; },
    async thread(rid, phone) {
      return mem.messages
        .filter((m) => m.restaurant_id === rid && m.contact_phone === phone)
        .map((m, i) => ({ id: String(i), sender: m.sender!, staff_name: null, type: m.type, body: m.body, status: m.status, created_at: new Date(m.created_at).toISOString() }));
    },
    async staffRepliesSince(rid, staffId, since) {
      return mem.messages.filter((m) => m.restaurant_id === rid && m.staff_user_id === staffId && m.created_at >= Date.parse(since)).length;
    },
    async saveMessage(row) { mem.messages.push({ ...row, created_at: Date.now() }); },
    async updateChat(rid, id, patch) { Object.assign(mine(rid).find((c) => c.id === id)!, patch); },
  };
  return { chatStore };
});

import { GET } from "@/app/api/staff/whatsapp/route";
import { POST as REPLY } from "@/app/api/staff/whatsapp/reply/route";
import { POST as CHAT } from "@/app/api/staff/whatsapp/chat/route";
import { SESSION_COOKIE, signSession } from "@/lib/session";
import {
  WINDOW_CLOSED_ERROR, displayName, handoffWord, isUnread, leoMayReply, needsRing, nextState, sortChats, waitMinutes, waitTone, windowLabel, windowLeftMs,
} from "@/lib/whatsapp/chat-state";
import { markHandoff } from "@/lib/whatsapp/handoff";
import { REPLIES_PER_MINUTE, REPLY_MAX_CHARS } from "@/lib/whatsapp/staff-actions";

const RID_A = "aaaaaaaa-0000-4000-8000-000000000001", RID_B = "bbbbbbbb-0000-4000-8000-000000000002";
const CHAT_A = "cccccccc-0000-4000-8000-000000000001", CHAT_B = "cccccccc-0000-4000-8000-000000000002";
const STAFF = "dddddddd-0000-4000-8000-000000000001";
const PHONE = "447700900001";
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const chatRow = (id: string, restaurant_id: string, over: Partial<ChatRow> = {}) => ({
  id, restaurant_id, contact_phone: PHONE, contact_name: "Ahmed", phone_number_id: "1000000001", state: "human_needed" as const,
  handoff_reason: "x", handoff_at: hoursAgo(0.1), last_inbound_at: hoursAgo(1), last_message_at: hoursAgo(1),
  last_message_preview: "insan", last_message_sender: "customer" as const, staff_seen_at: null, lead_type: "followup" as const, ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "test-only-session-secret-0123456789-abcdefgh");
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "test-token");
  mem.chats.length = 0; mem.messages.length = 0; mem.flags.clear();
  mem.chats.push(chatRow(CHAT_A, RID_A), chatRow(CHAT_B, RID_B, { contact_name: "Bilal" }));
  mem.flags.set(RID_A, true); mem.flags.set(RID_B, true);
  let n = 0;
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ messages: [{ id: `wamid.S${++n}` }] }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const cookie = (rid = RID_A, role: "owner" | "staff" = "staff") => `${SESSION_COOKIE}=${signSession({ staffId: STAFF, restaurantId: rid, role })}`;
const req = (path: string, body: unknown, login: string | null = cookie()) =>
  new Request(`http://localhost/api/staff/whatsapp${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: login ? { cookie: login } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const reply = (body: unknown, login?: string | null) => REPLY(req("/reply", body, login));
const action = (act: string, chat_id = CHAT_A, login?: string | null) => CHAT(req("/chat", { chat_id, action: act }, login));
const chatA = () => mem.chats[0];

describe("state changes", () => {
  it("leo -> human_needed -> human_active -> closed, and back to Leo", () => {
    const needed = nextState("leo", "handoff");
    const active = nextState(needed, "staff_reply");
    const closed = nextState(active, "close");
    expect([needed, active, closed, nextState(active, "give_leo"), nextState(closed, "inbound")]).toEqual(["human_needed", "human_active", "closed", "leo", "leo"]);
    expect(nextState("human_active", "handoff")).toBe("human_active");
    expect(nextState("human_needed", "inbound")).toBe("human_needed");
    expect((["leo", "human_needed", "human_active", "closed"] as const).map(leoMayReply)).toEqual([true, false, false, true]);
  });
  it("handoff words are whole starts of words", () => {
    expect(handoffWord("Refunds?")).toBe("refund");
    expect(handoffWord("I want a HUMAN")).toBe("human");
    expect(handoffWord("chicken tikka")).toBeNull();
    expect(handoffWord("superhuman")).toBeNull();
    expect(handoffWord(null)).toBeNull();
  });
  it("markHandoff passes a short reason and reports only the first move", async () => {
    let moved = false;
    const calls: string[] = [];
    const store = { async startHandoff(_r: string, _p: string, reason: string) { calls.push(reason); const first = !moved; moved = true; return first; } };
    expect(await markHandoff(RID_A, PHONE, "y".repeat(500), store)).toBe(true);
    expect(await markHandoff(RID_A, PHONE, "again", store)).toBe(false);
    expect(calls[0]).toHaveLength(200);
  });
});

describe("window and alert logic", () => {
  const now = Date.parse("2030-01-02T12:00:00Z");
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  it("24 hour window", () => {
    expect(windowLeftMs(at(23 * 60), now)).toBe(3_600_000);
    expect(windowLeftMs(at(24 * 60), now)).toBe(0);
    expect(windowLeftMs(null, now)).toBe(0);
    expect(windowLabel(at(60), now)).toBe("23 ghante baqi");
    expect(windowLabel(at(23 * 60 + 30), now)).toBe("30 minute baqi");
    expect(windowLabel(at(25 * 60), now)).toBe("mohlat khatam, jawab band");
  });
  it("waiting time turns red at 5 minutes", () => {
    expect(waitMinutes(at(4.9), now)).toBe(4);
    expect(waitTone(4)).toBe("amber");
    expect(waitTone(5)).toBe("red");
    expect(waitMinutes(null, now)).toBe(0);
  });
  it("'insan chahiye' first (longest waiting on top), then newest message", () => {
    const c = (id: string, state: ChatRow["state"], waited: number, lastMsg: number) => ({ id, state, handoff_at: at(waited), last_message_at: at(lastMsg) });
    const sorted = sortChats([c("new", "leo", 0, 1), c("need-2", "human_needed", 2, 2), c("old", "human_active", 0, 60), c("need-9", "human_needed", 9, 30)]);
    expect(sorted.map((x) => x.id)).toEqual(["need-9", "need-2", "new", "old"]);
  });
  it("sound rings until the chat is opened after the handoff; unread follows the last inbound", () => {
    const base = { state: "human_needed" as const, handoff_at: at(10) };
    expect(needsRing({ ...base, staff_seen_at: null })).toBe(true);
    expect(needsRing({ ...base, staff_seen_at: at(20) })).toBe(true);
    expect(needsRing({ ...base, staff_seen_at: at(1) })).toBe(false);
    expect(needsRing({ ...base, state: "human_active", staff_seen_at: null })).toBe(false);
    expect(isUnread({ last_inbound_at: at(1), staff_seen_at: at(2) })).toBe(true);
    expect(isUnread({ last_inbound_at: at(2), staff_seen_at: at(1) })).toBe(false);
    expect(displayName({ contact_name: null, contact_phone: PHONE })).toBe(`+${PHONE}`);
  });
});

describe("login and tenancy", () => {
  it("no login = 401 on all three routes, nothing sent", async () => {
    expect((await GET(req("", undefined, null))).status).toBe(401);
    expect((await reply({ chat_id: CHAT_A, text: "hi" }, null)).status).toBe(401);
    expect((await action("close", CHAT_A, null)).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("list and summary show only the session restaurant's chats", async () => {
    for (const path of ["", "?view=summary"]) {
      const json = await (await GET(req(path, undefined))).json();
      const rows = (json.chats ?? json.needed) as ChatRow[];
      expect(rows.map((c) => c.id)).toEqual([CHAT_A]);
    }
  });
  it("another restaurant's chat = 404 to read, reply or change", async () => {
    expect((await GET(req(`?chat=${CHAT_B}`, undefined))).status).toBe(404);
    expect((await reply({ chat_id: CHAT_B, text: "hi" })).status).toBe(404);
    expect((await action("close", CHAT_B)).status).toBe(404);
    expect(mem.chats[1].state).toBe("human_needed");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a different restaurant_id in the body = 403", async () => {
    expect((await reply({ chat_id: CHAT_A, text: "hi", restaurant_id: RID_B })).status).toBe(403);
    expect((await CHAT(req("/chat", { chat_id: CHAT_A, action: "close", restaurant_id: RID_B }))).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("staff reply", () => {
  it("sends from the chat's business number, saves as staff and makes the chat human_active", async () => {
    expect((await reply({ chat_id: CHAT_A, text: "  Ji, batayen  " })).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/1000000001/messages");
    expect(JSON.parse(init.body)).toMatchObject({ to: PHONE, text: { body: "Ji, batayen" } });
    expect(mem.messages).toMatchObject([{ sender: "staff", staff_user_id: STAFF, direction: "out", status: "sent", restaurant_id: RID_A }]);
    expect(chatA()).toMatchObject({ state: "human_active", last_message_sender: "staff" });
    expect(chatA().last_staff_reply_at).toBeTruthy();
    expect(mem.chats[1].state).toBe("human_needed");
  });
  it("flag OFF: 403, nothing sent or saved", async () => {
    mem.flags.set(RID_A, false);
    expect((await reply({ chat_id: CHAT_A, text: "hi" })).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mem.messages).toHaveLength(0);
  });
  it("after 24 hours: clear error, no send", async () => {
    chatA().last_inbound_at = hoursAgo(24.1);
    const res = await reply({ chat_id: CHAT_A, text: "hi" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(WINDOW_CLOSED_ERROR);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(chatA().state).toBe("human_needed");
  });
  it("empty, spaces-only and too long texts are refused", async () => {
    for (const text of ["", "   ", "x".repeat(REPLY_MAX_CHARS + 1)]) expect((await reply({ chat_id: CHAT_A, text })).status).toBe(400);
    expect((await reply({ chat_id: "nope", text: "hi" })).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await reply({ chat_id: CHAT_A, text: "x".repeat(REPLY_MAX_CHARS) })).status).toBe(200);
  });
  it(`at most ${REPLIES_PER_MINUTE} replies a minute per staff login`, async () => {
    for (let i = 0; i < REPLIES_PER_MINUTE; i++) expect((await reply({ chat_id: CHAT_A, text: `m${i}` })).status).toBe(200);
    expect((await reply({ chat_id: CHAT_A, text: "one more" })).status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(REPLIES_PER_MINUTE);
  });
  it("Meta refuses: 502, saved as failed, state unchanged", async () => {
    fetchMock.mockImplementation(async () => new Response("{}", { status: 400 }));
    expect((await reply({ chat_id: CHAT_A, text: "hi" })).status).toBe(502);
    expect(mem.messages[0]).toMatchObject({ status: "failed", sender: "staff" });
    expect(chatA().state).toBe("human_needed");
  });
});

describe("chat actions", () => {
  it("give back to Leo, close and seen", async () => {
    expect((await action("seen")).status).toBe(200);
    expect(chatA().staff_seen_at).toBeTruthy();
    expect(chatA().state).toBe("human_needed");
    await action("give_leo");
    expect(chatA()).toMatchObject({ state: "leo", handoff_at: null, handoff_reason: null });
    await action("close");
    expect(chatA().state).toBe("closed");
    expect((await action("delete")).status).toBe(400);
  });
  it("old chats can still be read while the flag is OFF", async () => {
    mem.flags.set(RID_A, false);
    const json = await (await GET(req(`?chat=${CHAT_A}`, undefined))).json();
    expect(json).toMatchObject({ success: true, enabled: false, chat: { id: CHAT_A } });
  });
});
