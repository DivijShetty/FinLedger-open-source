import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/_shell/recurring")({
  beforeLoad: () => {
    throw redirect({
      to: "/transactions",
      search: {
        page: 1,
        sort: "recent",
        tab: "rules",
        q: "",
        from: "",
        to: "",
        account: "",
        category: "",
        type: "",
        txn: "",
      },
    });
  },
});
