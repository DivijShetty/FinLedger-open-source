import { createFileRoute, redirect } from "@tanstack/react-router";
import { supabase } from "@/lib/supabase";

// Session lives in browser storage, so this redirect runs client-side only.
export const Route = createFileRoute("/")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "FinLedger — Personal Finance Manager" },
      { name: "description", content: "Open-source personal finance management application." },
      { property: "og:title", content: "FinLedger — Personal Finance Manager" },
      {
        property: "og:description",
        content: "Open-source personal finance management application.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  }),
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    throw redirect({ to: data.session ? "/dashboard" : "/login" });
  },
});
