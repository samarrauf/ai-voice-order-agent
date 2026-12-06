import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signSession, verifySession } from "@/lib/session";

// Review: base64url ignores spare padding bits, so one signature has several spellings. Only the canonical one is accepted.

const SECRET = randomBytes(48).toString("base64url"); // random at run time: no secret is written in this file
const staff = { staffId: "11111111-1111-4111-8111-111111111111", restaurantId: "22222222-2222-4222-8222-222222222222", role: "owner" as const };
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

describe("verifySession canonical signature", () => {
  it("accepts the token it signed", () => {
    expect(verifySession(signSession(staff, 1000, SECRET), 2000, SECRET)?.staffId).toBe(staff.staffId);
  });

  it("refuses the same signature written with different spare bits in the last character", () => {
    const token = signSession(staff, 1000, SECRET);
    const last = token[token.length - 1];
    const v = ALPHABET.indexOf(last);
    // the last char of a 43-char signature carries 4 real bits; the low 2 bits are padding
    const sibling = ALPHABET[(v & ~3) | ((v + 1) & 3)];
    expect(sibling).not.toBe(last);
    expect(verifySession(token.slice(0, -1) + sibling, 2000, SECRET)).toBeNull();
  });
});
