"use client";

import { useEffect } from "react";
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
            if (
              window.confirm(
                "A new version of Duostories is available. Refresh to update?",
              )
            ) {
              window.location.reload();
            }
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

  return null;
}