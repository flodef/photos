// Service worker: offline cache for thumbnails and JSON data.
// - thumbnails (sm/lg): cache-first — immutable, keyed by media id
// - JSON APIs (timeline, albums, media-info, dupes): stale-while-revalidate
// - page navigations: network-first, cache fallback when offline
// - static assets (_next/static, icons): cache-first
// Mutations and auth endpoints always go straight to the network.

const THUMBS = "thumbs-v1";
const DATA = "data-v1";
const PAGES = "pages-v1";
const STATIC = "static-v1";
const MAX_THUMBS = 5000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      const keep = new Set([THUMBS, DATA, PAGES, STATIC]);
      for (const name of await caches.keys()) {
        if (!keep.has(name)) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

async function trimThumbs() {
  const cache = await caches.open(THUMBS);
  const keys = await cache.keys();
  if (keys.length > MAX_THUMBS) {
    for (const k of keys.slice(0, keys.length - MAX_THUMBS)) {
      await cache.delete(k);
    }
  }
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req, res.clone());
    if (cacheName === THUMBS) trimThumbs();
  }
  return res;
}

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  const network = fetch(req)
    .then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    })
    .catch(() => null);
  if (hit) {
    network.catch(() => null);
    return hit;
  }
  const res = await network;
  return res ?? new Response("offline", { status: 503 });
}

async function networkFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req);
    return hit ?? new Response("offline", { status: 503 });
  }
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // thumbnails: immutable per media id
  if (/^\/api\/media\/[^/]+\/(sm|lg)$/.test(url.pathname)) {
    e.respondWith(cacheFirst(req, THUMBS));
    return;
  }
  // read-only JSON apis
  if (
    /^\/api\/(timeline|albums|media-info|dupes|sync-status)/.test(url.pathname)
  ) {
    e.respondWith(staleWhileRevalidate(req, DATA));
    return;
  }
  // next.js static assets and icons
  if (url.pathname.startsWith("/_next/static") || url.pathname.startsWith("/icons")) {
    e.respondWith(cacheFirst(req, STATIC));
    return;
  }
  // page navigations
  if (req.mode === "navigate") {
    e.respondWith(networkFirst(req, PAGES));
    return;
  }
});
