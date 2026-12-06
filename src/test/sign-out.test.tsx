import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSignOut } from "@/hooks/use-sign-out";

const mocks = vi.hoisted(() => ({
  cancelQueries: vi.fn(),
  clear: vi.fn(),
  signOut: vi.fn(),
  navigate: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => mocks }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/lib/supabase", () => ({ supabase: { auth: { signOut: mocks.signOut } } }));
vi.mock("sonner", () => ({ toast: { error: mocks.error } }));

describe("Shared secure sign-out", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cancelQueries.mockResolvedValue(undefined);
    mocks.signOut.mockResolvedValue({ error: null });
  });

  it("clears private queries before global sign-out and returns to login", async () => {
    const { result } = renderHook(() => useSignOut());
    await act(() => result.current.signOut());
    expect(mocks.cancelQueries).toHaveBeenCalledOnce();
    expect(mocks.clear).toHaveBeenCalledOnce();
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(mocks.clear.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.signOut.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/login", replace: true });
  });

  it("keeps the user on the current page and allows retry when sign-out fails", async () => {
    mocks.signOut.mockResolvedValue({ error: { message: "Network unavailable" } });
    const { result } = renderHook(() => useSignOut());
    await act(() => result.current.signOut());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledWith("Network unavailable");
    expect(result.current.signingOut).toBe(false);
  });
});
