// The payment methods the POS offers (order_payments.method). Shared by the
// payment dialog and the split bill screen.
export const METHODS = [
  { key: "cash", label: "Cash" },
  { key: "card", label: "Card" },
  { key: "online", label: "Online" },
  { key: "other", label: "Other" },
] as const;
export type Method = (typeof METHODS)[number]["key"];

export const FIELD = "field";
