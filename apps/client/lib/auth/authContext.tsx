"use client";

/**
 * @file authContext.tsx
 * @description React context providing authentication state derived from the backend session
 *              (cookie-based). Exposes the current user and the logout and MFA-completion
 *              handlers, and renews the session while a user is signed in.
 * @component AuthProvider
 * @layer infrastructure
 */

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { authApi, type CompleteMfaLoginParams, type User } from "./authApi";

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  /** Complete a login that answered with an MFA challenge by submitting the code. */
  completeMfaLogin: (params: CompleteMfaLoginParams) => Promise<void>;
  logout: () => Promise<void>;
  error: string | null;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * Provides the signed-in customer to its children: it reads the session on mount, renews it every
 * twelve minutes while a user is signed in, and signs out when a renewal fails.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const queryClient = useQueryClient();

  const logout = useCallback(async () => {
    try {
      await authApi.logout();
    } catch {
      // Logout API call failed — still clear client state
    } finally {
      // Clear client-side state only -- cookies are cleared by the proxy. The answers kept in
      // memory outlive the navigation, and who signs in next in this tab must read none of them.
      setUser(null);
      queryClient.clear();
      router.push("/login");
    }
  }, [router, queryClient]);

  const refreshSession = useCallback(async () => {
    try {
      await authApi.refreshToken();
      // Session cookie is updated by the proxy -- no client-side token storage
    } catch {
      // Refresh failed — session is expired, force logout
      await logout();
    }
  }, [logout]);

  const checkAuth = useCallback(async () => {
    try {
      // Ask the proxy to verify the session cookie with the backend
      const userData = await authApi.getCurrentUser();
      setUser(userData);
    } catch {
      // No valid session -- user is not authenticated
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Check for existing session on mount
  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  // Periodically refresh the session to keep the access token alive.
  // The access token TTL is typically 15 minutes; refresh every 12 minutes.
  useEffect(() => {
    if (!user) return;

    const REFRESH_INTERVAL = 12 * 60 * 1000; // 12 minutes

    const interval = setInterval(() => {
      refreshSession();
    }, REFRESH_INTERVAL);

    return () => clearInterval(interval);
  }, [user, refreshSession]);

  const completeMfaLogin = useCallback(
    async (params: CompleteMfaLoginParams): Promise<void> => {
      try {
        setError(null);
        setIsLoading(true);

        const response = await authApi.completeMfaLogin(params);

        // Step 2 succeeded — the proxy set the session cookie. Populate context.
        setUser(response.user);
        router.push("/dashboard");
      } catch (mfaError: unknown) {
        setError(mfaError instanceof Error ? mfaError.message : "MFA verification failed");
        throw mfaError;
      } finally {
        setIsLoading(false);
      }
    },
    [router]
  );

  const value: AuthContextType = useMemo(
    () => ({
      user,
      isLoading,
      isAuthenticated: !!user,
      completeMfaLogin,
      logout,
      error,
    }),
    [user, isLoading, completeMfaLogin, logout, error]
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

/**
 * @hook useAuth
 * @description Reads the customer's auth context. Throws when called outside an `AuthProvider`.
 * @returns The user, the loading and error state, and the logout and MFA-completion handlers
 */
export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
