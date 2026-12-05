import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { brokeredPreviewStorage } from "@/integrations/supabase/previewAuthStorage";

/**
 * Portable Supabase configuration.
 *
 * Values are public by design (URL + publishable key) and are injected at build
 * time from VITE_* variables, so the same source runs against any deployment
 * without code changes. See .env.example and docs/self-hosting.md.
 */
export type SupabaseEnv = Record<string, string | undefined>;

const REQUIRED = ["VITE_SUPABASE_URL", "VITE_SUPABASE_PUBLISHABLE_KEY"] as const;

function isServiceRoleJwt(key: string): boolean {
  if (!key.startsWith("eyJ")) return false;
  try {
    const payload = key.split(".")[1]?.replace(/-/g, "+").replace(/_/g, "/");
    if (!payload) return false;
    const claims = JSON.parse(atob(payload)) as { role?: unknown };
    return claims.role === "service_role";
  } catch {
    return false;
  }
}

export function resolveSupabaseConfig(env: SupabaseEnv): {
  url: string;
  publishableKey: string;
} {
  const missing = REQUIRED.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `FinLedger is not configured: missing ${missing.join(", ")}. ` +
        "Copy .env.example to .env and set your Supabase URL and publishable key " +
        "(see docs/self-hosting.md).",
    );
  }

  const url = env["VITE_SUPABASE_URL"]!.trim();
  const publishableKey = env["VITE_SUPABASE_PUBLISHABLE_KEY"]!.trim();

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`VITE_SUPABASE_URL is not a valid URL: ${url}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`VITE_SUPABASE_URL must be an http(s) URL, got: ${url}`);
  }

  if (publishableKey.startsWith("sb_secret_") || isServiceRoleJwt(publishableKey)) {
    throw new Error(
      "VITE_SUPABASE_PUBLISHABLE_KEY is a privileged server key. " +
        "Use the project's publishable (anon) key; service-role keys must never reach browser code.",
    );
  }

  return { url, publishableKey };
}

const { url, publishableKey } = resolveSupabaseConfig(import.meta.env as SupabaseEnv);

export const supabase = createClient<Database>(url, publishableKey, {
  auth: {
    storage: brokeredPreviewStorage(),
    persistSession: true,
    autoRefreshToken: true,
  },
});
