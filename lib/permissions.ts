// THE one place that says what each staff role may do. Every page, API route
// and nav link asks can(role, capability); none of them checks a role name
// directly. Later stages use these names too: some capabilities below have no
// feature yet (menu editor, cost, refunds, ...), they are listed so the rules
// are decided in one place before the features are built.
//
// Pure module (no server imports): safe for client components such as the nav.

export const STAFF_ROLES = ["owner", "manager", "staff"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const isStaffRole = (value: unknown): value is StaffRole =>
  typeof value === "string" && (STAFF_ROLES as readonly string[]).includes(value);

const OWNER: readonly StaffRole[] = ["owner"];
const OWNER_MANAGER: readonly StaffRole[] = ["owner", "manager"];
const EVERYONE: readonly StaffRole[] = STAFF_ROLES;

export const CAPABILITIES = {
  // Owner only.
  settings_edit: OWNER,
  staff_manage: OWNER,
  view_cost: OWNER,
  view_profit: OWNER,
  manage_expenses: OWNER,

  // Owner + manager.
  menu_edit: OWNER_MANAGER,
  tables_edit: OWNER_MANAGER,
  cancel_order: OWNER_MANAGER,
  refund_payment: OWNER_MANAGER,
  void_item: OWNER_MANAGER,
  merge_tables: OWNER_MANAGER,
  clear_unpaid: OWNER_MANAGER, // "Clear anyway": free a table whose bill is still unpaid
  view_reports: OWNER_MANAGER,
  close_shift: OWNER_MANAGER,
  decide_event_enquiries: OWNER_MANAGER, // D4b: confirm, decline or cancel an event enquiry

  // Everyone. apply_discount stays inside the restaurant's max_discount_percent (unchanged).
  take_order: EVERYONE,
  take_payment: EVERYONE,
  apply_discount: EVERYONE,
  print_bill: EVERYONE,
  print_kot: EVERYONE,
  hold_order: EVERYONE,
  move_table: EVERYONE,
  seat_table: EVERYONE,
  update_order_status: EVERYONE, // not cancelling: that is cancel_order
  send_thankyou: EVERYONE, // B4d: WhatsApp thank-you + review button, customer phone on the order
  handle_online_orders: EVERYONE, // D2: website orders inbox (see, accept, reject with a reason)
  handle_conversations: EVERYONE, // W1b: WhatsApp chats in the Conversations tab (read, reply, hand back, close)
  handle_event_enquiries: EVERYONE, // D4b: see event enquiries and mark one "contacted"
} as const satisfies Record<string, readonly StaffRole[]>;

export type Capability = keyof typeof CAPABILITIES;
export const ALL_CAPABILITIES = Object.keys(CAPABILITIES) as Capability[];

/** True if `role` may do `capability`. Unknown role or capability -> false. */
export function can(role: StaffRole | null | undefined, capability: Capability): boolean {
  if (!role || !Object.hasOwn(CAPABILITIES, capability)) return false;
  return (CAPABILITIES[capability] as readonly StaffRole[]).includes(role);
}

/** B9b: the lowest role that has `capability` (staff < manager < owner). Shown as "Manager login chahiye". */
export function minRoleFor(capability: Capability): StaffRole {
  for (const role of ["staff", "manager", "owner"] as const) if (can(role, capability)) return role;
  return "owner";
}

/** Labels for the Staff page. */
export const ROLE_LABELS: Record<StaffRole, string> = { owner: "Owner", manager: "Manager", staff: "Staff" };
