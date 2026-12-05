import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_shell/investments")({
  beforeLoad: () => {
    throw redirect({ to: "/planning", search: { tab: "investments" }, replace: true });
  },
});
