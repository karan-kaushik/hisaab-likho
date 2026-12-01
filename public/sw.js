// A small service worker that caches the app shell so Hisaab Likho opens
// offline. Navigations are network-first (new code always wins); built assets
// are cached as they are fetched. Dev modules are never cached, so the Vite
// dev server is always served fresh — caching hashed/dev modules would pin
// stale code across reloads.

// Bump this whenever the caching rules change; activate purges older caches.
const CACHE = "hisaab-shell-v3";

// The app's base path (e.g. "/hisaab-likho/"): this file sits at the base, so
// its own URL tells us where the app lives. Shell paths are built from it.
const BASE = new URL("./", self.location.href).pathname;

const SHELL = [
  BASE,
  BASE + "index.html",
  BASE + "manifest.webmanifest",
  BASE + "icon-192.png",
  BASE + "icon-512.png",
];

// Paths that must bypass the cache entirely: Vite dev modules, source files,
// and anything with a query string (dev modules carry ?t=… cache-busters).
const DEV_PREFIXES = ["src/", "@vite", "@id", "@fs", "node_modules"];

function bypassCache(url) {
  return (
    url.search !== "" ||
    DEV_PREFIXES.some((prefix) => url.pathname.startsWith(BASE + prefix))
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.map((key) => (key === CACHE ? null : caches.delete(key))))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigations: network-first, fall back to the cached shell when offline.
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match(BASE + "index.html")));
    return;
  }

  // Dev modules and query-string requests: straight to the network, no cache.
  if (bypassCache(url)) return;

  // Static assets (built bundles, icons, manifest): stale-while-revalidate.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
