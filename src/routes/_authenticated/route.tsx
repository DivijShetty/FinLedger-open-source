import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { supabase } from "@/lib/supabase";
import { profileQuery } from "@/lib/queries";
import { accessReason, fetchAccessState } from "@/lib/access";

// Client-only gate: the Supabase session lives in browser storage.
export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  // Every authenticated page is private. Robots directives are not authorization:
  // the DB enforces access, this only keeps private screens out of search indexes.
  head: () => ({
    meta: [{ name: "robots", content: "noindex, nofollow" }],
  }),
  beforeLoad: async ({ context, location }) => {
    // Local read: the session is validated server-side below and by the DB on every request.
    const { data: session } = await supabase.auth.getSession();
    const sessionUser = session.session?.user;
    if (!sessionUser) throw redirect({ to: "/login" });
    // Cache the fail-closed gate briefly so sibling-page navigation does not repeat the
    // auth round trip. The DB still enforces membership on every query.
    const gate = await context.queryClient.fetchQuery({
      queryKey: ["access-gate", sessionUser.id],
      queryFn: async () => {
        const { data } = await supabase.auth.getUser();
        if (!data.user) return { user: null, allowed: false, failed: false };
        const { data: allowed, error } = await supabase.rpc("ensure_profile");
        return {
          user: { id: data.user.id, email: data.user.email ?? "" },
          allowed: !error && Boolean(allowed),
          failed: Boolean(error),
        };
      },
      staleTime: 30_000,
    });
    if (!gate.user) throw redirect({ to: "/login" });
    if (!gate.allowed) {
      const state = gate.failed ? null : await fetchAccessState();
      throw redirect({ to: "/restricted", search: { reason: accessReason(state) } });
    }
    const profile = await context.queryClient.fetchQuery({
      ...profileQuery(sessionUser.id),
      staleTime: 30_000,
    });
    if (!profile) throw redirect({ to: "/restricted" });
    const onboarding = location.pathname === "/onboarding";
    if (!profile.onboarding_completed_at && !onboarding) throw redirect({ to: "/onboarding" });
    if (profile.onboarding_completed_at && onboarding) throw redirect({ to: "/dashboard" });
    return { user: gate.user };
  },
  component: () => <Outlet />,
});
