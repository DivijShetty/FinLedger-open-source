import { describe, expect, it } from "vitest";

import { resolveSupabaseConfig } from "@/lib/supabase";

const valid = {
  VITE_SUPABASE_URL: "https://example.supabase.co",
  VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_abc123",
};

describe("resolveSupabaseConfig", () => {
  it("accepts a valid public configuration", () => {
    expect(resolveSupabaseConfig(valid)).toEqual({
      url: valid.VITE_SUPABASE_URL,
      publishableKey: valid.VITE_SUPABASE_PUBLISHABLE_KEY,
    });
  });

  it("names every missing required variable", () => {
    expect(() => resolveSupabaseConfig({})).toThrow(
      /VITE_SUPABASE_URL.*VITE_SUPABASE_PUBLISHABLE_KEY/,
    );
    expect(() => resolveSupabaseConfig({ VITE_SUPABASE_URL: "  " })).toThrow(/VITE_SUPABASE_URL/);
  });

  it("rejects malformed or non-http URLs", () => {
    expect(() => resolveSupabaseConfig({ ...valid, VITE_SUPABASE_URL: "not a url" })).toThrow(
      /not a valid URL/,
    );
    expect(() =>
      resolveSupabaseConfig({ ...valid, VITE_SUPABASE_URL: "ftp://example.test" }),
    ).toThrow(/http\(s\) URL/);
  });

  it("refuses privileged server keys in the browser bundle", () => {
    expect(() =>
      resolveSupabaseConfig({ ...valid, VITE_SUPABASE_PUBLISHABLE_KEY: "sb_secret_x" }),
    ).toThrow(/privileged server key/);
    const payload = btoa(JSON.stringify({ role: "service_role" })).replace(/=+$/, "");
    expect(() =>
      resolveSupabaseConfig({
        ...valid,
        VITE_SUPABASE_PUBLISHABLE_KEY: `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`,
      }),
    ).toThrow(/privileged server key/);
  });

  it("does not mistake an anon JWT for a privileged key", () => {
    const payload = btoa(JSON.stringify({ role: "anon" })).replace(/=+$/, "");
    const key = `eyJhbGciOiJIUzI1NiJ9.${payload}.sig`;
    expect(
      resolveSupabaseConfig({ ...valid, VITE_SUPABASE_PUBLISHABLE_KEY: key }).publishableKey,
    ).toBe(key);
  });
});
