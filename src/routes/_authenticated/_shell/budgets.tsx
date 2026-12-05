import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_shell/budgets")({
  beforeLoad: () => {
    throw redirect({ to: "/planning", search: { tab: "budgets" }, replace: true });
  },
});
