/* P10 offline POS service worker. Hand written, no library.
 *
 * Registered by the dashboard (app/dashboard/offline/offline-provider.tsx) as /sw.js?v=<build>
 * with scope /dashboard/. A new deploy = a new ?v= = a new worker: it takes over at once and
 * deletes the caches of older versions ("clean update").
 *
 *   /dashboard/pos (page)  network first; saved copy when the network is down. Only a real 200
 *                          page is saved (never a login redirect).
 *   /_next/static/*        cache first (file names change with every build).
 *   /api/*                 never cached: money and orders always go to the server.
 *   other /dashboard pages network; when it fails, a small "needs the internet" page with a
 *                          link to the POS (reports, settings, staff... do not work offline).
 *   ?probe=                never touched (the connection check).
 * The page asks it to WARM (save the scripts the POS already loaded) and CLEAR_PAGES on logout.
 */

const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const STATIC_CACHE = `pos-static-${VERSION}`;
const PAGE_CACHE = `pos-pages-${VERSION}`;
const OFFLINE_PAGES = ["/dashboard/pos"];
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
<body><main><h1>You are offline</h1><p>This page needs the internet. Reports, settings, staff, refunds and cancellations come back when you are online.</p>
<p>The POS works offline: new orders are saved on this device and sent later.</p><a href="/dashboard/pos">Open the POS</a></main></body></html>`;
  return new Response(html, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

async function posPage(event) {
  const cache = await caches.open(PAGE_CACHE);
  const key = new URL(OFFLINE_PAGES[0], self.location.origin).href;
  const network = fetch(event.request)
    .then(async (res) => {
      // Only a real POS page is saved; a redirect (login) or an error page never is.
      if (res.ok && !res.redirected && res.type === "basic" && (res.headers.get("content-type") || "").includes("text/html")) {
        await cache.put(key, res.clone());
      }
      return res;
    });
  const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_WAIT_MS));
  try {
    const first = await Promise.race([network, timeout]);
    if (first) return first;
    // Very slow network: show the saved page now; the network answer still refreshes the copy.
    event.waitUntil(network.catch(() => undefined));
    const saved = await cache.match(key);
    return saved || (await network);
  } catch {
    const saved = await cache.match(key);
    return saved || offlinePage();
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
  if (request.mode === "navigate" && url.pathname.startsWith("/dashboard")) {
    if (OFFLINE_PAGES.includes(url.pathname)) {
      event.respondWith(posPage(event));
      return;
    }
    // The login page and every other page: network only, with a clear offline answer.
    event.respondWith(fetch(request).catch(() => offlinePage()));
  }
  // Everything else (React Server Component requests, images...) goes to the network as usual.
});
