import { createFileRoute } from "@tanstack/react-router";
import { requestOrigin } from "@/lib/seo";

// Only genuinely public pages belong here. Login, authenticated screens and
// restricted-access pages carry noindex and must not be listed.
const PUBLIC_PATHS = ["/", "/privacy", "/terms"];

function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/g, (character) => {
    switch (character) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case "'":
        return "&apos;";
      default:
        return "&quot;";
    }
  });
}

export const Route = createFileRoute("/sitemap.xml")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const origin = requestOrigin(request);
        const urls = PUBLIC_PATHS.map(
          (path) => `  <url><loc>${escapeXml(`${origin}${path}`)}</loc></url>`,
        ).join("\n");
        const body = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
          urls,
          "</urlset>",
          "",
        ].join("\n");
        return new Response(body, {
          headers: { "content-type": "application/xml; charset=utf-8" },
        });
      },
    },
  },
});
