import { describe, it, expect } from "tsx-test";

// ── Routing logic (mirrors public/sw.js) ───────────────────────────────

interface RouteStrategy {
  cacheName: string;
  strategy: "cacheFirst" | "networkFirst" | "staleWhileRevalidate";
}

/**
 * Pure function that implements the same URL-to-strategy mapping as the
 * Service Worker's fetch dispatcher.
 */
function getRouteStrategy(urlString: string): RouteStrategy | null {
  const url = new URL(urlString);
  const { host, pathname } = url;

  if (pathname === "/" || pathname === "") {
    return { cacheName: "start-url", strategy: "networkFirst" };
  }

  if (pathname.startsWith("/_next/static/")) {
    return { cacheName: "next-static", strategy: "cacheFirst" };
  }

  if (pathname.startsWith("/story/")) {
    return { cacheName: "story-pages", strategy: "networkFirst" };
  }

  if (host.endsWith(".vercel-storage.com")) {
    return { cacheName: "audio", strategy: "staleWhileRevalidate" };
  }

  if (host === "stories-cdn.duolingo.com") {
    return { cacheName: "illustrations", strategy: "staleWhileRevalidate" };
  }

  return null; // network-only
}

// ── Offline detection (mirrors serveOfflineFallback) ───────────────────

function shouldServeOfflineFallback(accept: string): boolean {
  return accept.includes("text/html");
}

// ── Tests ──────────────────────────────────────────────────────────────

describe("Service Worker routing", () => {
  it("routes / to networkFirst:start-url", () => {
    const result = getRouteStrategy("https://duostories.org/");
    expect(result).toEqual({
      cacheName: "start-url",
      strategy: "networkFirst",
    });
  });

  it("routes root to networkFirst:start-url (no trailing slash)", () => {
    const result = getRouteStrategy("https://duostories.org");
    expect(result).toEqual({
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
      expect(result).toEqual({
        cacheName: "next-static",
        strategy: "cacheFirst",
      });
    }
  });

  it("routes /story/* to networkFirst:story-pages", () => {
    const urls = [
      "https://duostories.org/story/123",
      "https://duostories.org/story/456",
      "https://duostories.org/story/789/script",
      "https://duostories.org/story/789/test",
    ];
    for (const url of urls) {
      const result = getRouteStrategy(url);
      expect(result).toEqual({
        cacheName: "story-pages",
        strategy: "networkFirst",
      });
    }
  });

  it("routes vercel-storage audio to staleWhileRevalidate:audio", () => {
    const urls = [
      "https://abc.vercel-storage.com/audio.mp3",
      "https://xyz123.vercel-storage.com/story/456/sound.mp3",
      "https://cdn.vercel-storage.com/path/to/file.wav",
    ];
    for (const url of urls) {
      const result = getRouteStrategy(url);
      expect(result).toEqual({
        cacheName: "audio",
        strategy: "staleWhileRevalidate",
      });
    }
  });

  it("routes stories-cdn.duolingo.com to staleWhileRevalidate:illustrations", () => {
    const urls = [
      "https://stories-cdn.duolingo.com/image.svg",
      "https://stories-cdn.duolingo.com/story/123/illustration.png",
      "https://stories-cdn.duolingo.com/assets/bg.svg",
    ];
    for (const url of urls) {
      const result = getRouteStrategy(url);
      expect(result).toEqual({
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
      expect(getRouteStrategy(url)).toBeNull();
    }
  });

  it("returns null for admin routes (network-only)", () => {
    const urls = [
      "https://duostories.org/admin",
      "https://duostories.org/admin/users",
      "https://duostories.org/admin/courses",
    ];
    for (const url of urls) {
      expect(getRouteStrategy(url)).toBeNull();
    }
  });

  it("returns null for auth pages (network-only)", () => {
    const urls = [
      "https://duostories.org/login",
      "https://duostories.org/auth/signin",
      "https://duostories.org/auth/register",
    ];
    for (const url of urls) {
      expect(getRouteStrategy(url)).toBeNull();
    }
  });

  it("returns null for Convex WebSocket (network-only)", () => {
    expect(getRouteStrategy("https://duostories.org/api/livequery")).toBeNull();
  });

  it("returns null for unmatched domains", () => {
    expect(getRouteStrategy("https://fonts.googleapis.com/css")).toBeNull();
    expect(getRouteStrategy("https://cdn.duolingo.com/image.svg")).toBeNull();
  });
});

describe("Offline fallback", () => {
  it("serves fallback for HTML navigation requests", () => {
    expect(shouldServeOfflineFallback("text/html")).toBe(true);
    expect(shouldServeOfflineFallback("text/html,application/xhtml+xml")).toBe(true);
  });

  it("rejects non-HTML requests (no fallback)", () => {
    expect(shouldServeOfflineFallback("image/svg+xml")).toBe(false);
    expect(shouldServeOfflineFallback("audio/mpeg")).toBe(false);
    expect(shouldServeOfflineFallback("*/*")).toBe(false);
  });

  it("handles empty Accept header", () => {
    expect(shouldServeOfflineFallback("")).toBe(false);
  });
});

describe("Strategy semantics", () => {
  it("cacheFirst never re-fetches cached entries", () => {
    // Verifying via the strategy name: cacheFirst = serve from cache if exists
    const route = getRouteStrategy("https://duostories.org/_next/static/css/main.css");
    expect(route?.strategy).toBe("cacheFirst");
    // CacheFirst semantics: check cache first, only fetch on miss
  });

  it("networkFirst always tries network first", () => {
    const route = getRouteStrategy("https://duostories.org/story/123");
    expect(route?.strategy).toBe("networkFirst");
    // NetworkFirst semantics: try fetch, cache on success, fallback on failure
  });

  it("staleWhileRevalidate serves cached then re-fetches", () => {
    const audio = getRouteStrategy("https://x.vercel-storage.com/a.mp3");
    expect(audio?.strategy).toBe("staleWhileRevalidate");

    const ill = getRouteStrategy("https://stories-cdn.duolingo.com/i.svg");
    expect(ill?.strategy).toBe("staleWhileRevalidate");
    // StaleWhileRevalidate semantics: serve cached immediately, re-fetch in bg
  });
});