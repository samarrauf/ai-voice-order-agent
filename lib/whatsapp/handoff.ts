// W1b: "this chat needs a person". The webhook calls it on the handoff words; W3 (Leo) will call it too.
// Idempotent: only the call that actually moves the chat returns true, so the customer is told once.

export interface HandoffStore {
  /** Moves the chat to 'human_needed' only from 'leo' or 'closed'; true when this call moved it. */
  startHandoff(restaurantId: string, phone: string, reason: string, at: string): Promise<boolean>;
}

export function markHandoff(restaurantId: string, phone: string, reason: string, store: HandoffStore, at = new Date()): Promise<boolean> {
  return store.startHandoff(restaurantId, phone, reason.slice(0, 200), at.toISOString());
}
