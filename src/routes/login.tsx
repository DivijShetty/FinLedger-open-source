import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { Landmark, ShieldCheck } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// Email/password sign-in exists only in the development server and only when
// it talks to a loopback Supabase stack. Production builds replace
// import.meta.env.DEV with false, so this is removed from the shipped bundle.
const localDevAuth =
  import.meta.env.DEV &&
  /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(import.meta.env["VITE_SUPABASE_URL"] ?? "");

export const Route = createFileRoute("/login")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Sign in · FinLedger" },
      { name: "description", content: "Sign in to manage your private ledger." },
      { property: "og:title", content: "Sign in · FinLedger" },
      { property: "og:description", content: "Sign in to manage your private ledger." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  }),
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (data.session) throw redirect({ to: "/dashboard" });
  },
  component: LoginPage,
});

function readOAuthError(): string | null {
  const params = new URLSearchParams(
    window.location.search + "&" + window.location.hash.replace(/^#/, ""),
  );
  return params.get("error_description");
}

function LoginPage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() => readOAuthError());
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  async function signIn() {
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin + "/login" },
    });
    if (err) {
      setError(
        err.message.toLowerCase().includes("provider")
          ? "Google sign-in isn't switched on yet in Supabase. Enable the Google provider, then try again."
          : err.message,
      );
      setBusy(false);
    }
  }

  async function signInLocal(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (err) {
      setError(err.message);
      setBusy(false);
      return;
    }
    window.location.assign("/dashboard");
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-8 shadow-xs">
        <div className="mb-6 flex items-center gap-2">
          <div className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Landmark className="size-5" />
          </div>
          <span className="text-lg font-semibold">FinLedger</span>
        </div>
        <h1 className="text-xl font-semibold">Sign in</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          FinLedger tracks accounts, spending, budgets, loans and investments in one private ledger.
          Google is used only to confirm who you are.
        </p>
        <Button className="mt-6 h-11 w-full" onClick={signIn} disabled={busy}>
          {busy ? "Opening Google…" : "Continue with Google"}
        </Button>
        {error && (
          <p
            role="alert"
            className="mt-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}
        {localDevAuth && (
          <div className="mt-6 border-t pt-5">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Local development
            </p>
            <form className="mt-3 space-y-3" onSubmit={signInLocal}>
              <Input
                type="email"
                required
                autoComplete="username"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Input
                type="password"
                required
                autoComplete="current-password"
                placeholder="Password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button type="submit" variant="outline" className="h-10 w-full" disabled={busy}>
                {busy ? "Signing in…" : "Sign in with email"}
              </Button>
            </form>
            <p className="mt-2 text-xs text-muted-foreground">
              Sign-in for the local database only. Not part of production builds.
            </p>
          </div>
        )}
        <p className="mt-6 flex items-start gap-2 text-xs text-muted-foreground">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          Google is used only to confirm who you are. FinLedger never reads your Gmail.
        </p>
        <p className="mt-4 text-xs text-muted-foreground">
          <Link to="/privacy" className="underline underline-offset-2">
            Privacy policy
          </Link>
          <span aria-hidden="true"> · </span>
          <Link to="/terms" className="underline underline-offset-2">
            Terms of use
          </Link>
        </p>
      </div>
    </main>
  );
}
