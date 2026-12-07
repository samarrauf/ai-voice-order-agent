import { describe, expect, it } from "vitest";
import { CANCEL_REFUND_METHODS, refundableByMethod } from "@/lib/order-adjust";

// B9b: a refund goes back the way the money came in. Network-free.

const pay = (method: string, amount: number) => ({ kind: "payment", method, amount });
const refund = (method: string, amount: number) => ({ kind: "refund", method, amount });

describe("refundableByMethod", () => {
  it("one method: all of it, by that method only", () => {
    expect(refundableByMethod([pay("card", 13.5)], 13.5)).toEqual([{ method: "card", pence: 1350 }]);
  });

  it("split payment: each method up to what it paid, minus its own refunds", () => {
    const rows = [pay("cash", 5), pay("card", 8.5), refund("cash", 2)];
    expect(refundableByMethod(rows, 11.5)).toEqual([
      { method: "card", pence: 850 },
      { method: "cash", pence: 300 },
    ]);
  });

  it("a method that was fully refunded is gone", () => {
    expect(refundableByMethod([pay("cash", 5), pay("card", 5), refund("cash", 5)], 5)).toEqual([{ method: "card", pence: 500 }]);
  });

  it("never more than the net paid (old refunds by another method)", () => {
    // Before B9b a card order could be refunded in cash: card still shows 10, net paid is 7.
    expect(refundableByMethod([pay("card", 10), refund("cash", 3)], 7)).toEqual([{ method: "card", pence: 700 }]);
  });

  it("nothing paid: nothing to refund", () => {
    expect(refundableByMethod([], 0)).toEqual([]);
    expect(refundableByMethod([pay("cash", 5), refund("cash", 5)], 0)).toEqual([]);
  });

  it("cancel can refund each payment its own way ('original')", () => {
    expect(CANCEL_REFUND_METHODS).toContain("original");
  });
});
