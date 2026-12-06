import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";

// P10b: the real public/sw.js, run in a small fake browser (vm): fake caches, fake network.
// Checks that the POS opens offline on F5, in a new tab (also "/" and "/dashboard" on the POS
// host) and with ?table=, and that only pages that truly need the internet get the offline page.

const ORIGIN = "https://pos.test";
const SOURCE = readFileSync(path.join(process.cwd(), "public", "sw.js"), "utf8");

type Listener = (event: unknown) => void;

function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const keyOf = (r: string | Request | { url: string }) => (typeof r === "string" ? r : r.url);
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name)!;
    return {
      match: async (r: string | Request) => map.get(keyOf(r))?.clone(),
      put: async (r: string | Request, res: Response) => void map.set(keyOf(r), res),
    };
  };
  return {
    stores,
    api: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (n: string) => stores.delete(n),
      match: async () => undefined,
    },
  };
}

function htmlPage(body: string) {
  const res = new Response(`<html>${body}</html>`, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  Object.defineProperty(res, "type", { value: "basic" });
  return res;
}

function loadWorker() {
  const listeners = new Map<string, Listener>();
  const caches = fakeCaches();
  let network: (url: string) => Promise<Response> = async () => {
    throw new TypeError("Failed to fetch");
  };
  const self = {
    location: new URL(`${ORIGIN}/sw.js?v=test1`),
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined },
  };
  const context = vm.createContext({
    self,
    caches: caches.api,
    fetch: (r: string | { url: string }) => network(typeof r === "string" ? r : r.url),
    Response,
    URL,
    setTimeout,
    Promise,
    console,
  });
  vm.runInContext(SOURCE, context);

  /** Sends a request through the worker. `handled` false = the worker left it to the browser. */
  async function request(pathAndQuery: string, mode: "navigate" | "cors" = "navigate") {
    let answer: Promise<Response> | null = null;
    const waits: Promise<unknown>[] = [];
    listeners.get("fetch")!({
      request: { method: "GET", url: `${ORIGIN}${pathAndQuery}`, mode },
      respondWith: (p: Promise<Response>) => (answer = p),
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    if (!answer) return { handled: false as const };
    const res = await (answer as Promise<Response>);
    await Promise.all(waits);
    return { handled: true as const, res };
  }
  return {
    request,
    caches,
    online: (body = "POS") => (network = async () => htmlPage(body)),
    serve: (make: () => Response) => (network = async () => make()),
    offline: () =>
      (network = async () => {
        throw new TypeError("Failed to fetch");
      }),
  };
}

describe("service worker: the POS opens offline", () => {
  let w: ReturnType<typeof loadWorker>;
  beforeEach(() => {
    w = loadWorker();
  });

  it("F5 on the POS while offline shows the saved POS page", async () => {
    w.online("POS live");
    const first = await w.request("/dashboard/pos");
    expect(first.handled && first.res.status).toBe(200);
    w.offline();
    const again = await w.request("/dashboard/pos");
    expect(again.handled).toBe(true);
    if (!again.handled) return;
    expect(again.res.status).toBe(200);
    expect(await again.res.text()).toContain("POS live");
  });

  it("a new tab on /dashboard/pos?table=... opens offline (its own copy, else the plain POS)", async () => {
    w.online("plain POS");
    await w.request("/dashboard/pos");
    w.online("table POS");
    await w.request("/dashboard/pos?table=t1");
    w.offline();
    const same = await w.request("/dashboard/pos?table=t1");
    expect(same.handled && (await same.res.text())).toContain("table POS");
    const other = await w.request("/dashboard/pos?table=t2");
    expect(other.handled && other.res.status).toBe(200);
  });

  it("a new tab on / or /dashboard (POS host home) goes to the saved POS when offline", async () => {
    w.online("POS");
    await w.request("/dashboard/pos");
    w.offline();
    for (const p of ["/", "/dashboard"]) {
      const r = await w.request(p);
      expect(r.handled).toBe(true);
      if (!r.handled) continue;
      expect(r.res.status).toBe(302);
      expect(r.res.headers.get("location")).toBe(`${ORIGIN}/dashboard/pos`);
    }
  });

  it("online, / and /dashboard are the normal pages", async () => {
    w.online("home");
    const r = await w.request("/dashboard");
    expect(r.handled && (await r.res.text())).toContain("home");
  });

  it("no POS saved yet: /dashboard says offline, the public / fails as the browser normally does", async () => {
    w.offline();
    const dash = await w.request("/dashboard");
    expect(dash.handled && dash.res.status).toBe(503);
    await expect(w.request("/")).rejects.toThrow();
  });

  it("pages that truly need the internet get the offline page (with a link to the POS)", async () => {
    w.online("POS");
    await w.request("/dashboard/pos");
    w.offline();
    for (const p of ["/dashboard/reports", "/dashboard/settings", "/dashboard/tables", "/dashboard/login"]) {
      const r = await w.request(p);
      expect(r.handled).toBe(true);
      if (!r.handled) continue;
      expect(r.res.status).toBe(503);
      expect(await r.res.text()).toContain('href="/dashboard/pos"');
    }
  });

  it("never touches /api, the probe, or non-page requests", async () => {
    w.offline();
    expect((await w.request("/api/staff/offline-sync")).handled).toBe(false);
    expect((await w.request("/manifest.webmanifest?probe=1")).handled).toBe(false);
    expect((await w.request("/dashboard/pos?_rsc=1", "cors")).handled).toBe(false);
    expect((await w.request("/olive-n-spice")).handled).toBe(false);
  });

  it("a login redirect is never saved as the POS", async () => {
    w.online("POS");
    await w.request("/dashboard/pos");
    // The network gives a redirected login page (login expired): shown, but not saved over the POS.
    w.serve(() => {
      const login = htmlPage("LOGIN");
      Object.defineProperty(login, "redirected", { value: true });
      return login;
    });
    const shown = await w.request("/dashboard/pos");
    expect(shown.handled && (await shown.res.text())).toContain("LOGIN");
    w.offline();
    const saved = await w.request("/dashboard/pos");
    const text = saved.handled ? await saved.res.text() : "";
    expect(text).toContain("POS");
    expect(text).not.toContain("LOGIN");
  });
});
