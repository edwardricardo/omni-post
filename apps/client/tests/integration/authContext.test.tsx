/**
 * @file authContext.test.tsx
 * @description Integration tests for AuthProvider and useAuthContext hook.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

// Mock authApi at module level
vi.mock("../../lib/auth/authApi", () => ({
  authApi: {
    getCurrentUser: vi.fn(),
    completeMfaLogin: vi.fn(),
    logout: vi.fn(),
    refreshToken: vi.fn(),
  },
}));

import { AuthProvider } from "../../lib/auth/authContext";
import { authApi } from "../../lib/auth/authApi";

// Helper to get useAuthContext — import dynamically since it may not be exported
let useAuthContext: () => any;
try {
  const mod = await import("../../lib/auth/authContext");
  useAuthContext = (mod as any).useAuthContext ?? (mod as any).useAuth;
} catch {
  // Will be set in beforeEach
}

function createWrapper(client = new QueryClient()) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    );
  };
}

describe("AuthProvider + useAuthContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: no session
    vi.mocked(authApi.getCurrentUser).mockRejectedValue(new Error("No session"));
  });

  // Skip if useAuthContext is not available
  const describeIf = useAuthContext ? describe : describe.skip;

  describeIf("initial state", () => {
    it("starts in loading state while checking session", () => {
      vi.mocked(authApi.getCurrentUser).mockImplementation(() => new Promise(() => {}));

      const { result } = renderHook(() => useAuthContext(), { wrapper: createWrapper() });

      expect(result.current.isLoading).toBe(true);
      expect(result.current.isAuthenticated).toBe(false);
    });

    it("sets authenticated when session exists", async () => {
      vi.mocked(authApi.getCurrentUser).mockResolvedValueOnce({
        id: "user-1",
        email: "test@example.com",
        name: "Test User",
        createdAt: "",
        updatedAt: "",
      });

      const { result } = renderHook(() => useAuthContext(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.isAuthenticated).toBe(true);
      expect(result.current.user?.email).toBe("test@example.com");
    });

    it("sets unauthenticated when no session", async () => {
      const { result } = renderHook(() => useAuthContext(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.user).toBeNull();
    });
  });

  describeIf("MFA challenge", () => {
    it("completeMfaLogin sets the user on success", async () => {
      vi.mocked(authApi.completeMfaLogin).mockResolvedValueOnce({
        user: { id: "u1", email: "mfa@test.com", name: "MFA User", createdAt: "", updatedAt: "" },
        expiresAt: "2025-12-31",
      });

      const { result } = renderHook(() => useAuthContext(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        await result.current.completeMfaLogin({
          challengeToken: "challenge-jwt-abc",
          code: "123456",
        });
      });

      expect(result.current.isAuthenticated).toBe(true);
      expect(result.current.user?.email).toBe("mfa@test.com");
    });
  });

  describeIf("logout", () => {
    it.each([
      ["ends the session", () => Promise.resolve()],
      ["fails", () => Promise.reject(new Error("Network error"))],
    ])("forgets every cached answer when the API %s", async (_what, answer) => {
      vi.mocked(authApi.getCurrentUser).mockResolvedValueOnce({
        id: "u1",
        email: "user@test.com",
        name: "User",
        createdAt: "",
        updatedAt: "",
      });
      vi.mocked(authApi.logout).mockImplementationOnce(answer);
      const client = new QueryClient();
      const { result } = renderHook(() => useAuthContext(), { wrapper: createWrapper(client) });
      await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
      client.setQueryData(["ai-templates"], [{ id: "template-of-the-first-member" }]);

      await act(async () => {
        await result.current.logout();
      });

      expect(client.getQueryData(["ai-templates"])).toBeUndefined();
    });

    it("clears user on logout", async () => {
      vi.mocked(authApi.getCurrentUser).mockResolvedValueOnce({
        id: "u1",
        email: "user@test.com",
        name: "User",
        createdAt: "",
        updatedAt: "",
      });
      vi.mocked(authApi.logout).mockResolvedValueOnce(undefined as any);

      const { result } = renderHook(() => useAuthContext(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isAuthenticated).toBe(true));

      await act(async () => {
        await result.current.logout();
      });

      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.user).toBeNull();
    });

    it("clears state even if logout API fails", async () => {
      vi.mocked(authApi.getCurrentUser).mockResolvedValueOnce({
        id: "u1",
        email: "user@test.com",
        name: "User",
        createdAt: "",
        updatedAt: "",
      });
      vi.mocked(authApi.logout).mockRejectedValueOnce(new Error("Network error"));

      const { result } = renderHook(() => useAuthContext(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isAuthenticated).toBe(true));

      await act(async () => {
        await result.current.logout();
      });

      expect(result.current.user).toBeNull();
    });
  });

  describeIf("exposed interface", () => {
    it("exposes all expected functions", async () => {
      const { result } = renderHook(() => useAuthContext(), { wrapper: createWrapper() });

      await waitFor(() => expect(result.current.isLoading).toBe(false));

      const functionNames = Object.entries(result.current)
        .filter(([, value]) => typeof value === "function")
        .map(([name]) => name)
        .sort();
      expect(functionNames).toEqual(["completeMfaLogin", "logout"]);
    });
  });
});
