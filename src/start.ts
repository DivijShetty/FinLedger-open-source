import { createStart, createCsrfMiddleware, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";
import { SITE_URL } from "./lib/seo";

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// Start installs this automatically when src/start.ts is absent; defining the
// file opts out, so re-add it explicitly to keep server functions protected
// from cross-site requests.
const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

// Search engines must index production only. With VITE_SITE_URL configured, any
// other host is a preview and gets noindex; without it, local development and
// known preview-hosting zones are excluded. Setting VITE_SITE_URL to the
// production origin is the reliable way to mark the one host that may be indexed.
const PREVIEW_HOST_ZONES = [
  "lovable.app",
  "lovableproject.com",
  "lovableproject-dev.com",
  "gpt-eng.com",
  "gptengineer.run",
];

function isNonProductionHost(request: Request): boolean {
  let host: string;
  try {
    host = new URL(request.url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".localhost")
  ) {
    return true;
  }
  if (SITE_URL) {
    try {
      return new URL(SITE_URL).hostname.toLowerCase() !== host;
    } catch {
      return false;
    }
  }
  return (
    host.includes("preview") ||
    PREVIEW_HOST_ZONES.some((zone) => host === zone || host.endsWith(`.${zone}`))
  );
}

const indexingGuardMiddleware = createMiddleware().server(async ({ next, request }) => {
  const result = await next();
  if (isNonProductionHost(request)) {
    const response = result instanceof Response ? result : result.response;
    response.headers.set("x-robots-tag", "noindex");
  }
  return result;
});

// requestMiddleware runs on every request; functionMiddleware only on server functions, where
// client sendContext is unvalidated input. Append to these arrays, never replace them.
// Enabling Lovable Cloud adds functionMiddleware: [attachSupabaseAuth], the bearer token that
// requireSupabaseAuth server functions need. Add it by hand only if Lovable Cloud or a
// user-managed Supabase project is connected, no middleware here sets Authorization, and the
// project did not intentionally replace it.
export const startInstance = createStart(() => ({
  requestMiddleware: [errorMiddleware, csrfMiddleware, indexingGuardMiddleware],
}));
