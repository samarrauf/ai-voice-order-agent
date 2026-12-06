/* P10 offline POS service worker. Hand written, no library.
 *
 * Registered by the dashboard (app/dashboard/offline/offline-provider.tsx) as /sw.js?v=<build>
 * with scope / (P10b: so a NEW tab on the POS host's "/" or "/dashboard" also opens offline). A new deploy = a new ?v= = a new worker: it takes over at once and
 * deletes the caches of older versions ("clean update").
 *
 *   /dashboard/pos (page)  network first; saved copy when the network is down (also on F5 and in a
 *                          new tab, with or without ?table=). Only a real 200 page is saved (never a
 *                          login redirect).
 *   / and /dashboard       network; offline they send the browser to the saved POS (when one is saved).
 *   /_next/static/*        cache first (file names change with every build).
 *   /api/*                 never cached: money and orders always go to the server.
 *   /dashboard/{reports,bookings,menu}  (P10c, read only) network; when it fails, a redirect to the saved
 *                          /dashboard/offline-view?v=<page>, a page with no data in it: it shows the last copy kept
 *                          in IndexedDB (lib/offline-read-cache.ts). The data never sits in this cache.
 *   other /dashboard pages network; when it fails, a small "needs the internet" page with a
 *                          link to the POS (settings, staff, cost/profit, refunds do not work offline).
 *   ?probe=                never touched (the connection check).
 * The page asks it to WARM (save the scripts the POS already loaded) and CLEAR_PAGES on logout.
 */

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const STATIC_CACHE = `pos-static-${VERSION}`;
const PAGE_CACHE = `pos-pages-${VERSION}`;
const POS_PATH = "/dashboard/pos";
// Pages that are only a way into the POS: offline they open the saved POS instead.
const OFFLINE_VIEW_PATH = "/dashboard/offline-view";
const READ_ONLY_PAGES = ["/dashboard/reports", "/dashboard/bookings", "/dashboard/menu"];
const POS_ENTRY_PATHS = ["/", "/dashboard", "/dashboard/"];
const NETWORK_WAIT_MS = 6000;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith("pos-") && n !== STATIC_CACHE && n !== PAGE_CACHE).map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

const sameOrigin = (url) => url.origin === self.location.origin;
const isStatic = (url) => url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/brand/") || url.pathname === "/manifest.webmanifest" || url.pathname === "/pos-icon.svg";

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "WARM" && Array.isArray(data.urls)) {
    event.waitUntil(
      caches.open(STATIC_CACHE).then((cache) =>
        Promise.all(
          data.urls.slice(0, 400).map(async (raw) => {
            try {
              const url = new URL(raw, self.location.origin);
              if (!sameOrigin(url) || !isStatic(url)) return;
              if (await cache.match(url.href)) return;
              const res = await fetch(url.href, { credentials: "same-origin" });
              if (res.ok) await cache.put(url.href, res);
            } catch {
              // offline or gone: next visit tries again
            }
          }),
        ),
      ),
    );
  }
  if (data.type === "CLEAR_PAGES") {
    // Logout: the saved POS page shows the staff name; drop it. The offline queue (IndexedDB) stays.
    event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith("pos-pages-")).map((n) => caches.delete(n)))));
  }
});

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === "basic") cache.put(request, res.clone());
  return res;
}

function offlinePage() {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline</title><style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px}
main{max-width:420px;text-align:center}a{display:inline-block;margin-top:16px;padding:12px 20px;border-radius:12px;background:#e2e8f0;color:#0f172a;font-weight:600;text-decoration:none}</style></head>
<body><main><h1>You are offline</h1><p>This page needs the internet. Settings, staff, cost and profit, refunds and cancellations come back when you are online. Reports, bookings and the menu can be read offline from the last saved copy.</p>
<p>The POS works offline: new orders are saved on this device and sent later.</p><a href="/dashboard/pos">Open the POS</a></main></body></html>`;
  return new Response(html, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

const posKey = () => new URL(POS_PATH, self.location.origin).href;

/** The saved POS page: the exact URL first (?table=...), then the plain POS. */
async function savedPos(url) {
  const cache = await caches.open(PAGE_CACHE);
  return (url && (await cache.match(url.href))) || (await cache.match(posKey()));
}

async function posPage(event) {
  const cache = await caches.open(PAGE_CACHE);
  const url = new URL(event.request.url);
  const network = fetch(event.request)
    .then(async (res) => {
      // Only a real POS page is saved; a redirect (login) or an error page never is.
      if (res.ok && !res.redirected && res.type === "basic" && (res.headers.get("content-type") || "").includes("text/html")) {
        // Always under the plain POS key (any saved POS opens offline); a ?table= page also under its own URL.
        await cache.put(posKey(), res.clone());
        if (url.search) await cache.put(url.href, res.clone());
      }
      return res;
    });
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_WAIT_MS));
  try {
    const first = await Promise.race([network, timeout]);
    if (first) return first;
    // Very slow network: show the saved page now; the network answer still refreshes the copy.
    event.waitUntil(network.catch(() => undefined));
    const saved = await savedPos(url);
    return saved || (await network);
  } catch {
    const saved = await savedPos(url);
    return saved || offlinePage();
  }
}

const viewKey = () => new URL(OFFLINE_VIEW_PATH, self.location.origin).href;
const isRsc = (request, url) => url.searchParams.has("_rsc") || request.headers.get("rsc") === "1";

/** The offline-view shell (no data): network first and saved; offline, the saved one. The page may also be fetched by the app to refresh the copy. */
async function offlineView(request) {
  const cache = await caches.open(PAGE_CACHE);
  try {
    const res = await fetch(request);
    if (res.ok && !res.redirected && res.type === "basic" && (res.headers.get("content-type") || "").includes("text/html")) {
      await cache.put(viewKey(), res.clone());
    }
    return res;
  } catch {
    return (await cache.match(viewKey())) || offlinePage();
  }
}

/** Reports, Bookings, Menu: network; offline, the saved shell that shows the saved copy of that page. */
async function readOnlyPage(request, url) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(PAGE_CACHE);
    if (await cache.match(viewKey())) return Response.redirect(viewKey() + "?v=" + url.pathname.split("/").pop(), 302);
    return offlinePage();
  }
}

/** "/" or "/dashboard": network; offline, the saved POS (a redirect, so the address bar is right). */
async function posEntry(request, url) {
  try {
    return await fetch(request);
  } catch (e) {
    if (await savedPos(null)) return Response.redirect(posKey(), 302);
    // Not a staff device (no POS saved): the dashboard says offline; the public "/" fails as usual.
    if (url.pathname.startsWith("/dashboard")) return offlinePage();
    throw e;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (!sameOrigin(url) || url.searchParams.has("probe") || url.pathname.startsWith("/api/")) return;

  if (isStatic(url)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (url.pathname === OFFLINE_VIEW_PATH && !isRsc(request, url)) {
    event.respondWith(offlineView(request));
    return;
  }
  if (request.mode !== "navigate") return;
  if (READ_ONLY_PAGES.includes(url.pathname)) {
    event.respondWith(readOnlyPage(request, url));
    return;
  }
  if (url.pathname === POS_PATH) {
    event.respondWith(posPage(event));
    return;
  }
  if (POS_ENTRY_PATHS.includes(url.pathname)) {
    event.respondWith(posEntry(request, url));
    return;
  }
  if (url.pathname.startsWith("/dashboard/")) {
    // The login page and every other page: network only, with a clear offline answer.
    event.respondWith(fetch(request).catch(() => offlinePage()));
  }
  // Everything else (the public site, test pages, React Server Component requests, images...) goes to the network as usual.
});
