/**
 * Duostories Service Worker
 *
 * Cache strategies (no Workbox runtime dependency):
 *   - CacheFirst:          serve from cache if available; fetch & cache on miss.
 *   - NetworkFirst:        try network, fall back to cache on failure, then offline page.
 *   - ApiNetworkFirst:     try network for JSON API routes, fall back to cached JSON or 503 JSON.
 *   - StaleWhileRevalidate:serve from cache immediately, re-fetch in background.
 *   - NavigateCacheFirst:  serve cached page first for navigations, refresh in background;
 *                          fall back to offline page (with IndexedDB reader) on miss/offline.
 */

const CACHE_VERSION = "v8";
const CACHE_NAMES = {
  startUrl: `start-url-${CACHE_VERSION}`,
  nextStatic: `next-static-${CACHE_VERSION}`,
  images: `images-${CACHE_VERSION}`,
  storyPages: `story-pages-${CACHE_VERSION}`,
  storyApi: `story-api-${CACHE_VERSION}`,
  coursePages: `course-pages-${CACHE_VERSION}`,
  navigatePages: `navigation-pages-${CACHE_VERSION}`,
  audio: `audio-${CACHE_VERSION}`,
  illustrations: `illustrations-${CACHE_VERSION}`,
  auth: `auth-${CACHE_VERSION}`,
};

const STATIC_IMAGE_RE = /\.(?:svg|png|jpe?g|webp|gif|ico|avif)$/i;
const STATIC_AUDIO_RE = /\.(?:mp3|wav|ogg|m4a)$/i;
const NEXT_STATIC_ASSET_RE = /\/_next\/static\/[^"'\s<>\\]+/g;
const PRECACHE_IMAGES = [
  "/favicon.ico",
  "/Duostories.svg",
  "/demo-avatars/daniel.svg",
  "/badges/app-store-badge.svg",
  "/badges/google-play-badge.png",
  "/speaker.svg",
];
const FALLBACK_FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#58cc02"/><circle cx="16" cy="16" r="7" fill="#fff"/></svg>';
const FALLBACK_ILLUSTRATION_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" rx="20" fill="#e5e7eb"/><circle cx="60" cy="48" r="18" fill="#9ca3af"/><path d="M28 96c6-18 20-26 32-26s26 8 32 26" fill="#9ca3af"/></svg>';
const FALLBACK_FLAG_SPRITE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 82 3168" width="82" height="3168"><defs><pattern id="f" width="82" height="66" patternUnits="userSpaceOnUse"><rect width="82" height="66" rx="14" fill="#1cb0f6"/><circle cx="41" cy="33" r="18" fill="none" stroke="#fff" stroke-width="3"/><ellipse cx="41" cy="33" rx="9" ry="18" fill="none" stroke="#fff" stroke-width="2.5"/><line x1="23" y1="33" x2="59" y2="33" stroke="#fff" stroke-width="2.5"/></pattern></defs><rect width="82" height="3168" fill="url(#f)"/></svg>';
const PRECACHE_STATIC = ["/darklight.js"];
const PRECACHE_AUDIO = [
  "/sound_done.mp3",
  "/sound_right.mp3",
  "/sound_wrong.mp3",
];
const PRECACHE_PAGES = ["/downloads"];

function createOfflineRscFallbackResponse() {
  return new Response("", {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function isIncompatibleOpaqueResponse(requestOrUrl, response) {
  return Boolean(
    response &&
      response.type === "opaque" &&
      requestOrUrl &&
      typeof requestOrUrl === "object" &&
      "mode" in requestOrUrl &&
      requestOrUrl.mode !== "no-cors",
  );
}

function isOfflineEnv() {
  return (
    typeof self.navigator !== "undefined" && self.navigator.onLine === false
  );
}

async function precacheAppPage(pagePath, navCache, staticCache) {
  try {
    const response = await fetch(pagePath, { credentials: "same-origin" });
    if (!response.ok || response.redirected) return;

    await navCache.put(pagePath, response.clone());
    const html = await response.text();
    const assetMatches = html.match(NEXT_STATIC_ASSET_RE) || [];
    const uniqueAssets = Array.from(new Set(assetMatches));
    await Promise.allSettled(
      uniqueAssets.map((assetPath) => staticCache.add(assetPath)),
    );
  } catch {
    // Ignore page precache failures during install
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        const [imgCache, staticCache, audioCache, navCache] = await Promise.all(
          [
            caches.open(CACHE_NAMES.images),
            caches.open(CACHE_NAMES.nextStatic),
            caches.open(CACHE_NAMES.audio),
            caches.open(CACHE_NAMES.navigatePages),
          ],
        );
        await Promise.allSettled([
          ...PRECACHE_IMAGES.map((asset) => imgCache.add(asset)),
          ...PRECACHE_STATIC.map((asset) => staticCache.add(asset)),
          ...PRECACHE_AUDIO.map((asset) => audioCache.add(asset)),
          ...PRECACHE_PAGES.map((pagePath) =>
            precacheAppPage(pagePath, navCache, staticCache),
          ),
        ]);
      } catch {
        // Ignore precache failures while offline
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const validCaches = new Set(Object.values(CACHE_NAMES));
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => !validCaches.has(key))
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (
    event.data?.type === "cache-static-assets" &&
    Array.isArray(event.data.urls)
  ) {
    event.waitUntil(
      (async () => {
        try {
          const staticCache = await caches.open(CACHE_NAMES.nextStatic);
          const urls = event.data.urls.filter(
            (u) => typeof u === "string" && u.includes("/_next/static/"),
          );
          await Promise.allSettled(
            urls.map(async (assetUrl) => {
              const existing = await staticCache.match(assetUrl);
              if (!existing) {
                await staticCache.add(assetUrl);
              }
            }),
          );
          event.source?.postMessage({ type: "static-assets-cached" });
        } catch {}
      })(),
    );
    return;
  }

  if (event.data?.type === "get-cached-story-count") {
    event.waitUntil(
      (async () => {
        try {
          const req = indexedDB.open("duostories-offline", 1);
          req.onsuccess = () => {
            const tx = req.result.transaction("stories", "readonly");
            const countReq = tx.objectStore("stories").count();
            countReq.onsuccess = () => {
              event.source?.postMessage({
                type: "cached-story-count",
                count: countReq.result,
              });
            };
          };
        } catch {}
      })(),
    );
    return;
  }

  if (event.data?.type === "get-pending-queue-count") {
    event.waitUntil(
      (async () => {
        try {
          const req = indexedDB.open("duostories-offline", 1);
          req.onsuccess = () => {
            const tx = req.result.transaction("pendingQueue", "readonly");
            const countReq = tx.objectStore("pendingQueue").count();
            countReq.onsuccess = () => {
              event.source?.postMessage({
                type: "pending-queue-count",
                count: countReq.result,
              });
            };
          };
        } catch {}
      })(),
    );
    return;
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const { host, pathname } = url;

  if (
    (pathname === "/api/auth/sign-out" ||
      pathname.startsWith("/api/auth/sign-in")) &&
    request.method === "POST"
  ) {
    event.waitUntil(
      Promise.all([
        caches.delete(CACHE_NAMES.auth),
        caches
          .open(CACHE_NAMES.navigatePages)
          .then((cache) => cache.delete("/profile")),
      ]),
    );
    return;
  }

  if (request.method !== "GET") {
    return;
  }

  if (
    pathname === "/api/auth/get-session" ||
    pathname === "/api/auth/list-accounts"
  ) {
    event.respondWith(
      (async () => {
        const readCachedSession = async () => {
          const cache = await caches.open(CACHE_NAMES.auth);
          const cached = await cache.match(request);
          if (cached) return cached;
          return new Response("null", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        };

        if (isOfflineEnv()) {
          return readCachedSession();
        }

        try {
          const response = await fetch(request);
          if (response.ok && !response.redirected) {
            const clone = response.clone();
            caches
              .open(CACHE_NAMES.auth)
              .then((cache) => cache.put(request, clone));
          } else if (response.status === 401 || response.status === 403) {
            caches.delete(CACHE_NAMES.auth).catch(() => {});
          }
          return response;
        } catch {
          return readCachedSession();
        }
      })(),
    );
    return;
  }

  if (
    url.origin === self.location.origin &&
    pathname.startsWith("/api/story/")
  ) {
    event.respondWith(apiNetworkFirst(event, request, CACHE_NAMES.storyApi));
    return;
  }

  // Handle Next.js RSC Flight requests without returning HTML (which corrupts Flight)
  // and without Response.error() (which logs net::ERR_FAILED on offline <Link> prefetches).
  // An empty 200 text/plain response offline lets Next.js quietly skip prefetches and
  // fall back to full document navigation (mode: "navigate") for cached pages.
  if (
    url.origin === self.location.origin &&
    (url.searchParams.has("_rsc") || request.headers.get("RSC") === "1")
  ) {
    event.respondWith(
      (async () => {
        if (isOfflineEnv()) {
          return createOfflineRscFallbackResponse();
        }
        try {
          return await fetch(request);
        } catch {
          return createOfflineRscFallbackResponse();
        }
      })(),
    );
    return;
  }

  if (pathname === "/" || pathname === "") {
    event.respondWith(networkFirst(event, request, CACHE_NAMES.startUrl));
    return;
  }

  if (
    pathname.startsWith("/_next/static/") ||
    (url.origin === self.location.origin &&
      (pathname === "/manifest.json" || pathname === "/darklight.js"))
  ) {
    event.respondWith(cacheFirst(event, request, CACHE_NAMES.nextStatic));
    return;
  }

  if (
    url.origin === self.location.origin &&
    !pathname.startsWith("/api/") &&
    STATIC_AUDIO_RE.test(pathname)
  ) {
    event.respondWith(cacheFirst(event, request, CACHE_NAMES.audio));
    return;
  }

  if (
    url.origin === self.location.origin &&
    (pathname === "/_next/image" ||
      (!pathname.startsWith("/api/") && STATIC_IMAGE_RE.test(pathname)))
  ) {
    event.respondWith(cacheFirst(event, request, CACHE_NAMES.images));
    return;
  }

  if (pathname.startsWith("/story/")) {
    if (request.mode === "navigate") {
      event.respondWith(
        navigateCacheFirst(event, request, CACHE_NAMES.storyPages),
      );
    } else {
      event.respondWith(networkFirst(event, request, CACHE_NAMES.storyPages));
    }
    return;
  }

  if (pathname === "/downloads" || pathname.startsWith("/downloads/")) {
    if (request.mode === "navigate") {
      event.respondWith(
        navigateCacheFirst(event, request, CACHE_NAMES.navigatePages),
      );
    } else {
      event.respondWith(
        networkFirst(event, request, CACHE_NAMES.navigatePages),
      );
    }
    return;
  }

  if (pathname === "/profile" || pathname.startsWith("/profile/")) {
    event.respondWith(networkFirst(event, request, CACHE_NAMES.navigatePages));
    return;
  }

  if (
    url.origin === self.location.origin &&
    !pathname.startsWith("/api/") &&
    !pathname.startsWith("/_next/") &&
    /^\/[^/]+-[^/]+(?:\/.*)?$/.test(pathname)
  ) {
    if (request.mode === "navigate") {
      event.respondWith(
        navigateCacheFirst(event, request, CACHE_NAMES.coursePages),
      );
    } else {
      event.respondWith(networkFirst(event, request, CACHE_NAMES.coursePages));
    }
    return;
  }

  if (
    url.origin === self.location.origin &&
    !pathname.startsWith("/api/") &&
    request.mode === "navigate"
  ) {
    event.respondWith(networkFirst(event, request, CACHE_NAMES.navigatePages));
    return;
  }

  if (host.endsWith(".vercel-storage.com")) {
    // <audio> elements issue range / no-cors requests that produce partial (206) or
    // opaque responses; never store opaque responses in CACHE_NAMES.audio so subsequent
    // CORS fetch() downloads never fail with "opaque response used for non-no-cors request".
    if (request.headers.has("range") || request.mode === "no-cors") {
      event.respondWith(
        (async () => {
          if (!request.headers.has("range")) {
            const cached = await fromCache(request, CACHE_NAMES.audio);
            if (cached) return cached;
          }
          try {
            return await fetch(request);
          } catch {
            const cached = await fromCache(request.url, CACHE_NAMES.audio);
            if (cached) return cached;
            return new Response("Service Unavailable: Offline", {
              status: 502,
            });
          }
        })(),
      );
      return;
    }
    event.respondWith(staleWhileRevalidate(event, request, CACHE_NAMES.audio));
    return;
  }

  if (
    host === "stories-cdn.duolingo.com" ||
    host === "d35aaqx5ub95lt.cloudfront.net"
  ) {
    if (pathname.includes("547791b824e6c7c17c9ed30c66c8e0f1c1d3d1b7")) {
      event.respondWith(
        cacheFirst(
          event,
          new Request(
            new URL("/demo-avatars/daniel.svg", self.location.origin),
          ),
          CACHE_NAMES.images,
        ),
      );
      return;
    }
    event.respondWith(
      staleWhileRevalidate(event, request, CACHE_NAMES.illustrations),
    );
  }
});

async function fromCache(requestOrUrl, cacheName) {
  try {
    const cache = await caches.open(cacheName);
    const exact = await cache.match(requestOrUrl);
    if (exact) {
      if (isIncompatibleOpaqueResponse(requestOrUrl, exact)) {
        return undefined;
      }
      return exact;
    }

    const rawUrl =
      typeof requestOrUrl === "string"
        ? requestOrUrl
        : requestOrUrl && typeof requestOrUrl.url === "string"
          ? requestOrUrl.url
          : "";
    const parsedUrl = rawUrl
      ? new URL(rawUrl, self.location?.origin || "https://duostories.org")
      : null;

    if (cacheName === CACHE_NAMES.images && parsedUrl) {
      if (parsedUrl.pathname !== "/_next/image") {
        const variedImg = await cache.match(requestOrUrl, { ignoreVary: true });
        if (
          variedImg &&
          !isIncompatibleOpaqueResponse(requestOrUrl, variedImg)
        ) {
          return variedImg;
        }
      }
      if (parsedUrl.pathname === "/favicon.ico") {
        const byPath = await cache.match("/favicon.ico", {
          ignoreSearch: true,
          ignoreVary: true,
        });
        if (byPath && !isIncompatibleOpaqueResponse(requestOrUrl, byPath)) {
          return byPath;
        }
      }
    }

    if (
      cacheName === CACHE_NAMES.storyPages ||
      cacheName === CACHE_NAMES.coursePages ||
      cacheName === CACHE_NAMES.navigatePages
    ) {
      const varied = await cache.match(requestOrUrl, { ignoreVary: true });
      if (varied && !isIncompatibleOpaqueResponse(requestOrUrl, varied)) {
        return varied;
      }
      if (parsedUrl && parsedUrl.origin === self.location.origin) {
        const cleanPath = parsedUrl.pathname.replace(/\/+$/, "") || "/";
        const byCleanPath = await cache.match(cleanPath, { ignoreVary: true });
        if (
          byCleanPath &&
          !isIncompatibleOpaqueResponse(requestOrUrl, byCleanPath)
        ) {
          return byCleanPath;
        }
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isCacheableResponse(response, cacheName) {
  if (!response) return false;
  if (response.type === "opaque") {
    return cacheName === CACHE_NAMES.illustrations;
  }
  return Boolean(response.ok && response.status === 200);
}

function isCacheableDocumentResponse(response) {
  return Boolean(
    response &&
      response.ok &&
      response.status === 200 &&
      !response.redirected &&
      response.type !== "opaque",
  );
}

function storeInCache(event, cacheKey, response, cacheName) {
  if (!isCacheableResponse(response, cacheName)) {
    return;
  }
  let cloned;
  try {
    cloned = response.clone();
  } catch {
    return;
  }

  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(cacheName);
        await cache.put(cacheKey, cloned);
      } catch {
        // Ignore cache write errors in restricted/offline contexts
      }
    })(),
  );
}

async function cacheFirst(event, request, cacheName) {
  const cached = await fromCache(request, cacheName);
  if (cached) {
    return cached;
  }

  try {
    const response = await fetch(request);
    if (isCacheableResponse(response, cacheName)) {
      storeInCache(event, request, response, cacheName);
    }
    return response;
  } catch {
    try {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/favicon.ico") {
        const logoFallback = await fromCache(
          "/Duostories.svg",
          CACHE_NAMES.images,
        );
        if (logoFallback) return logoFallback;
        return new Response(FALLBACK_FAVICON_SVG, {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml",
            "Cache-Control": "no-store",
          },
        });
      }
    } catch {
      // Ignore URL parsing issues
    }
    return new Response("Service Unavailable: Offline", { status: 502 });
  }
}

async function apiNetworkFirst(event, request, cacheName) {
  try {
    const response = await fetch(request);
    if (isCacheableDocumentResponse(response)) {
      storeInCache(event, request, response, cacheName);
    }
    return response;
  } catch {
    const cached = await fromCache(request, cacheName);
    if (cached) {
      return cached;
    }
    return new Response(
      JSON.stringify({ error: "Service Unavailable: Offline" }),
      {
        status: 503,
        headers: { "Content-Type": "application/json" },
      },
    );
  }
}

async function networkFirst(event, request, cacheName) {
  try {
    const response = await fetch(request);
    if (isCacheableDocumentResponse(response)) {
      storeInCache(event, request, response, cacheName);
    }
    return response;
  } catch {
    const cached = await fromCache(request, cacheName);
    if (cached) {
      return cached;
    }
    return serveOfflineFallback(request);
  }
}

async function navigateCacheFirst(event, request, cacheName) {
  const cached = await fromCache(request, cacheName);
  if (cached) {
    if (!isOfflineEnv()) {
      event.waitUntil(
        fetch(request)
          .then((response) => {
            if (isCacheableDocumentResponse(response)) {
              storeInCache(event, request, response, cacheName);
            }
          })
          .catch(() => {}),
      );
    }
    return cached;
  }

  try {
    const response = await fetch(request);
    if (isCacheableDocumentResponse(response)) {
      storeInCache(event, request, response, cacheName);
    }
    return response;
  } catch {
    return serveOfflineFallback(request);
  }
}

async function staleWhileRevalidate(event, request, cacheName) {
  const cached = await fromCache(request, cacheName);
  if (cached) {
    if (!isOfflineEnv()) {
      event.waitUntil(
        fetch(request)
          .then((response) => {
            if (isCacheableResponse(response, cacheName)) {
              storeInCache(event, request, response, cacheName);
            }
          })
          .catch(() => {}),
      );
    }
    return cached;
  }

  try {
    const response = await fetch(request);
    if (isCacheableResponse(response, cacheName)) {
      storeInCache(event, request, response, cacheName);
    }
    return response;
  } catch {
    if (cacheName === CACHE_NAMES.illustrations) {
      const svgBody =
        request &&
        typeof request.url === "string" &&
        request.url.includes("87938207afff1598611ba626a8c4827c")
          ? FALLBACK_FLAG_SPRITE_SVG
          : FALLBACK_ILLUSTRATION_SVG;
      return new Response(svgBody, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "no-store",
        },
      });
    }
    return new Response("Service Unavailable: Offline", { status: 502 });
  }
}

function serveOfflineFallback(request) {
  if (request && request.mode !== "navigate") {
    const accept = request.headers.get("Accept") || "";
    if (!accept.includes("text/html")) {
      return new Response("Service Unavailable: Offline", { status: 502 });
    }
  }

  const fallbackUrl = request ? request.url : "/";
  return new Response(generateOfflinePage(fallbackUrl), {
    status: 200,
    statusText: "OK",
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function generateOfflinePage(fallbackUrl) {
  const url = new URL(
    fallbackUrl,
    self.location?.origin || "https://duostories.org",
  );
  const pathname = url.pathname;
  const isCoursePage =
    !pathname.startsWith("/api/") &&
    !pathname.startsWith("/_next/") &&
    /^\/[^/]+-[^/]+(?:\/.*)?$/.test(pathname);
  const isStoryPage = /^\/story\/\d+(?:\/auto_play)?$/.test(pathname);
  const isDownloadsPage =
    pathname === "/downloads" || pathname.startsWith("/downloads/");
  const isHomePage = pathname === "/" || pathname === "";

  let pageType = "default";
  if (isStoryPage) pageType = "story";
  else if (isCoursePage) pageType = "course";
  else if (isDownloadsPage) pageType = "downloads";
  else if (isHomePage) pageType = "home";

  const courseId = pathname.replace(/^\//, "").replace(/\/.*$/, "");
  const storyMatch = pathname.match(/^\/story\/(\d+)/);
  const storyId = storyMatch ? storyMatch[1] : "0";

  return OFFLINE_SHELL.replaceAll("__PAGE_TYPE__", pageType)
    .replaceAll("__COURSE_ID__", courseId)
    .replaceAll("__STORY_ID__", storyId);
}

const OFFLINE_SHELL = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline — Duostories</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;min-height:100vh;padding:1rem 2rem;background:#f5f5f5;color:#333;line-height:1.6}
h1{font-size:1.5rem;margin-bottom:.5rem}
p{color:#666}
.offline{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:80vh;text-align:center}
.offline h1{font-size:2rem}
.offline-pill{display:inline-flex;align-items:center;gap:.35rem;background:#fee2e2;color:#991b1b;border-radius:999px;padding:.2rem .65rem;font-size:.75rem;font-weight:600}
.top-bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:.75rem;font-size:.85rem}
.btn{display:inline-block;padding:.5rem 1.2rem;font-size:.95rem;border:1px solid #bbb;border-radius:7px;cursor:pointer;background:#f8f8f8;text-decoration:none;color:#333;margin:.3rem 0}
.btn:hover{background:#eee;border-color:#999}
.loading{text-align:center;padding:3rem;color:#999}
a{color:#1a73e8;text-decoration:none}
a:hover{text-decoration:underline}
.section-title{font-size:1rem;font-weight:600;margin:.5rem 0;padding:.35rem 0;border-bottom:1px solid #e0e0e0;color:#555}
.reader{max-width:700px;margin:0 auto;padding:1rem}
.line{padding:.6rem 0;border-bottom:1px solid #e0e0e0}
.line:last-child{border-bottom:none}
.line-text{font-size:1.1rem;margin-bottom:.15rem}
.line-hint{font-size:.85rem;color:#888;margin-bottom:.2rem}
.nav{display:flex;justify-content:space-between;align-items:center;padding:.6rem 0;margin-top:.75rem;border-top:1px solid #e0e0e0}
.nav button{padding:.4rem .8rem;border:1px solid #aaa;border-radius:5px;cursor:pointer;background:#f8f8f8;font-size:.9rem}
.nav button:disabled{opacity:.4}
.nav .count{font-size:.8rem;color:#888;flex:1;text-align:center}
.cpl-btn{display:block;width:100%;padding:.6rem;margin-top:.75rem;border:1px solid #1a73e8;border-radius:7px;cursor:pointer;background:#1a73e8;color:#fff;font-size:.95rem;font-weight:600}
.cpl-btn:disabled{opacity:.6;background:#ccc;color:#666;border-color:#ccc}
.toast{position:fixed;bottom:2rem;left:50%;transform:translateX(-50%);padding:.6rem 1.2rem;border-radius:7px;background:#333;color:#fff;font-size:.85rem;opacity:0;transition:opacity .3s;z-index:100}
.toast.show{opacity:1}
.dl-card{border:1px solid #e0e0e0;border-radius:8px;padding:.6rem .8rem;margin-bottom:.6rem}
.dl-card h3{font-size:1rem;margin:0}
.dl-card p{font-size:.8rem;color:#888;margin:.2rem 0}
</style>
</head>
<body>
<div id="app"><div class="loading">Loading offline content&hellip;</div></div>
<script>
(function() {
  var DB = "duostories-offline", VER = 1;
  var A = document.getElementById("app");
  var PT = "__PAGE_TYPE__", CID = "__COURSE_ID__", SID = "__STORY_ID__";

  function reqPromise(req) {
    return new Promise(function(resolve, reject) {
      req.onsuccess = function() { resolve(req.result); };
      req.onerror = function() { reject(req.error); };
    });
  }

  function awaitTx(tx) {
    return new Promise(function(resolve, reject) {
      tx.oncomplete = function() { resolve(); };
      tx.onerror = function() { reject(tx.error); };
      tx.onabort = function() { reject(tx.error || new Error("Transaction aborted")); };
    });
  }

  function openDB() {
    return reqPromise(indexedDB.open(DB, VER));
  }

  async function unpackStoryData(cached) {
    if (!cached) return null;
    if (cached.data && Array.isArray(cached.data.elements)) return cached.data;
    if (cached.compressed && cached.compressedBytes && typeof DecompressionStream !== "undefined") {
      var stream = new Blob([cached.compressedBytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      var text = await new Response(stream).text();
      return JSON.parse(text);
    }
    return cached.data || null;
  }

  function esc(s) {
    return (typeof s === "string" ? s : "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function sizeFmt(b) {
    var bytes = Number(b) || 0;
    if (bytes < 1024) return bytes + " B";
    var kb = bytes / 1024;
    if (kb < 1024) return kb.toFixed(1) + " KB";
    return (kb / 1024).toFixed(1) + " MB";
  }

  function storyCountFmt(cnt) {
    var n = Number(cnt) || 0;
    return n === 1 ? "1 story" : n + " stories";
  }

  function showToast(msg) {
    var t = document.getElementById("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    setTimeout(function() { t.classList.remove("show"); }, 3000);
  }

  function offlineBadgeHtml() {
    return '<span class="offline-pill" aria-label="You are offline">You are offline</span>';
  }

  function offlineMsg() {
    A.innerHTML =
      '<div class="offline">' +
      '<div style="margin-bottom:.75rem">' + offlineBadgeHtml() + '</div>' +
      '<div style="font-size:3.5rem;margin-bottom:.75rem">📡</div>' +
      '<h1>You&rsquo;re offline</h1>' +
      '<p style="margin-top:.5rem">This page isn&rsquo;t available offline. Check your connection and try again.</p>' +
      '<p style="margin-top:.25rem;color:#888">Stories you&rsquo;ve downloaded before are still available.</p>' +
      '<div style="margin-top:1rem"><a class="btn" href="/downloads">Downloaded stories →</a></div>' +
      '<a class="btn" href="/" style="margin-top:.5rem">← Home</a>' +
      '</div>';
  }

  async function renderHomePage() {
    try {
      var db = await openDB();
      var tx = db.transaction(["courses"], "readonly");
      var courses = await reqPromise(tx.objectStore("courses").getAll());
      await awaitTx(tx);

      var h = '<div style="max-width:700px;margin:0 auto;padding:1rem">';
      h += '<div class="top-bar"><span>Duostories</span>' + offlineBadgeHtml() + '</div>';
      h += '<div style="text-align:center;padding:2rem 0 1rem"><div style="font-size:3rem;margin-bottom:.5rem">📡</div>';
      h += '<h1>You&rsquo;re offline</h1>';
      h += '<p style="color:#888;margin-top:.5rem">You can still read downloaded stories.</p></div>';

      if (courses && courses.length > 0) {
        h += '<div class="section-title" style="margin-top:1rem">Your downloaded courses</div><ul style="list-style:none;padding:0">';
        for (var i = 0; i < courses.length; i++) {
          var c = courses[i];
          var cnt = Number(c.storyCount) || 0;
          h += '<li style="padding:.3rem 0"><a href="/' + esc(c.courseShort) + '" style="display:block;padding:.35rem .5rem;border-radius:4px">' +
            esc(c.courseShort) + ' <span style="color:#888;font-size:.8rem">(' + storyCountFmt(cnt) + ')</span></a></li>';
        }
        h += '</ul>';
      }

      h += '<div style="margin-top:1.5rem;text-align:center"><a class="btn" href="/downloads">Downloaded stories →</a></div>';
      h += '</div>';
      A.innerHTML = h;
    } catch (_) {
      offlineMsg();
    }
  }

  async function renderDownloadsPage() {
    try {
      var db = await openDB();
      var tx = db.transaction(["courses"], "readonly");
      var courses = await reqPromise(tx.objectStore("courses").getAll());
      await awaitTx(tx);

      if (!courses || courses.length === 0) {
        A.innerHTML =
          '<div style="max-width:700px;margin:0 auto;padding:1rem">' +
          '<div class="top-bar"><a href="/">← Home</a>' + offlineBadgeHtml() + '</div>' +
          '<h1>Downloads</h1>' +
          '<p style="color:#888;margin-top:.5rem">No downloaded stories yet. Browse courses online and download stories to read them offline.</p>' +
          '</div>';
        return;
      }

      var h = '<div style="max-width:700px;margin:0 auto;padding:1rem">';
      h += '<div class="top-bar"><a href="/">← Home</a>' + offlineBadgeHtml() + '</div>';
      h += '<h1>Downloads</h1>';
      h += '<p style="font-size:.85rem;color:#888;margin-bottom:.75rem">' + courses.length + ' course' + (courses.length !== 1 ? "s" : "") + ' cached</p>';
      for (var i = 0; i < courses.length; i++) {
        var c = courses[i];
        var cnt = Number(c.storyCount) || 0;
        h += '<div class="dl-card"><h3><a href="/' + esc(c.courseShort) + '">' + esc(c.courseShort) + '</a></h3>';
        h += '<p>' + storyCountFmt(cnt) + ' &middot; ' + sizeFmt(c.totalSizeBytes) + '</p></div>';
      }
      h += '</div>';
      A.innerHTML = h;
    } catch (_) {
      offlineMsg();
    }
  }

  async function renderCourse(cs) {
    try {
      var db = await openDB();
      var tx = db.transaction(["stories", "courses"], "readonly");
      var course = await reqPromise(tx.objectStore("courses").get(cs));
      var stories = await reqPromise(tx.objectStore("stories").index("by_course").getAll(cs));
      await awaitTx(tx);

      if (!course && (!stories || stories.length === 0)) {
        offlineMsg();
        return;
      }

      var unpacked = [];
      for (var j = 0; j < (stories ? stories.length : 0); j++) {
        var sdItem = await unpackStoryData(stories[j]);
        unpacked.push({ storyId: stories[j].storyId, data: sdItem || {} });
      }

      var h = '<div style="max-width:700px;margin:0 auto;padding:1rem">';
      h += '<div class="top-bar"><span><a href="/downloads">Downloads</a> &middot; <a href="/">Home</a></span>' + offlineBadgeHtml() + '</div>';
      h += '<h1>' + esc(cs) + '</h1>';
      var cnt = course && course.storyCount ? Number(course.storyCount) : unpacked.length;
      h += '<p style="font-size:.85rem;color:#888;margin-bottom:.5rem">' + storyCountFmt(cnt) + '</p>';

      if (unpacked.length > 0) {
        h += '<div class="section-title">Stories</div><ul style="list-style:none;padding:0">';
        unpacked.sort(function(a, b) {
          return (a.data && b.data && a.data.set_id && b.data.set_id)
            ? ((a.data.set_id - b.data.set_id) || (a.data.id - b.data.id))
            : (a.storyId - b.storyId);
        });
        for (var i = 0; i < unpacked.length; i++) {
          var s = unpacked[i];
          var sd = s.data || {};
          var nm = sd.from_language_name || sd.name || ("Story " + s.storyId);
          h += '<li style="padding:.3rem 0"><a href="/story/' + esc(String(s.storyId)) + '" style="display:block;padding:.35rem .5rem;border-radius:4px">' + esc(nm) + '</a></li>';
        }
        h += '</ul>';
      } else {
        h += '<p style="color:#888;margin-top:.75rem">No cached stories yet.</p>';
      }
      h += '</div>';
      A.innerHTML = h;
    } catch (_) {
      offlineMsg();
    }
  }

  var _lines = [], _idx = 0, _sid = 0, _cs = "";

  function showLine(i) {
    var c = document.getElementById("lc");
    if (!c || i < 0 || i >= _lines.length) return;
    var l = _lines[i];
    c.innerHTML =
      '<div class="line">' +
      '<div class="line-text">' + esc(l.t) + '</div>' +
      (l.r ? ('<div class="line-hint">' + esc(l.r) + '</div>') : '') +
      '</div>';
    document.getElementById("lcnt").textContent = (i + 1) + " / " + _lines.length;
    document.getElementById("pb").disabled = i === 0;
    document.getElementById("nb").disabled = i >= _lines.length - 1;
  }

  window.pl = function() {
    if (_idx > 0) {
      _idx--;
      showLine(_idx);
    }
  };

  window.nl = function() {
    if (_idx < _lines.length - 1) {
      _idx++;
      showLine(_idx);
    }
  };

  window.cs = async function() {
    var btn = document.getElementById("cb");
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      var db = await openDB();
      var tx = db.transaction(["progress", "pendingQueue"], "readwrite");
      var ps = tx.objectStore("progress");
      var qs = tx.objectStore("pendingQueue");
      var existing = await reqPromise(ps.get(_cs));
      var doneMap = existing && existing.doneMap ? JSON.parse(JSON.stringify(existing.doneMap)) : {};
      doneMap[String(_sid)] = Date.now();
      await reqPromise(ps.put({
        courseShort: _cs,
        doneMap: doneMap,
        lastSynced: existing ? existing.lastSynced : 0,
      }));
      await reqPromise(qs.add({
        type: "completion",
        payload: { storyId: _sid, time: Date.now() },
        createdAt: Date.now(),
        retries: 0,
      }));
      await awaitTx(tx);
      btn.textContent = "✓ Completed";
      btn.disabled = true;
      showToast("Saved offline — will sync when online");
    } catch (_) {
      btn.textContent = "Mark as completed";
      btn.disabled = false;
      showToast("Failed to save");
    }
  };

  async function renderStory(sidStr) {
    var sid = parseInt(sidStr, 10);
    if (!Number.isSafeInteger(sid) || sid <= 0) {
      offlineMsg();
      return;
    }
    try {
      var db = await openDB();
      var tx = db.transaction(["stories", "progress"], "readonly");
      var cached = await reqPromise(tx.objectStore("stories").get(sid));
      if (!cached) {
        await awaitTx(tx);
        offlineMsg();
        return;
      }
      var cs = cached.course_short || (cached.data && cached.data.course_short) || "";
      var prog = cs ? await reqPromise(tx.objectStore("progress").get(cs)) : null;
      await awaitTx(tx);

      var sd = await unpackStoryData(cached);
      if (!sd) {
        offlineMsg();
        return;
      }
      cs = sd.course_short || cs;

      var elems = sd.elements || [];
      _lines = elems
        .filter(function(e) { return e && (e.type === "line" || e.type === "LINE"); })
        .map(function(l) {
          var content = l.line && l.line.content ? l.line.content : null;
          var speaker = l.line && l.line.characterName ? l.line.characterName + ": " : "";
          var txt = (content && content.text) || l.text || "";
          var hints = content && Array.isArray(content.hints) ? content.hints.join(" ") : (content && typeof content.hints === "string" ? content.hints : "");
          return {
            t: txt ? speaker + txt : "",
            r: hints || l.hint || l.translation || ""
          };
        })
        .filter(function(item) { return item.t.length > 0; });
      _idx = 0;
      _sid = sid;
      _cs = cs;

      var doneMap = prog && prog.doneMap ? prog.doneMap : {};
      var already = doneMap[String(sid)] !== undefined;
      var nm = sd.from_language_name || sd.name || ("Story " + sid);
      var total = _lines.length;

      var h = '<div class="reader">';
      h += '<div class="top-bar"><a href="/' + esc(cs) + '">← Back to course</a>' + offlineBadgeHtml() + '</div>';
      h += '<h1>' + esc(nm) + '</h1>';
      if (total === 0) {
        h += '<p style="color:#888;margin-top:.75rem">No lines in this story.</p>';
        h += '<button class="cpl-btn" id="cb" onclick="cs()"' + (already ? ' disabled' : '') + '>' + (already ? '✓ Completed' : 'Mark as completed') + '</button>';
        h += '<div id="toast" class="toast"></div></div>';
        A.innerHTML = h;
        return;
      }
      h += '<div id="lc" style="margin-top:.5rem"></div>';
      h += '<div class="nav"><button id="pb" onclick="pl()" disabled>← Back</button>';
      h += '<span class="count" id="lcnt">1 / ' + total + '</span>';
      h += '<button id="nb" onclick="nl()">Next →</button></div>';
      h += '<button class="cpl-btn" id="cb" onclick="cs()"' + (already ? ' disabled' : '') + '>' + (already ? '✓ Completed' : 'Mark as completed') + '</button>';
      h += '<div id="toast" class="toast"></div></div>';
      A.innerHTML = h;
      showLine(0);
    } catch (_) {
      offlineMsg();
    }
  }

  if (PT === "story") renderStory(SID);
  else if (PT === "course") renderCourse(CID);
  else if (PT === "downloads") renderDownloadsPage();
  else if (PT === "home") renderHomePage();
  else offlineMsg();
})();
</script>
</body>
</html>`;
