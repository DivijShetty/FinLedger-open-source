import { createFileRoute, stripSearchParams, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { ACCESS_REASONS, type AccessReason } from "@/lib/access";
import { Button } from "@/components/ui/button";

type RestrictedSearch = { reason?: AccessReason | undefined };

const COPY: Record<AccessReason, { title: string; body: string }> = {
  disabled: {
    title: "Your account is disabled",
    body: "This FinLedger account has been disabled by the administrator. If you think this is a mistake, contact the owner.",
  },
  invite_required: {
    title: "Invitation required",
    body: "FinLedger is currently open to invited accounts only. Ask the owner to invite this Google address, then sign in again.",
  },
  registration_closed: {
    title: "Registration is closed",
    body: "This FinLedger is limited to its existing members and isn't accepting new accounts.",
  },
};

export const Route = createFileRoute("/restricted")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): RestrictedSearch => {
    const reason = search["reason"];
    return ACCESS_REASONS.includes(reason as AccessReason)
      ? { reason: reason as AccessReason }
      : {};
  },
  search: {
    middlewares: [stripSearchParams<RestrictedSearch>({ reason: undefined })],
  },
  head: () => ({
    meta: [
      { title: "Access restricted · FinLedger" },
      { name: "description", content: "Access to this FinLedger is restricted." },
      { property: "og:title", content: "Access restricted · FinLedger" },
      { property: "og:description", content: "Access to this FinLedger is restricted." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Restricted,
});

function Restricted() {
  const { reason } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  async function signOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    navigate({ to: "/login", replace: true });
  }
  const copy = reason
    ? COPY[reason]
    : {
        title: "This FinLedger is private",
        body: "The Google account you signed in with isn't allowed to use this app.",
      };
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-sm text-center">
        <h1 className="text-xl font-semibold">{copy.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{copy.body}</p>
        <Button className="mt-6" onClick={signOut}>
          Sign out
        </Button>
      </div>
    </main>
  );
}
