"use client";

import { useEffect, useState } from "react";
import type { Workbox } from "workbox-window";

/**
 * Client component that registers the Service Worker via workbox-window.
 * Shows a confirmation dialog when a newer version of the SW is installed,
 * so the user can refresh to pick it up.
 *
 * The SW itself (public/sw.js) is a native implementation — no Workbox
 * runtime dependency. The workbox-window package is only used on the
 * client side for ergonomic registration and lifecycle events.
 */
export function ServiceWorkerRegistration() {
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
      return;
    }

    let notified = false;

    const init = async () => {
      try {
        const { Workbox: WB } = await import("workbox-window");

        const wb: Workbox = new WB("/sw.js");

        // New SW installed (first install or update)
        wb.addEventListener("installed", (event) => {
          if (notified) return;
          notified = true;

          if (event.isUpdate) {
            setUpdateAvailable(true);
          }
        });

        // SW activated and controlling the page
        wb.addEventListener("activated", () => {
          console.info("[SW] Service worker activated");
        });

        // New SW waiting to activate (normal lifecycle state)
        wb.addEventListener("waiting", () => {
          console.info("[SW] New service worker waiting to activate");
        });

        // SW became redundant (replaced by a newer version)
        wb.addEventListener("redundant", () => {
          console.info("[SW] Service worker became redundant");
        });

        await wb.register();
      } catch (error) {
        console.error("[SW] Failed to register service worker:", error);
      }
    };

    init();
  }, []);

  if (!updateAvailable) return null;

  return (
    <div
      style={{
        position: "fixed",
        bottom: "1rem",
        right: "1rem",
        zIndex: 9999,
        background: "#1cb0f6",
        color: "#fff",
        padding: "0.75rem 1rem",
        borderRadius: "8px",
        boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
        display: "flex",
        alignItems: "center",
        gap: "0.75rem",
        fontFamily:
          "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
        fontSize: "0.875rem",
        lineHeight: 1.4,
      }}
    >
      <span>A new version is available.</span>
      <button
        onClick={() => window.location.reload()}
        style={{
          background: "#fff",
          color: "#1cb0f6",
          border: "none",
          borderRadius: "4px",
          padding: "0.3rem 0.6rem",
          cursor: "pointer",
          fontWeight: 600,
          fontSize: "0.8rem",
        }}
      >
        Refresh
      </button>
      <button
        onClick={() => setUpdateAvailable(false)}
        style={{
          background: "transparent",
          color: "#fff",
          border: "1px solid rgba(255,255,255,0.5)",
          borderRadius: "4px",
          padding: "0.3rem 0.6rem",
          cursor: "pointer",
          fontSize: "0.8rem",
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
