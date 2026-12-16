// A tiny in-memory stand-in for supabaseAdmin, for network-free tests of the WhatsApp agent tools.
// It really applies eq / neq / is / in / gte / ilike filters (so a query that forgets the restaurant or the
// phone returns the other restaurant's or customer's rows, and a test catches it). Filters on embedded
// columns ("menu_items.archived_at") are ignored: the fixtures are already shaped like the joined result.

export type Row = Record<string, unknown>;
export type Filter = { op: string; column: string; value: unknown };

type Result = { data: unknown; error: null | { message: string } };

export function createFakeDb(initial: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(initial)) tables[k] = v.map((r) => ({ ...r }));
  const queries: { table: string; filters: Filter[] }[] = [];
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const failures = new Set<string>();
  const state = { orderSeq: 0, eventSeq: 0 };

  const matches = (row: Row, f: Filter): boolean => {
    if (f.column.includes(".")) return true;
    const v = row[f.column];
    switch (f.op) {
      case "eq":
        return v === f.value;
      case "neq":
        return v !== f.value;
      case "is":
        return (v ?? null) === f.value;
      case "in":
        return (f.value as unknown[]).includes(v);
      case "gte":
        return String(v) >= String(f.value);
      case "ilike": {
        const re = new RegExp(`^${String(f.value).split("%").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
        return re.test(String(v ?? ""));
      }
      default:
        return true;
    }
  };

  function from(table: string) {
    const filters: Filter[] = [];
    let max = Infinity;
    let order: { column: string; asc: boolean } | null = null;
    const run = (): Result => {
      queries.push({ table, filters: [...filters] });
      if (failures.has(table)) return { data: null, error: { message: "fake failure" } };
      let rows = (tables[table] ?? []).filter((r) => filters.every((f) => matches(r, f)));
      if (order) {
        const { column, asc } = order;
        rows = [...rows].sort((a, b) => (String(a[column]) < String(b[column]) ? -1 : String(a[column]) > String(b[column]) ? 1 : 0) * (asc ? 1 : -1));
      }
      return { data: rows.slice(0, max).map((r) => ({ ...r })), error: null };
    };
    const b = {
      select: () => b,
      eq: (column: string, value: unknown) => (filters.push({ op: "eq", column, value }), b),
      neq: (column: string, value: unknown) => (filters.push({ op: "neq", column, value }), b),
      is: (column: string, value: unknown) => (filters.push({ op: "is", column, value }), b),
      in: (column: string, value: unknown[]) => (filters.push({ op: "in", column, value }), b),
      gte: (column: string, value: unknown) => (filters.push({ op: "gte", column, value }), b),
      ilike: (column: string, value: string) => (filters.push({ op: "ilike", column, value }), b),
      order: (column: string, opts?: { ascending?: boolean; referencedTable?: string }) => {
        if (!opts?.referencedTable) order = { column, asc: opts?.ascending !== false };
        return b;
      },
      limit: (n: number) => ((max = n), b),
      maybeSingle: () => {
        const r = run();
        return Promise.resolve({ data: r.error ? null : ((r.data as Row[])[0] ?? null), error: r.error });
      },
      single: () => b.maybeSingle(),
      then: (res: (v: Result) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  }

  /** Behaves like create_online_order_tx / create_event_enquiry_tx: idempotent per key, numbered, stored. */
  function rpc(name: string, args: Record<string, unknown>): Promise<Result> {
    rpcCalls.push({ name, args });
    if (failures.has(`rpc:${name}`)) return Promise.resolve({ data: null, error: { message: "fake failure" } });
    if (name === "create_online_order_tx") {
      const p = args.p_order as Row;
      const list = (tables.online_orders ??= []);
      const dup = list.find((o) => o.restaurant_id === p.restaurant_id && o.idempotency_key === p.idempotency_key);
      if (dup) return Promise.resolve({ data: { ok: true, duplicate: true, order: dup }, error: null });
      const row: Row = {
        id: `00000000-0000-4000-8000-${String(++state.orderSeq).padStart(12, "0")}`,
        order_number: `W-${String(state.orderSeq).padStart(4, "0")}`,
        status: "pending_approval",
        created_at: new Date().toISOString(),
        order_id: null,
        ...p,
      };
      list.push(row);
      return Promise.resolve({ data: { ok: true, duplicate: false, order: row }, error: null });
    }
    if (name === "create_event_enquiry_tx") {
      const p = args.p_enquiry as Row;
      const list = (tables.event_enquiries ??= []);
      const dup = list.find((o) => o.restaurant_id === p.restaurant_id && o.idempotency_key === p.idempotency_key);
      if (dup) return Promise.resolve({ data: { ok: true, duplicate: true, enquiry: dup }, error: null });
      const row: Row = { id: `e-${++state.eventSeq}`, reference: `E-${String(state.eventSeq).padStart(4, "0")}`, ...p };
      list.push(row);
      return Promise.resolve({ data: { ok: true, duplicate: false, enquiry: row }, error: null });
    }
    return Promise.resolve({ data: null, error: { message: `unknown rpc ${name}` } });
  }

  return { from, rpc, tables, queries, rpcCalls, failures };
}

export type FakeDb = ReturnType<typeof createFakeDb>;
