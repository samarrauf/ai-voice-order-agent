import { z } from "zod";
import {
  createOrderSchema,
  eventEnquirySchema,
  getMenuSchema,
  handoffSchema,
  noArgsSchema,
  orderStatusSchema,
} from "./agent-rules";

// W2: the list of tools Leo (W3) is given, in the shape of the Anthropic Messages API `tools` parameter.
// Pure: no database, no secrets. The argument schemas are the SAME zod schemas the tools validate with.
// There is no restaurant, phone, price or total argument on purpose: those come from the webhook and the database.

export type AgentToolDef = {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
};

function inputSchema(schema: z.ZodType): AgentToolDef["input_schema"] {
  const json = z.toJSONSchema(schema, { io: "input", target: "draft-7" }) as Record<string, unknown>;
  delete json.$schema;
  return { type: "object", properties: (json.properties as Record<string, unknown>) ?? {}, ...(Array.isArray(json.required) ? { required: json.required as string[] } : {}) };
}

export const AGENT_TOOL_DEFS: AgentToolDef[] = [
  {
    name: "get_menu",
    description:
      "Menu of this restaurant (only items that are available now). With no arguments it lists category names; pass `category` or `query` (part of an item name) to get items with their ids, prices, sizes and extras. Prices always come from here.",
    input_schema: inputSchema(getMenuSchema),
  },
  {
    name: "get_info",
    description: "Opening hours, address, pickup and delivery (fee, areas), payment (cash only), minimum order, and whether orders can be taken right now.",
    input_schema: inputSchema(noArgsSchema),
  },
  {
    name: "get_customer_history",
    description: "This customer's last 1 to 3 orders (items, date, total) and last delivery address. Says clearly when the customer is new.",
    input_schema: inputSchema(noArgsSchema),
  },
  {
    name: "create_order_request",
    description:
      "Send an order REQUEST to the restaurant's staff (pickup or delivery). Use item ids, sizes and extras exactly as get_menu returned them; never give a price. The order is not confirmed until staff accept it, so never tell the customer it is confirmed. Cash payment only. Limits: 20 per item, 40 items, a maximum total.",
    input_schema: inputSchema(createOrderSchema),
  },
  {
    name: "create_event_enquiry",
    description: "Record an event/party enquiry (name, date YYYY-MM-DD, guests, type). Staff call the customer back. 15 or more guests also asks a person to take over.",
    input_schema: inputSchema(eventEnquirySchema),
  },
  {
    name: "get_order_status",
    description: "Status of this customer's own order requests (pending, accepted, rejected). Read only. Pass order_number (W-0042) for one order, or nothing for the latest.",
    input_schema: inputSchema(orderStatusSchema),
  },
  {
    name: "request_handoff",
    description: "Ask a staff member to take over this chat (complaint, refund, cancel or change an order, anything you cannot do). Give a short reason.",
    input_schema: inputSchema(handoffSchema),
  },
];
