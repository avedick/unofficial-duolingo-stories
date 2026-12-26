import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

// ── Routing logic (mirrors public/sw.js v6) ───────────────────────────────

interface RouteStrategy {
  cacheName: string;
  strategy:
    | "cacheFirst"
    | "networkFirst"
    | "apiNetworkFirst"
    | "staleWhileRevalidate"
    | "navigateCacheFirst";
}

/**
 * Pure function that implements the same URL-to-strategy mapping as the
 * Service Worker's v6 fetch dispatcher.
 */
function getRouteStrategy(
  urlString: string,
  mode: RequestMode = "navigate",
  headers?: Record<string, string>,
): RouteStrategy | null {
  const url = new URL(urlString);
  const { host, pathname, searchParams } = url;

  const isSameOrigin =
    host === "duostories.org" || host.startsWith("localhost");

  if (isSameOrigin && pathname.startsWith("/api/story/")) {
    return { cacheName: "story-api", strategy: "apiNetworkFirst" };
  }

  // RSC data requests are skipped so Flight streams are never replaced by HTML
  if (searchParams.has("_rsc") || headers?.RSC === "1") return null;

  if (pathname === "/" || pathname === "") {
    return { cacheName: "start-url", strategy: "networkFirst" };
  }

  if (
    pathname.startsWith("/_next/static/") ||
    (isSameOrigin &&
      (pathname === "/manifest.json" || pathname === "/darklight.js"))
  ) {
    return { cacheName: "next-static", strategy: "cacheFirst" };
  }

  if (
    isSameOrigin &&
    !pathname.startsWith("/api/") &&
    /\.(?:mp3|wav|ogg|m4a)$/i.test(pathname)
  ) {
    return { cacheName: "audio", strategy: "cacheFirst" };
  }

  if (
    isSameOrigin &&
    (pathname === "/_next/image" ||
      (!pathname.startsWith("/api/") &&
        /\.(?:svg|png|jpe?g|webp|gif|ico|avif)$/i.test(pathname)))
  ) {
    return { cacheName: "images", strategy: "cacheFirst" };
  }

  if (pathname.startsWith("/story/")) {
    if (mode === "navigate") {
      return { cacheName: "story-pages", strategy: "navigateCacheFirst" };
    }
    return { cacheName: "story-pages", strategy: "networkFirst" };
  }

  if (pathname === "/downloads" || pathname.startsWith("/downloads/")) {
    if (mode === "navigate") {
      return { cacheName: "navigation-pages", strategy: "navigateCacheFirst" };
    }
    return { cacheName: "navigation-pages", strategy: "networkFirst" };
  }

  if (pathname === "/profile" || pathname.startsWith("/profile/")) {
    return { cacheName: "navigation-pages", strategy: "networkFirst" };
  }

  if (
    isSameOrigin &&
    !pathname.startsWith("/api/") &&
    !pathname.startsWith("/_next/") &&
    /^\/[^/]+-[^/]+(?:\/.*)?$/.test(pathname)
  ) {
    if (mode === "navigate") {
      return { cacheName: "course-pages", strategy: "navigateCacheFirst" };
    }
    return { cacheName: "course-pages", strategy: "networkFirst" };
  }

  // Catch-all same-origin document navigations (e.g. /faq, /docs, /privacy_policy, /auth/signin)
  if (isSameOrigin && !pathname.startsWith("/api/") && mode === "navigate") {
    return { cacheName: "navigation-pages", strategy: "networkFirst" };
  }

  if (host.endsWith(".vercel-storage.com")) {
    return { cacheName: "audio", strategy: "staleWhileRevalidate" };
  }

  if (
    host === "stories-cdn.duolingo.com" ||
    host === "d35aaqx5ub95lt.cloudfront.net"
  ) {
    return { cacheName: "illustrations", strategy: "staleWhileRevalidate" };
  }

  return null; // network-only
}

function isCacheableDocumentResponse(res: {
  ok: boolean;
  status?: number;
  redirected: boolean;
  type?: ResponseType;
}): boolean {
  return Boolean(
    res &&
      res.ok &&
      (res.status ?? 200) === 200 &&
      !res.redirected &&
      res.type !== "opaque",
  );
}

function isCacheableResponse(
  res: { ok: boolean; status: number; type: ResponseType },
  cacheName: string,
): boolean {
  if (!res) return false;
  if (res.type === "opaque") {
    return cacheName === "illustrations";
  }
  return Boolean(res.ok && res.status === 200);
}

function isIncompatibleOpaqueResponse(
  request: { mode: RequestMode },
  response: { type: ResponseType },
): boolean {
  return Boolean(
    response &&
      response.type === "opaque" &&
      request &&
      request.mode !== "no-cors",
  );
}

// ── Offline detection (mirrors serveOfflineFallback) ──────────────────────

function shouldServeOfflineFallback(accept: string): boolean {
  return accept.includes("text/html");
}

// ── Offline page type detection (mirrors generateOfflinePage) ─────────────

type PageType = "story" | "course" | "downloads" | "home" | "default";

function detectPageType(pathname: string): PageType {
  if (/^\/story\/\d+(?:\/auto_play)?$/.test(pathname)) return "story";
  if (
    !pathname.startsWith("/api/") &&
    !pathname.startsWith("/_next/") &&
    /^\/[^/]+-[^/]+(?:\/.*)?$/.test(pathname)
  ) {
    return "course";
  }
  if (pathname === "/downloads" || pathname.startsWith("/downloads/")) {
    return "downloads";
  }
  if (pathname === "/" || pathname === "") return "home";
  return "default";
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe("Service Worker routing", () => {
  it("routes / to networkFirst:start-url", () => {
    const result = getRouteStrategy("https://duostories.org/");
    assert.deepEqual(result, {
      cacheName: "start-url",
      strategy: "networkFirst",
    });
  });

  it("routes root to networkFirst:start-url (no trailing slash)", () => {
    const result = getRouteStrategy("https://duostories.org");
    assert.deepEqual(result, {
      cacheName: "start-url",
      strategy: "networkFirst",
    });
  });

  it("routes /_next/static/* to cacheFirst:next-static", () => {
    const urls = [
      "https://duostories.org/_next/static/css/main.css",
      "https://duostories.org/_next/static/chunks/123.js",
      "https://duostories.org/_next/static/media/bg.123abc.svg",
    ];
    for (const url of urls) {
      const result = getRouteStrategy(url);
      assert.deepEqual(result, {
        cacheName: "next-static",
        strategy: "cacheFirst",
      });
    }
  });

  it("routes /api/story/* to apiNetworkFirst:story-api", () => {
    const result = getRouteStrategy(
      "https://duostories.org/api/story/99999",
      "cors",
    );
    assert.deepEqual(result, {
      cacheName: "story-api",
      strategy: "apiNetworkFirst",
    });
  });

  it("routes /story/* to navigateCacheFirst:story-pages (navigate mode)", () => {
    const urls = [
      "https://duostories.org/story/123",
      "https://duostories.org/story/456",
      "https://duostories.org/story/789/script",
      "https://duostories.org/story/99999/auto_play",
    ];
    for (const url of urls) {
      const result = getRouteStrategy(url, "navigate");
      assert.deepEqual(result, {
        cacheName: "story-pages",
        strategy: "navigateCacheFirst",
      });
    }
  });

  it("routes /story/* to networkFirst:story-pages (non-navigate mode)", () => {
    const result = getRouteStrategy(
      "https://duostories.org/story/789/test",
      "same-origin",
    );
    assert.deepEqual(result, {
      cacheName: "story-pages",
      strategy: "networkFirst",
    });
  });

  it("routes /es-en (course page) to navigateCacheFirst:course-pages", () => {
    const result = getRouteStrategy("https://duostories.org/es-en");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "navigateCacheFirst",
    });
  });

  it("routes /es-en/ (course page with trailing slash) to navigateCacheFirst:course-pages", () => {
    const result = getRouteStrategy("https://duostories.org/es-en/");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "navigateCacheFirst",
    });
  });

  it("routes /fr-en/ with query params to navigateCacheFirst:course-pages", () => {
    const result = getRouteStrategy("https://duostories.org/fr-en?foo=bar");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "navigateCacheFirst",
    });
  });

  it("cache a course-page URL in subresource mode via networkFirst", () => {
    const result = getRouteStrategy("https://duostories.org/es-en", "no-cors");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "networkFirst",
    });
  });

  it("cache a course-page URL in cors mode via networkFirst", () => {
    const result = getRouteStrategy("https://duostories.org/es-en", "cors");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "networkFirst",
    });
  });

  it("does NOT cache a course-page URL with _rsc param or RSC: 1 header (RSC data request)", () => {
    const result = getRouteStrategy(
      "https://duostories.org/es-en?_rsc=g1a2b3c",
    );
    assert.equal(result, null);
    const headerResult = getRouteStrategy(
      "https://duostories.org/es-en",
      "cors",
      { RSC: "1" },
    );
    assert.equal(headerResult, null);
  });

  it("routes /de-en (short course short) to navigateCacheFirst:course-pages", () => {
    const result = getRouteStrategy("https://duostories.org/de-en");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "navigateCacheFirst",
    });
  });

  it("routes a hyphenated path as course-pages (regardless of whether course exists)", () => {
    const result = getRouteStrategy("https://duostories.org/x-y");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "navigateCacheFirst",
    });
  });

  it("routes non-hyphenated pages (/faq, /privacy_policy, /docs) to networkFirst:navigation-pages in navigate mode (Bug 2 fix)", () => {
    for (const path of ["/faq", "/privacy_policy", "/docs", "/learn"]) {
      const navResult = getRouteStrategy(
        `https://duostories.org${path}`,
        "navigate",
      );
      assert.deepEqual(navResult, {
        cacheName: "navigation-pages",
        strategy: "networkFirst",
      });
    }
  });

  it("does NOT intercept non-hyphenated subresource fetches in non-navigate mode", () => {
    const result = getRouteStrategy(
      "https://duostories.org/somepage",
      "same-origin",
    );
    assert.equal(result, null);
  });

  it("routes /downloads to navigateCacheFirst:navigation-pages in navigate mode", () => {
    const result = getRouteStrategy("https://duostories.org/downloads");
    assert.deepEqual(result, {
      cacheName: "navigation-pages",
      strategy: "navigateCacheFirst",
    });
  });

  it("routes /downloads to networkFirst:navigation-pages in non-navigate mode", () => {
    const result = getRouteStrategy(
      "https://duostories.org/downloads",
      "same-origin",
    );
    assert.deepEqual(result, {
      cacheName: "navigation-pages",
      strategy: "networkFirst",
    });
  });

  it("routes /en-es (course page) in navigate mode via navigateCacheFirst, other modes via networkFirst", () => {
    const nav = getRouteStrategy("https://duostories.org/en-es", "navigate");
    assert.deepEqual(nav, {
      cacheName: "course-pages",
      strategy: "navigateCacheFirst",
    });

    const sameOrigin = getRouteStrategy(
      "https://duostories.org/en-es",
      "same-origin",
    );
    assert.deepEqual(sameOrigin, {
      cacheName: "course-pages",
      strategy: "networkFirst",
    });

    const noCors = getRouteStrategy("https://duostories.org/en-es", "no-cors");
    assert.deepEqual(noCors, {
      cacheName: "course-pages",
      strategy: "networkFirst",
    });
  });

  it("routes vercel-storage audio to staleWhileRevalidate:audio", () => {
    const urls = [
      "https://abc.vercel-storage.com/audio.mp3",
      "https://xyz123.vercel-storage.com/assets/sound.mp3",
      "https://cdn.vercel-storage.com/path/to/file.wav",
    ];
    for (const url of urls) {
      const result = getRouteStrategy(url);
      assert.deepEqual(result, {
        cacheName: "audio",
        strategy: "staleWhileRevalidate",
      });
    }
  });

  it("routes /manifest.json, /darklight.js and local audio to cacheFirst", () => {
    assert.deepEqual(getRouteStrategy("https://duostories.org/manifest.json"), {
      cacheName: "next-static",
      strategy: "cacheFirst",
    });
    assert.deepEqual(getRouteStrategy("https://duostories.org/darklight.js"), {
      cacheName: "next-static",
      strategy: "cacheFirst",
    });
    for (const sound of [
      "/sound_done.mp3",
      "/sound_right.mp3",
      "/sound_wrong.mp3",
    ]) {
      assert.deepEqual(
        getRouteStrategy(`https://duostories.org${sound}`, "no-cors"),
        {
          cacheName: "audio",
          strategy: "cacheFirst",
        },
      );
    }

    const swSource = fs.readFileSync(
      path.resolve(process.cwd(), "public/sw.js"),
      "utf8",
    );
    assert.match(swSource, /"\/sound_done\.mp3"/);
    assert.match(swSource, /"\/sound_right\.mp3"/);
    assert.match(swSource, /"\/sound_wrong\.mp3"/);
  });

  it("routes same-origin static images and /_next/image to cacheFirst:images", () => {
    const urls = [
      "https://duostories.org/favicon.ico",
      "https://duostories.org/Duostories.svg",
      "https://duostories.org/demo-avatars/daniel.svg",
      "https://duostories.org/badges/app-store-badge.svg",
      "https://duostories.org/badges/google-play-badge.png",
      "https://duostories.org/_next/image?url=%2FDuostories.svg&w=256&q=75",
    ];
    for (const url of urls) {
      const result = getRouteStrategy(url, "no-cors");
      assert.deepEqual(result, {
        cacheName: "images",
        strategy: "cacheFirst",
      });
    }

    const swSource = fs.readFileSync(
      path.resolve(process.cwd(), "public/sw.js"),
      "utf8",
    );
    assert.match(swSource, /"\/favicon\.ico"/);
    assert.match(swSource, /"\/demo-avatars\/daniel\.svg"/);
  });

  it("routes cloudfront audio icon to staleWhileRevalidate:illustrations", () => {
    const result = getRouteStrategy(
      "https://d35aaqx5ub95lt.cloudfront.net/images/d636e9502812dfbb94a84e9dfa4e642d.svg",
      "no-cors",
    );
    assert.deepEqual(result, {
      cacheName: "illustrations",
      strategy: "staleWhileRevalidate",
    });
  });

  it("routes stories-cdn.duolingo.com to staleWhileRevalidate:illustrations", () => {
    const urls = [
      "https://stories-cdn.duolingo.com/image.svg",
      "https://stories-cdn.duolingo.com/illustrations/123.png",
      "https://stories-cdn.duolingo.com/assets/bg.svg",
    ];
    for (const url of urls) {
      const result = getRouteStrategy(url);
      assert.deepEqual(result, {
        cacheName: "illustrations",
        strategy: "staleWhileRevalidate",
      });
    }
  });

  it("returns null for non-story API routes (network-only)", () => {
    const urls = [
      "https://duostories.org/api/auth/callback",
      "https://duostories.org/api/revalidate",
      "https://duostories.org/api/og-image",
      "https://duostories.org/api/og-course",
    ];
    for (const url of urls) {
      assert.equal(getRouteStrategy(url), null);
    }
  });

  it("provides networkFirst navigation fallback for admin and auth pages in navigate mode, null for subresources", () => {
    const urls = [
      "https://duostories.org/admin",
      "https://duostories.org/admin/users",
      "https://duostories.org/auth/signin",
      "https://duostories.org/auth/register",
    ];
    for (const url of urls) {
      assert.deepEqual(getRouteStrategy(url, "navigate"), {
        cacheName: "navigation-pages",
        strategy: "networkFirst",
      });
      assert.equal(getRouteStrategy(url, "cors"), null);
    }
  });

  it("does not cache redirected document responses (prevents /auth/signin redirect cache poisoning)", () => {
    assert.equal(
      isCacheableDocumentResponse({ ok: true, redirected: false }),
      true,
    );
    assert.equal(
      isCacheableDocumentResponse({ ok: true, redirected: true }),
      false,
    );
    assert.equal(
      isCacheableDocumentResponse({ ok: false, redirected: false }),
      false,
    );
  });

  it("returns null for Convex WebSocket (network-only)", () => {
    assert.equal(
      getRouteStrategy("https://duostories.org/api/livequery"),
      null,
    );
  });

  it("returns null for unmatched domains", () => {
    assert.equal(getRouteStrategy("https://fonts.googleapis.com/css"), null);
    assert.equal(getRouteStrategy("https://cdn.duolingo.com/image.svg"), null);
  });
});

describe("Offline fallback", () => {
  it("serves fallback for HTML navigation requests", () => {
    assert.equal(shouldServeOfflineFallback("text/html"), true);
    assert.equal(
      shouldServeOfflineFallback("text/html,application/xhtml+xml"),
      true,
    );
  });

  it("rejects non-HTML requests (no fallback)", () => {
    assert.equal(shouldServeOfflineFallback("image/svg+xml"), false);
    assert.equal(shouldServeOfflineFallback("audio/mpeg"), false);
    assert.equal(shouldServeOfflineFallback("*/*"), false);
  });

  it("handles empty Accept header", () => {
    assert.equal(shouldServeOfflineFallback(""), false);
  });
});

describe("Strategy semantics", () => {
  it("cacheFirst never re-fetches cached entries", () => {
    const route = getRouteStrategy(
      "https://duostories.org/_next/static/css/main.css",
    );
    assert.equal(route?.strategy, "cacheFirst");
  });

  it("networkFirst used for story pages in non-navigate mode", () => {
    const route = getRouteStrategy(
      "https://duostories.org/story/123",
      "same-origin",
    );
    assert.equal(route?.strategy, "networkFirst");
  });

  it("navigateCacheFirst used for story pages in navigate mode", () => {
    const route = getRouteStrategy(
      "https://duostories.org/story/123",
      "navigate",
    );
    assert.equal(route?.strategy, "navigateCacheFirst");
  });

  it("start-url uses networkFirst", () => {
    const route = getRouteStrategy("https://duostories.org/");
    assert.equal(route?.strategy, "networkFirst");
  });

  it("staleWhileRevalidate serves cached then re-fetches", () => {
    const audio = getRouteStrategy("https://x.vercel-storage.com/a.mp3");
    assert.equal(audio?.strategy, "staleWhileRevalidate");

    const ill = getRouteStrategy("https://stories-cdn.duolingo.com/i.svg");
    assert.equal(ill?.strategy, "staleWhileRevalidate");
  });
});

describe("Offline page type detection", () => {
  it("detects / as home", () => {
    assert.equal(detectPageType("/"), "home");
  });

  it("detects empty path as home", () => {
    assert.equal(detectPageType(""), "home");
  });

  it("detects /downloads as downloads", () => {
    assert.equal(detectPageType("/downloads"), "downloads");
  });

  it("detects /downloads/ as downloads", () => {
    assert.equal(detectPageType("/downloads/"), "downloads");
  });

  it("detects /story/123 as story", () => {
    assert.equal(detectPageType("/story/123"), "story");
  });

  it("detects /story/123/auto_play as story", () => {
    assert.equal(detectPageType("/story/123/auto_play"), "story");
  });

  it("detects /es-en as course", () => {
    assert.equal(detectPageType("/es-en"), "course");
  });

  it("detects /es-en/ as course", () => {
    assert.equal(detectPageType("/es-en/"), "course");
  });

  it("detects /en-es/vocabulary as course", () => {
    assert.equal(detectPageType("/en-es/vocabulary"), "course");
  });

  it("detects /faq, /auth/signin, and /admin as default offline shell", () => {
    assert.equal(detectPageType("/faq"), "default");
    assert.equal(detectPageType("/auth/signin"), "default");
    assert.equal(detectPageType("/admin"), "default");
  });
});

describe("Opaque audio filtering and offline RSC fallback (v7)", () => {
  it("never caches opaque or 206 partial responses in audio cache, while allowing opaque illustrations", () => {
    assert.equal(
      isCacheableResponse({ ok: false, status: 0, type: "opaque" }, "audio"),
      false,
    );
    assert.equal(
      isCacheableResponse({ ok: true, status: 206, type: "cors" }, "audio"),
      false,
    );
    assert.equal(
      isCacheableResponse({ ok: true, status: 200, type: "cors" }, "audio"),
      true,
    );
    assert.equal(
      isCacheableResponse(
        { ok: false, status: 0, type: "opaque" },
        "illustrations",
      ),
      true,
    );
  });

  it("blocks opaque cached responses from ever being served to cors or same-origin requests", () => {
    assert.equal(
      isIncompatibleOpaqueResponse({ mode: "cors" }, { type: "opaque" }),
      true,
    );
    assert.equal(
      isIncompatibleOpaqueResponse({ mode: "same-origin" }, { type: "opaque" }),
      true,
    );
    assert.equal(
      isIncompatibleOpaqueResponse({ mode: "no-cors" }, { type: "opaque" }),
      false,
    );
    assert.equal(
      isIncompatibleOpaqueResponse({ mode: "cors" }, { type: "cors" }),
      false,
    );
  });

  it("uses CACHE_VERSION v8, serves clean 200 text/plain fallback for offline RSC requests, and provides SVG fallback for uncached illustrations", () => {
    const swSource = fs.readFileSync(
      path.resolve(process.cwd(), "public/sw.js"),
      "utf8",
    );
    assert.match(swSource, /const CACHE_VERSION = "v8";/);
    assert.match(swSource, /function createOfflineRscFallbackResponse\(\)/);
    assert.match(swSource, /const FALLBACK_ILLUSTRATION_SVG =/);
    assert.match(swSource, /const FALLBACK_FLAG_SPRITE_SVG =/);
    assert.match(swSource, /host === "d35aaqx5ub95lt\.cloudfront\.net"/);
    assert.doesNotMatch(swSource, /respondWith\(Response\.error\(\)\)/);
  });

  it("renders inline SVGs in story reader UI controls without external CloudFront sprite URLs", () => {
    for (const relPath of [
      "src/components/CheckButton/CheckButton.tsx",
      "src/components/StoryFooter/StoryFooter.tsx",
      "src/components/StoryHeaderProgress/StoryHeaderProgress.tsx",
    ]) {
      const source = fs.readFileSync(
        path.resolve(process.cwd(), relPath),
        "utf8",
      );
      assert.doesNotMatch(
        source,
        /d35aaqx5ub95lt\.cloudfront\.net/,
        `${relPath} must not depend on lazy external CloudFront sprites`,
      );
      assert.match(source, /<svg/, `${relPath} should render inline SVG icon`);
    }
  });

  it("formats singular and plural story counts cleanly in OFFLINE_SHELL without storyy/storyies typos", () => {
    const swSource = fs.readFileSync(
      path.resolve(process.cwd(), "public/sw.js"),
      "utf8",
    );
    assert.match(swSource, /function storyCountFmt\(cnt\)/);
    assert.match(swSource, /n === 1 \? "1 story" : n \+ " stories"/);
    assert.doesNotMatch(swSource, /storyy/);
    assert.doesNotMatch(swSource, /storyies/);
    assert.doesNotMatch(swSource, /' story'\s*\+/);
  });
});
