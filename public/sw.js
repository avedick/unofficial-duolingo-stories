/**
 * Duostories Service Worker
 * 
 * Cache strategies (no Workbox dependency):
 *   - CacheFirst:    serve from cache if available; never re-fetch.
 *   - NetworkFirst:  try network, fall back to cache on failure.
 *   - StaleWhileRevalidate: serve from cache immediately, re-fetch in
 *                           background on every access.
 * 
 * Route map:
 *   /                          → NetworkFirst (start-url)
 *   /_next/static/*            → CacheFirst    (next-static)
 *   /story/*                   → NetworkFirst  (story-pages)
 *   *.vercel-storage.com/*     → StaleWhileRevalidate (audio)
 *   stories-cdn.duolingo.com/* → StaleWhileRevalidate (illustrations)
 *   everything else            → network-only (default)
 */

// ── Lifecycle ───────────────────────────────────────────────────────────

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(clients.claim());
});

// ── Fetch dispatcher ────────────────────────────────────────────────────

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const { host, pathname } = url;

  if (pathname === "/" || pathname === "") {
    return event.respondWith(networkFirst(event, "start-url"));
  }

  if (pathname.startsWith("/_next/static/")) {
    return event.respondWith(cacheFirst(event, "next-static"));
  }

  if (pathname.startsWith("/story/")) {
    return event.respondWith(networkFirst(event, "story-pages"));
  }

  if (host.endsWith(".vercel-storage.com")) {
    return event.respondWith(staleWhileRevalidate(event, "audio"));
  }

  if (host === "stories-cdn.duolingo.com") {
    return event.respondWith(staleWhileRevalidate(event, "illustrations"));
  }

  // Everything else → network-only (no respondWith)
});

// ── Cache helpers ───────────────────────────────────────────────────────

/**
 * Retrieve a cached response. Returns `undefined` on miss or error.
 */
async function fromCache(url, cacheName) {
  try {
    const cache = await caches.open(cacheName);
    return await cache.match(url);
  } catch {
    return undefined;
  }
}

/**
 * Store a response in the given cache. Errors are silently swallowed.
 */
function storeInCache(event, url, response, cacheName) {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.put(url, response.clone()))
      .catch(() => {}),
  );
}

/**
 * Fetch a URL, cache the response if successful, and return it.
 */
async function fetchAndCache(event, url, cacheName) {
  try {
    const response = await fetch(url);
    if (response.ok) {
      storeInCache(event, url, response, cacheName);
    }
    return response;
  } catch {
    return serveOfflineFallback(null);
  }
}

/**
 * Try to fetch; on success cache and return. On failure return undefined.
 */
async function tryFetch(url) {
  try {
    return await fetch(url);
  } catch {
    return undefined;
  }
}

// ── Strategies ──────────────────────────────────────────────────────────

/**
 * CacheFirst – serve from cache if present, otherwise fetch and cache.
 * Never re-fetches a cached entry.
 * Used for: /_next/static/* (hash‑versioned assets).
 */
async function cacheFirst(event, cacheName) {
  const url = event.request.url;

  const cached = await fromCache(url, cacheName);
  if (cached) return cached;

  return fetchAndCache(event, url, cacheName);
}

/**
 * NetworkFirst – try the network; on failure serve from cache if available,
 * otherwise show offline fallback.
 * Used for: /, /story/*.
 */
async function networkFirst(event, cacheName) {
  const { request } = event;
  const url = request.url;

  try {
    const response = await fetch(request);
    if (response.ok) {
      storeInCache(event, url, response, cacheName);
    }
    return response;
  } catch {
    // Network unavailable – try cache
    const cached = await fromCache(url, cacheName);
    if (cached) return cached;
    return serveOfflineFallback(request);
  }
}

/**
 * StaleWhileRevalidate – serve from cache immediately; re‑fetch in
 * background on every access. If not cached, fetch and cache.
 * Used for: audio (vercel-storage), illustrations (duolingo CDN).
 */
async function staleWhileRevalidate(event, cacheName) {
  const { request } = event;
  const url = request.url;

  const cached = await fromCache(url, cacheName);
  if (cached) {
    // Re‑fetch in background; update cache on success.
    event.waitUntil(
      fetch(request)
        .then((response) => {
          if (response.ok) storeInCache(event, url, response, cacheName);
        })
        .catch(() => {}),
    );
    return cached;
  }

  return fetchAndCache(event, url, cacheName);
}

// ── Offline fallback ────────────────────────────────────────────────────

function serveOfflineFallback(request) {
  if (request) {
    const accept = request.headers.get("Accept") || "";
    const isNavigation = accept.includes("text/html");
    if (!isNavigation) {
      return new Response("Service Unavailable: Offline", { status: 502 });
    }
  }

  return new Response(OFFLINE_HTML, {
    status: 200,
    statusText: "OK",
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline — Duostories</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;padding:2rem;background:#f5f5f5;color:#333;text-align:center;line-height:1.5}
h1{font-size:2rem;margin-bottom:.75rem}
p{color:#666;max-width:30rem}
.icon{font-size:4rem;margin-bottom:1rem}
.btn{padding:.75rem 1.5rem;font-size:1rem;border:1px solid #ccc;border-radius:8px;cursor:pointer;margin-top:1.5rem;background:#fff}
.btn:hover{background:#eee}
</style>
</head>
<body>
<div class="icon">📡</div>
<h1>You&rsquo;re offline</h1>
<p>This page isn&rsquo;t available offline. Check your connection and try again.</p>
<p>Stories you&rsquo;ve read before are still available.</p>
<button class="btn" onclick="window.history.back()">&larr; Go Back</button>
</body>
</html>`;