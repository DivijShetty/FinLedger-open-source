import { useEffect, useState } from "react";
import { WifiOff } from "lucide-react";
import { toast } from "sonner";
import { initInstallPrompt } from "@/lib/pwa";

/**
 * Registers the static-asset service worker in production builds, offers a
 * reload when a new version is waiting, and shows an offline notice. Financial
 * data is never cached by the worker (see public/sw.js).
 */
export function PwaManager() {
  // Render as online until mounted: the Cloudflare Workers runtime defines
  // `navigator` without `onLine`, so reading it during render would server-
  // render the offline banner and break hydration on every page load.
  const [online, setOnline] = useState(true);

  useEffect(() => {
    initInstallPrompt();
    setOnline(navigator.onLine);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

    let reloading = false;
    let offered = false;
    const onControllerChange = () => {
      if (reloading) window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

    const offerUpdate = (registration: ServiceWorkerRegistration) => {
      if (offered) return;
      offered = true;
      toast("A new version is ready", {
        description: "Reload to use the latest FinLedger build.",
        duration: Infinity,
        action: {
          label: "Reload",
          onClick: () => {
            reloading = true;
            registration.waiting?.postMessage("SKIP_WAITING");
          },
        },
      });
    };

    const register = () => {
      navigator.serviceWorker
        .register("/sw.js")
        .then((registration) => {
          if (registration.waiting && navigator.serviceWorker.controller) {
            offerUpdate(registration);
          }
          registration.addEventListener("updatefound", () => {
            const installing = registration.installing;
            installing?.addEventListener("statechange", () => {
              if (installing.state === "installed" && navigator.serviceWorker.controller) {
                offerUpdate(registration);
              }
            });
          });
        })
        .catch(() => {
          // A failed registration leaves the app fully online-capable.
        });
    };

    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });

    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  if (online) return null;
  return (
    <div
      role="status"
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 shadow-lg md:bottom-4 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
    >
      <WifiOff className="size-4" aria-hidden="true" />
      You're offline. Recording and syncing are unavailable until you reconnect.
    </div>
  );
}
