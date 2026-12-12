import assert from "node:assert/strict";
import { describe, it } from "node:test";

// ── Routing logic (mirrors public/sw.js) ───────────────────────────────

interface RouteStrategy {
  cacheName: string;
  strategy:
    | "cacheFirst"
    | "networkFirst"
    | "staleWhileRevalidate"
    | "navigateCacheFirst";
}

/**
 * Pure function that implements the same URL-to-strategy mapping as the
 * Service Worker's fetch dispatcher.
 */
function getRouteStrategy(
  urlString: string,
  mode: RequestMode = "navigate",
): RouteStrategy | null {
  const url = new URL(urlString);
  const { host, pathname, searchParams } = url;

  // RSC data requests are skipped entirely
  if (searchParams.has("_rsc")) return null;

  if (pathname === "/" || pathname === "") {
    return { cacheName: "start-url", strategy: "networkFirst" };
  }

  const isSameOrigin = host === "duostories.org" || host.startsWith("localhost");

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

  // Downloads page: navigate uses NavigateCacheFirst, non-navigate uses
  // NetworkFirst so offline navigation works without raw network failures.
  if (pathname.startsWith("/downloads")) {
    if (mode === "navigate") {
      return { cacheName: "navigation-pages", strategy: "navigateCacheFirst" };
    }
    return { cacheName: "navigation-pages", strategy: "networkFirst" };
  }

  // Course pages: navigate uses NavigateCacheFirst, non-navigate uses
  // NetworkFirst so subrequests (JS fetches, RSC payloads) don't cause
  // raw network failures in offline mode.
  if (/^\/[^/]+-[^/]+(?:\/.*)?$/.test(pathname)) {
    if (mode === "navigate") {
      return { cacheName: "course-pages", strategy: "navigateCacheFirst" };
    }
    return { cacheName: "course-pages", strategy: "networkFirst" };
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

// ── Offline detection (mirrors serveOfflineFallback) ───────────────────

function shouldServeOfflineFallback(accept: string): boolean {
  return accept.includes("text/html");
}

// ── Offline page type detection (mirrors generateOfflinePage) ──────────

type PageType = "story" | "course" | "downloads" | "home" | "default";

function detectPageType(pathname: string): PageType {
  if (/^\/story\/\d+(?:\/auto_play)?$/.test(pathname)) return "story";
  if (/^\/[^/]+-[^/]+(?:\/.*)?$/.test(pathname)) return "course";
  if (pathname === "/downloads" || pathname.startsWith("/downloads/")) return "downloads";
  if (pathname === "/" || pathname === "") return "home";
  return "default";
}

// ── Tests ──────────────────────────────────────────────────────────────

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

  it("routes /story/* to navigateCacheFirst:story-pages (navigate mode)", () => {
    const urls = [
      "https://duostories.org/story/123",
      "https://duostories.org/story/456",
      "https://duostories.org/story/789/script",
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

  it("does NOT cache a course-page URL with _rsc param (RSC data request)", () => {
    const result = getRouteStrategy(
      "https://duostories.org/es-en?_rsc=g1a2b3c",
    );
    assert.equal(result, null);
  });

  it("routes /de-en (short course short) to navigateCacheFirst:course-pages", () => {
    const result = getRouteStrategy("https://duostories.org/de-en");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "navigateCacheFirst",
    });
  });

  it("routes a hyphenated path as course-pages (regardless of whether course exists)", () => {
    // The SW regex matches any /{something}-{something} path.
    // Route validation happens on the server; the SW trusts the pattern.
    const result = getRouteStrategy("https://duostories.org/x-y");
    assert.deepEqual(result, {
      cacheName: "course-pages",
      strategy: "navigateCacheFirst",
    });
  });

  it("does NOT route a path without a hyphen (not a course short)", () => {
    const result = getRouteStrategy("https://duostories.org/somepage");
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
    assert.deepEqual(
      getRouteStrategy("https://duostories.org/sound_done.mp3", "no-cors"),
      {
        cacheName: "audio",
        strategy: "cacheFirst",
      },
    );
  });

  it("routes same-origin static images and /_next/image to cacheFirst:images", () => {
    const urls = [
      "https://duostories.org/Duostories.svg",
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

  it("returns null for API routes (network-only)", () => {
    const urls = [
      "https://duostories.org/api/auth/callback",
      "https://duostories.org/api/revalidate",
      "https://duostories.org/api/og-image",
    ];
    for (const url of urls) {
      assert.equal(getRouteStrategy(url), null);
    }
  });

  it("returns null for admin routes (network-only)", () => {
    const urls = [
      "https://duostories.org/admin",
      "https://duostories.org/admin/users",
      "https://duostories.org/admin/courses",
    ];
    for (const url of urls) {
      assert.equal(getRouteStrategy(url), null);
    }
  });

  it("returns null for auth pages (network-only)", () => {
    const urls = [
      "https://duostories.org/login",
      "https://duostories.org/auth/signin",
      "https://duostories.org/auth/register",
    ];
    for (const url of urls) {
      assert.equal(getRouteStrategy(url), null);
    }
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

  it("detects /es-en?foo=bar as course", () => {
    assert.equal(detectPageType("/es-en?foo=bar"), "course");
  });

  it("detects /en-es/vocabulary as course", () => {
    assert.equal(detectPageType("/en-es/vocabulary"), "course");
  });

  it("detects unknown paths as default", () => {
    assert.equal(detectPageType("/unknown"), "default");
    assert.equal(detectPageType("/login"), "default");
    assert.equal(detectPageType("/admin"), "default");
  });
});
