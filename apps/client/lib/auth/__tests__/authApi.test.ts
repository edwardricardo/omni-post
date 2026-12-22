/**
 * @file authApi.test.ts
 * @description Mutation-killing tests for the AuthAPI class.
 * Covers completeMfaLogin, logout, refreshToken, getCurrentUser,
 * requestPasswordReset, resetPassword, verifyEmail, and error handling.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { authApi } from "../authApi";

// ============================================================================
// Mock fetch
// ============================================================================

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

function mockJsonResponse(data: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: vi.fn().mockResolvedValue(data),
    text: vi.fn().mockResolvedValue(JSON.stringify(data)),
  };
}

// ============================================================================
// completeMfaLogin
// ============================================================================

describe("authApi.completeMfaLogin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("POSTs the challenge token, code, and rememberMe to /login/mfa", async () => {
    mockFetch.mockResolvedValue(
      mockJsonResponse({ data: { user: { id: "u1" }, expiresAt: "2025-12-31" } })
    );

    await authApi.completeMfaLogin({
      challengeToken: "challenge-jwt-abc",
      code: "123456",
      rememberMe: true,
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/backend/auth/customer/login/mfa",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({
          challengeToken: "challenge-jwt-abc",
          code: "123456",
          rememberMe: true,
        }),
      })
    );
  });

  it("returns user and expiresAt on success", async () => {
    const user = {
      id: "u1",
      email: "a@b.com",
      name: "Alice",
      createdAt: "2025-01-01",
      updatedAt: "2025-01-01",
    };
    mockFetch.mockResolvedValue(mockJsonResponse({ data: { user, expiresAt: "2025-12-31" } }));

    const result = await authApi.completeMfaLogin({
      challengeToken: "challenge-jwt-abc",
      code: "123456",
    });
    expect(result).toEqual({ user, expiresAt: "2025-12-31" });
  });

  it("throws error on non-ok response", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 401,
      json: vi.fn().mockResolvedValue({ error: "Invalid MFA code." }),
    });

    await expect(
      authApi.completeMfaLogin({ challengeToken: "challenge-jwt-abc", code: "000000" })
    ).rejects.toThrow("Invalid MFA code.");
  });

  it("throws fallback error message when error json parsing fails", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
      json: vi.fn().mockRejectedValue(new Error("parse error")),
    });

    // Body-parsing failure is caught silently in `readErrorBody` and the
    // endpoint-specific fallback is used.
    await expect(
      authApi.completeMfaLogin({ challengeToken: "challenge-jwt-abc", code: "000000" })
    ).rejects.toThrow("MFA verification failed");
  });
});

// ============================================================================
// logout
// ============================================================================

describe("authApi.logout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends POST to /api/backend/auth/customer/logout", async () => {
    mockFetch.mockResolvedValue(mockJsonResponse({}));

    await authApi.logout();

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/backend/auth/customer/logout",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      })
    );
  });

  it("does not throw even if response is not ok", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 500,
    });

    // Logout should not throw — always considered successful from client perspective
    await expect(authApi.logout()).resolves.not.toThrow();
  });
});

// ============================================================================
// refreshToken
// ============================================================================

describe("authApi.refreshToken", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends POST to /api/backend/auth/customer/refresh", async () => {
    mockFetch.mockResolvedValue(mockJsonResponse({ data: { expiresAt: "2025-12-31" } }));

    await authApi.refreshToken();

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/backend/auth/customer/refresh",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      })
    );
  });

  it("returns expiresAt on success", async () => {
    mockFetch.mockResolvedValue(mockJsonResponse({ data: { expiresAt: "2025-12-31T23:59:59Z" } }));

    const result = await authApi.refreshToken();
    expect(result.expiresAt).toBe("2025-12-31T23:59:59Z");
  });

  it("handles response without data wrapper", async () => {
    mockFetch.mockResolvedValue(mockJsonResponse({ expiresAt: "2025-06-01" }));

    const result = await authApi.refreshToken();
    expect(result.expiresAt).toBe("2025-06-01");
  });

  it("throws error on non-ok response", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 401,
      json: vi.fn().mockRejectedValue(new Error("no body")),
    });

    await expect(authApi.refreshToken()).rejects.toThrow("Token refresh failed");
  });
});

// ============================================================================
// getCurrentUser
// ============================================================================

describe("authApi.getCurrentUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends GET to /api/backend/auth/customer/me", async () => {
    const user = { id: "u1", email: "a@b.com", name: "Alice", createdAt: "", updatedAt: "" };
    mockFetch.mockResolvedValue(mockJsonResponse({ ok: true, data: { user } }));

    await authApi.getCurrentUser();

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/backend/auth/customer/me",
      expect.objectContaining({
        method: "GET",
        credentials: "include",
      })
    );
  });

  it("returns user from { data: { user } } shape", async () => {
    const user = { id: "u1", email: "a@b.com", name: "Alice", createdAt: "", updatedAt: "" };
    mockFetch.mockResolvedValue(mockJsonResponse({ ok: true, data: { user } }));

    const result = await authApi.getCurrentUser();
    expect(result).toEqual(user);
  });

  it("returns user from flat { user } shape", async () => {
    const user = { id: "u2", email: "b@c.com", name: "Bob", createdAt: "", updatedAt: "" };
    mockFetch.mockResolvedValue(mockJsonResponse({ user }));

    const result = await authApi.getCurrentUser();
    expect(result).toEqual(user);
  });
});

// ============================================================================
// requestPasswordReset, resetPassword, verifyEmail
// ============================================================================

describe("authApi.requestPasswordReset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends email in request body", async () => {
    mockFetch.mockResolvedValue(mockJsonResponse({}));

    await authApi.requestPasswordReset("user@test.com");

    const body = JSON.parse(mockFetch.mock.calls[0]?.[1]?.body as string);
    expect(body.email).toBe("user@test.com");
  });

  it("throws error on failure", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({ message: "Email taken" }),
    });

    await expect(authApi.requestPasswordReset("user@test.com")).rejects.toThrow("Email taken");
  });
});

describe("authApi.resetPassword", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends token and newPassword in request body", async () => {
    mockFetch.mockResolvedValue(mockJsonResponse({}));

    await authApi.resetPassword("reset-token-123", "new-pass");

    const body = JSON.parse(mockFetch.mock.calls[0]?.[1]?.body as string);
    expect(body.token).toBe("reset-token-123");
    expect(body.newPassword).toBe("new-pass");
  });
});

describe("authApi.verifyEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends token in request body", async () => {
    mockFetch.mockResolvedValue(mockJsonResponse({}));

    await authApi.verifyEmail("verify-token-456");

    const body = JSON.parse(mockFetch.mock.calls[0]?.[1]?.body as string);
    expect(body.token).toBe("verify-token-456");
  });
});

describe("authApi.resendVerificationEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends POST to /api/backend/auth/customer/verify-email/resend", async () => {
    mockFetch.mockResolvedValue(mockJsonResponse({}));

    await authApi.resendVerificationEmail();

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/backend/auth/customer/verify-email/resend",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
      })
    );
  });
});
