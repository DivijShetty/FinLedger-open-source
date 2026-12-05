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
    const { data } = await supabase.auth.getUser();
    const user = data.user;
    if (!user) throw redirect({ to: "/login" });
    // Server decides access from the active membership (fail-closed).
    const { data: allowed, error } = await supabase.rpc("ensure_profile");
    if (error || !allowed) {
      const state = error ? null : await fetchAccessState();
      throw redirect({ to: "/restricted", search: { reason: accessReason(state) } });
    }
    const profile = await context.queryClient.fetchQuery({
      ...profileQuery(user.id),
      staleTime: 30_000,
    });
    if (!profile) throw redirect({ to: "/restricted" });
    const onboarding = location.pathname === "/onboarding";
    if (!profile.onboarding_completed_at && !onboarding) throw redirect({ to: "/onboarding" });
    if (profile.onboarding_completed_at && onboarding) throw redirect({ to: "/dashboard" });
    return { user: { id: user.id, email: user.email ?? "" } };
  },
  component: () => <Outlet />,
});
