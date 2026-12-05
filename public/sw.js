/* FinLedger service worker (hand-written; no build plugin).
 *
 * Scope of caching is deliberately narrow: same-origin static assets only
 * (scripts, styles, images, fonts, the manifest). HTML navigations are
 * network-first with an offline fallback page. API calls, Supabase responses,
 * auth tokens and any cross-origin request always stay on the network, so no
 * financial or session data is ever written to the cache.
 */

const VERSION = "v3";
const STATIC_CACHE = `finledger-static-${VERSION}`;
// Cloudflare assets redirect /offline.html to /offline. A redirected response
// cannot answer a navigation, so precache the extensionless URL.
const OFFLINE_URL = "/offline";
const PRECACHE = [
  OFFLINE_URL,
  "/site.webmanifest?v=2",
  "/favicon.svg?v=2",
  "/favicon.ico?v=2",
  "/favicon-32.png?v=2",
  "/apple-touch-icon.png?v=2",
  "/icon-192.png?v=2",
  "/icon-512.png?v=2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("finledger-static-") && key !== STATIC_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

const STATIC_DESTINATIONS = new Set(["script", "style", "image", "font", "manifest"]);

function isCacheableAsset(request, url) {
  if (request.method !== "GET") return false;
  if (url.origin !== self.location.origin) return false;
  if (url.pathname === "/sw.js") return false;
  if (url.pathname.startsWith("/api/")) return false;
  if (url.pathname.startsWith("/.netlify/")) return false;
  return STATIC_DESTINATIONS.has(request.destination);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Navigations: always try the network first. The cached shell is never used
  // to answer a route, because routes depend on the live session.
  if (request.mode === "navigate") {
    if (url.origin !== self.location.origin) return;
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          const cache = await caches.open(STATIC_CACHE);
          const offline = await cache.match(OFFLINE_URL);
          return offline ?? Response.error();
        }
      })(),
    );
    return;
  }

  if (!isCacheableAsset(request, url)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      const hit = await cache.match(request);
      if (hit) {
        // Refresh in the background so the next load gets the newest build.
        event.waitUntil(
          fetch(request)
            .then((response) => {
              if (response.ok && response.type === "basic") cache.put(request, response.clone());
            })
            .catch(() => {}),
        );
        return hit;
      }
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        const control = response.headers.get("cache-control") ?? "";
        if (!control.includes("no-store")) cache.put(request, response.clone());
      }
      return response;
    })(),
  );
});
