import { createFileRoute } from "@tanstack/react-router";
import { requestOrigin } from "@/lib/seo";

// Robots exclusion is not an authorization mechanism: PostgreSQL RLS and
// private.is_allowed() enforce access. This only keeps private application
// screens and the sign-in page out of search indexes.
const PRIVATE_PATHS = [
  "/login",
  "/onboarding",
  "/dashboard",
  "/accounts",
  "/transactions",
  "/categories",
  "/settings",
  "/recurring",
  "/planning",
  "/budgets",
  "/loans",
  "/investments",
  "/goals",
  "/reports",
  "/analytics",
  "/data",
  "/restricted",
];

export const Route = createFileRoute("/robots.txt")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const body = [
          "User-agent: *",
          "Allow: /",
          ...PRIVATE_PATHS.map((path) => `Disallow: ${path}`),
          `Sitemap: ${requestOrigin(request)}/sitemap.xml`,
          "",
        ].join("\n");
        return new Response(body, {
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      },
    },
  },
});
