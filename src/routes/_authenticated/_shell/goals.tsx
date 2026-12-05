import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_shell/goals")({
  beforeLoad: () => {
    throw redirect({ to: "/planning", search: { tab: "goals" }, replace: true });
  },
});
