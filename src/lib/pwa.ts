// Install-prompt plumbing only. Registration and caching live in public/sw.js
// and are driven by PwaManager.

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
let initialized = false;

export function initInstallPrompt(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    listeners.forEach((fn) => fn());
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    listeners.forEach((fn) => fn());
  });
}

export function installAvailable(): boolean {
  return deferred !== null;
}

export function subscribeInstall(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  if (!deferred) return "unavailable";
  const event = deferred;
  deferred = null;
  listeners.forEach((fn) => fn());
  await event.prompt();
  const choice = await event.userChoice;
  return choice.outcome;
}

/** Installed/standalone display, including iOS Safari's navigator.standalone. */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const displayMode = window.matchMedia?.("(display-mode: standalone)")?.matches ?? false;
  const ios = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return displayMode || ios;
}
