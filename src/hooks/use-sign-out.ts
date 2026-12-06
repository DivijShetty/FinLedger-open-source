import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";

// Shared unchanged Settings behavior: cancel and clear private queries before global logout.
export function useSignOut() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    await qc.cancelQueries();
    qc.clear();
    const { error } = await supabase.auth.signOut({ scope: "global" });
    if (error) {
      toast.error(error.message || "Couldn't sign out. Try again.");
      setSigningOut(false);
      return;
    }
    navigate({ to: "/login", replace: true });
  }

  return { signOut, signingOut };
}
