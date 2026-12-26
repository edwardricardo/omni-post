/**
 * @file providerOAuth.tokenexchange.test.ts
 * @description Tests for ProviderOAuth - Token Exchange (X/Twitter)
 * @layer infrastructure
 */
import { describe, it, beforeEach, afterEach, vi, expect } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { OAuthFlowRecord, OAuthFlowStorePort } from "@ports/core";
import type { ChannelRepository } from "@core/domain/repositories/ChannelRepository.js";
import type { ProjectRepositoryPort } from "@core/domain/repositories/ProjectRepository.js";
import { oauthProviders } from "../../src/auth/providerOAuth.js";
import { ProviderOAuthHandler } from "../../src/auth/providerOAuthFlow.js";

// A provider without credentials refuses the exchange before any request, so
// the providers exercised here get a pair on top of the real test env.
vi.mock("../../src/config/env.js", async (importOriginal) => {
  const actual = await importOriginal<{ env: Record<string, unknown> }>();
  return {
    ...actual,
    env: {
      ...actual.env,
      CLIENT_URL: "https://client.example.test",
      X_CLIENT_ID: "x-client-id",
      X_CLIENT_SECRET: "x-client-secret",
      INSTAGRAM_CLIENT_ID: "ig-client-id",
      INSTAGRAM_CLIENT_SECRET: "ig-client-secret",
      YOUTUBE_CLIENT_ID: "yt-client-id",
      YOUTUBE_CLIENT_SECRET: "yt-client-secret",
    },
  };
});

let globalFetch: typeof global.fetch;

function setupMocks() {
  globalFetch = global.fetch;
}

/** A flow record as the initiation stores it, for an X connection unless a case changes it. */
function makeFlowRecord(overrides?: Partial<OAuthFlowRecord>): OAuthFlowRecord {
  return {
    providerId: "x",
    accountId: "6f1c2a1e-1d7b-4c3e-9a51-2b8f0f7d4a10",
    projectId: "0b6c9a0e-5e2f-4f7a-8d3c-7c1e9b2a6f42",
    codeVerifier: "verifier-1",
    createdAt: "2026-05-19T00:00:00.000Z",
    ...overrides,
  };
}

/**
 * Answers a callback of X with the given query, over a store that holds the given record under
 * every `state` and a Platform that grants every request, and reports the error the browser is
 * sent back with and what the callback did.
 */
async function answerCallback(
  query: Record<string, string>,
  stored: OAuthFlowRecord | null,
  ownsProject = true
) {
  const consume = vi.fn(async () => stored);
  const save = vi.fn(async () => ({ ok: true, value: undefined }));
  const tokenRequest = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "tw-access", expires_in: 7200 }))
    .mockResolvedValueOnce(Response.json({ data: { id: "u-1", name: "Test User" } }));
  global.fetch = tokenRequest;
  const store: OAuthFlowStorePort = { put: async () => undefined, consume };
  const handler = new ProviderOAuthHandler(
    store,
    { save, findByProjectProviderAccount: async () => null } as unknown as ChannelRepository,
    { findById: async () => ({ ok: ownsProject, value: {} }) } as unknown as ProjectRepositoryPort
  );
  let location = "";
  const reply = {
    redirect: (to: string) => {
      location = to;
    },
  };

  await handler.handleCallback(
    { method: "GET", params: { provider: "x" }, query, headers: {} } as unknown as FastifyRequest,
    reply as unknown as FastifyReply
  );

  return { error: new URL(location).searchParams.get("error"), consume, save, tokenRequest };
}

// ============================================================================
// OAuth Flow - Token Exchange Tests (X/Twitter)
// ============================================================================

describe("ProviderOAuth - Token Exchange (X/Twitter)", () => {
  beforeEach(() => {
    setupMocks();
  });

  afterEach(() => {
    global.fetch = globalFetch;
  });

  it("should exchange authorization code for access token", async () => {
    const provider = oauthProviders.x;

    global.fetch = vi.fn(async (url: string) => {
      if (url.includes("oauth2/token")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "x-access-token",
            refresh_token: "x-refresh-token",
            expires_in: 7200,
            token_type: "Bearer",
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          data: {
            id: "12345",
            name: "Test User",
            username: "testuser",
            profile_image_url: "https://example.com/avatar.jpg",
            verified: true,
          },
        }),
      };
    }) as typeof global.fetch;

    const result = await provider.validateCode("auth-code", "state", "test-verifier");

    expect(result.accessToken).toBe("x-access-token");
    expect(result.refreshToken).toBe("x-refresh-token");
    expect(result.expiresIn).toBe(7200);
    expect(result.accountInfo).toBeTruthy();
    expect(result.accountInfo.id).toBe("12345");
  });

  it("should handle token exchange failure", async () => {
    const provider = oauthProviders.x;

    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 400,
      text: async () => "Invalid authorization code",
    })) as typeof global.fetch;

    await expect(provider.validateCode("invalid-code", "state", "test-verifier")).rejects.toThrow(
      /token_exchange_failure/
    );
  });

  it("should handle user info fetch failure", async () => {
    const provider = oauthProviders.x;

    global.fetch = vi.fn(async (url: string) => {
      if (url.includes("oauth2/token")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "token",
            token_type: "Bearer",
          }),
        };
      }
      return {
        ok: false,
        status: 401,
      };
    }) as typeof global.fetch;

    await expect(provider.validateCode("code", "state", "test-verifier")).rejects.toThrow(
      /user_info_fetch_failure/
    );
  });
});

// ============================================================================
// OAuth Flow - Token Exchange Tests (Instagram)
// ============================================================================

describe("ProviderOAuth - Token Exchange (Instagram)", () => {
  beforeEach(() => {
    setupMocks();
  });

  afterEach(() => {
    global.fetch = globalFetch;
  });

  it("should exchange authorization code for Instagram access token", async () => {
    const provider = oauthProviders.instagram;

    global.fetch = vi.fn(async (url: string) => {
      if (url.includes("api.instagram.com/oauth/")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "ig-access-token",
            expires_in: 3600,
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          id: "ig-user-123",
          username: "testuser",
          media_count: 50,
          account_type: "BUSINESS",
        }),
      };
    }) as typeof global.fetch;

    const result = await provider.validateCode("auth-code", "state");

    expect(result.accessToken).toBe("ig-access-token");
    expect(result.accountInfo.username).toBe("testuser");
    expect(result.accountInfo.verified).toBe(true);
  });
});

// ============================================================================
// OAuth Flow - Token Exchange Tests (YouTube)
// ============================================================================

describe("ProviderOAuth - Token Exchange (YouTube)", () => {
  beforeEach(() => {
    setupMocks();
  });

  afterEach(() => {
    global.fetch = globalFetch;
  });

  it("should exchange authorization code for YouTube access token", async () => {
    const provider = oauthProviders.youtube;

    global.fetch = vi.fn(async (url: string) => {
      if (url.includes("oauth2.googleapis.com/token")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "yt-access-token",
            refresh_token: "yt-refresh-token",
            expires_in: 3600,
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          items: [
            {
              id: "channel-123",
              snippet: {
                title: "Test Channel",
                customUrl: "testchannel",
                thumbnails: {
                  default: {
                    url: "https://example.com/thumb.jpg",
                  },
                },
              },
            },
          ],
        }),
      };
    }) as typeof global.fetch;

    const result = await provider.validateCode("auth-code", "state");

    expect(result.accessToken).toBe("yt-access-token");
    expect(result.accountInfo.name).toBe("Test Channel");
  });

  it("should handle missing YouTube channel", async () => {
    const provider = oauthProviders.youtube;

    global.fetch = vi.fn(async (url: string) => {
      if (url.includes("oauth2.googleapis.com/token")) {
        return {
          ok: true,
          json: async () => ({
            access_token: "token",
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          items: [],
        }),
      };
    }) as typeof global.fetch;

    await expect(provider.validateCode("code", "state")).rejects.toThrow(/channel_not_found/);
  });
});

// ============================================================================
// OAuth Flow - Error Handling Tests
// ============================================================================

describe("ProviderOAuth - Error Handling", () => {
  beforeEach(() => {
    setupMocks();
  });

  afterEach(() => {
    global.fetch = globalFetch;
  });

  it("should handle provider error in callback query", async () => {
    const answer = await answerCallback(
      { code: "auth-code-1", state: "state-1", error: "access_denied" },
      makeFlowRecord()
    );

    expect(answer.error).toBe("OAuth error: access_denied");
    expect(answer.tokenRequest).not.toHaveBeenCalled();
    expect(answer.save).not.toHaveBeenCalled();
  });

  it("should validate required callback parameters", async () => {
    const withoutCode = await answerCallback({ state: "state-1" }, makeFlowRecord());
    const withoutState = await answerCallback({ code: "auth-code-1" }, makeFlowRecord());

    for (const answer of [withoutCode, withoutState]) {
      expect(answer.error).toBe("Invalid OAuth callback parameters");
      expect(answer.consume).not.toHaveBeenCalled();
      expect(answer.tokenRequest).not.toHaveBeenCalled();
    }
  });

  it("should handle invalid state validation", async () => {
    const answer = await answerCallback({ code: "auth-code-1", state: "unknown" }, null);

    expect(answer.consume).toHaveBeenCalledWith("unknown");
    expect(answer.error).toBe("OAuth state validation failed");
    expect(answer.tokenRequest).not.toHaveBeenCalled();
    expect(answer.save).not.toHaveBeenCalled();
  });

  it("should handle provider mismatch in state", async () => {
    const answer = await answerCallback(
      { code: "auth-code-1", state: "state-1" },
      makeFlowRecord({ providerId: "instagram" })
    );

    expect(answer.error).toBe("OAuth state validation failed");
    expect(answer.tokenRequest).not.toHaveBeenCalled();
    expect(answer.save).not.toHaveBeenCalled();
  });

  it("asks for no token and stores no channel given a project the flow's account does not own", async () => {
    const answer = await answerCallback(
      { code: "auth-code-1", state: "state-1" },
      makeFlowRecord(),
      false
    );

    expect(answer.error).toBe("OAuth callback failed");
    expect(answer.tokenRequest).not.toHaveBeenCalled();
    expect(answer.save).not.toHaveBeenCalled();
  });

  it("stores one channel and reports no error given a flow of the account's own project", async () => {
    const answer = await answerCallback(
      { code: "auth-code-1", state: "state-1" },
      makeFlowRecord()
    );

    expect(answer.error).toBeNull();
    expect(answer.save).toHaveBeenCalledTimes(1);
  });
});
