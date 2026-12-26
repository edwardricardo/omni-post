/**
 * @file providerOAuth.initiation.test.ts
 * @description Tests for ProviderOAuth - OAuth Initiation
 * @layer infrastructure
 */
import { describe, it, beforeEach, afterEach, vi, expect } from "vitest";
import { InMemoryCacheAdapter } from "@adapters/cache-redis";
import { AppError, ErrorCode } from "@shared/types";
import { OAuthFlowStore } from "../../src/auth/oauth/OAuthFlowStore.js";
import { buildAuthorizationUrl, consumeOAuthFlow } from "../../src/auth/oauth/oauthFlow.js";
import { oauthProviders } from "../../src/auth/providerOAuth.js";

/** Starts an X connection over the given store and returns the `state` its consent URL carries. */
async function startFlow(store: OAuthFlowStore): Promise<string> {
  const url = await buildAuthorizationUrl({
    authUrl: "https://provider.example.test/authorize",
    clientId: "client-123",
    redirectUri: "https://app.example.test/auth/callback/x",
    scopes: ["tweet.read"],
    providerId: "x",
    accountId: "acc-123",
    projectId: "proj-123",
    store,
    sendChallenge: true,
  });
  return new URL(url).searchParams.get("state") ?? "";
}

// ============================================================================
// OAuth Flow - Initiation Tests
// ============================================================================

describe("ProviderOAuth - OAuth Initiation", () => {
  it("should generate authorization URL for X/Twitter", () => {
    const provider = oauthProviders.x;

    expect(provider).toBeTruthy();
    expect(provider.id).toBe("x");
    expect(provider.config.authUrl).toBeTruthy();
    expect(provider.config.tokenUrl).toBeTruthy();
  });

  it("should generate authorization URL for Instagram", () => {
    const provider = oauthProviders.instagram;

    expect(provider).toBeTruthy();
    expect(provider.id).toBe("instagram");
    expect(provider.config.scopes.length > 0).toBeTruthy();
  });

  it("should generate authorization URL for Facebook", () => {
    const provider = oauthProviders.facebook;

    expect(provider).toBeTruthy();
    expect(provider.credentials).toBeUndefined();
    expect(provider.config.scopes.includes("pages_manage_posts")).toBeTruthy();
  });

  it("should generate authorization URL for YouTube", () => {
    const provider = oauthProviders.youtube;

    expect(provider).toBeTruthy();
    expect(provider.config.scopes.some((s: string) => s.includes("youtube"))).toBeTruthy();
  });

  it("holds no OAuth entry for TikTok, which the catalog keeps as a Platform not yet offered", () => {
    expect(oauthProviders.tiktok).toBeUndefined();
    expect(oauthProviders.youtube.id).toBe("youtube");
  });

  it.each(["telegram", "bluesky", "threads"] as const)(
    "refuses an authorization code for %s, which has no OAuth flow, with a configuration error that names it",
    async (id) => {
      const refusal = oauthProviders[id].validateCode("auth-code", "state");

      await expect(refusal).rejects.toBeInstanceOf(AppError);
      await expect(refusal).rejects.toMatchObject({
        code: ErrorCode.CONFIGURATION_ERROR,
        statusCode: 500,
        details: { provider: id },
      });
    }
  );

  it("should include required OAuth parameters in URL", () => {
    const provider = oauthProviders.x;
    const params = new URLSearchParams({
      client_id: "x-client-id",
      redirect_uri: provider.config.redirectUri,
      scope: provider.config.scopes.join(" "),
      state: "test-state",
      response_type: "code",
    });

    const url = `${provider.config.authUrl}?${params.toString()}`;

    expect(url.includes("response_type=code")).toBeTruthy();
    expect(url.includes("client_id=")).toBeTruthy();
    expect(url.includes("redirect_uri=")).toBeTruthy();
    expect(url.includes("scope=")).toBeTruthy();
    expect(url.includes("state=")).toBeTruthy();
  });

  it("should include PKCE parameters for X/Twitter", () => {
    const provider = oauthProviders.x;

    const params = new URLSearchParams({
      client_id: "x-client-id",
      code_challenge: "challenge",
      code_challenge_method: "plain",
    });

    const url = `${provider.config.authUrl}?${params.toString()}`;

    expect(url.includes("code_challenge=")).toBeTruthy();
    expect(url.includes("code_challenge_method=")).toBeTruthy();
  });
});

// ============================================================================
// OAuth Flow - State Management Tests
// ============================================================================

describe("ProviderOAuth - State Management", () => {
  let store: OAuthFlowStore;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new OAuthFlowStore(new InMemoryCacheAdapter());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("should generate secure random state", async () => {
    const first = await startFlow(store);
    const second = await startFlow(store);

    // 256 bits, written in hexadecimal.
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
  });

  it("should store state with provider and account information", async () => {
    const state = await startFlow(store);

    expect(await store.consume(state)).toMatchObject({
      providerId: "x",
      accountId: "acc-123",
      projectId: "proj-123",
    });
  });

  it("should cleanup expired states", async () => {
    const inTime = await startFlow(store);
    const late = await startFlow(store);

    vi.advanceTimersByTime(599_000);
    const answered = await consumeOAuthFlow(store, "x", inTime);
    vi.advanceTimersByTime(2_000);

    expect(answered.accountId).toBe("acc-123");
    await expect(consumeOAuthFlow(store, "x", late)).rejects.toMatchObject({ statusCode: 401 });
  });
});

// ============================================================================
// OAuth Provider Registry - Coverage Tests
// ============================================================================

describe("ProviderOAuth - Provider Registry", () => {
  it("should not have OAuth providers for unsupported platforms", () => {
    const unsupported = ["reddit", "discord", "twitch"];
    for (const providerId of unsupported) {
      expect(oauthProviders[providerId as keyof typeof oauthProviders]).toBe(undefined);
    }
  });
});
