import { supabase } from "@/lib/supabase";

export const ACCESS_REASONS = ["disabled", "invite_required", "registration_closed"] as const;
export type AccessReason = (typeof ACCESS_REASONS)[number];

export type AccessState =
  "active" | AccessReason | "unconfirmed" | "unauthenticated" | "registration_open";

export async function fetchAccessState(): Promise<AccessState | null> {
  const { data, error } = await supabase.rpc("access_state");
  if (error || typeof data !== "string") return null;
  return data as AccessState;
}

export function accessReason(state: AccessState | null): AccessReason {
  if (state === "disabled" || state === "invite_required") return state;
  return "registration_closed";
}
