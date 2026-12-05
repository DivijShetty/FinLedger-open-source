import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_shell/loans")({
  beforeLoad: () => {
    throw redirect({ to: "/planning", search: { tab: "loans" }, replace: true });
  },
});
