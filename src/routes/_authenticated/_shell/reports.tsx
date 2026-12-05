import { createFileRoute, redirect } from "@tanstack/react-router";

// Kept for existing bookmarks and external links; /analytics is canonical.
export const Route = createFileRoute("/_authenticated/_shell/reports")({
  beforeLoad: () => {
    throw redirect({ to: "/analytics", replace: true });
  },
});
