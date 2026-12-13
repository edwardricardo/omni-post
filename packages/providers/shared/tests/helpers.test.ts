/**
 * @file helpers.test.ts
 * @description Unit tests for the stateless composition helpers used by every
 *              concrete provider adapter — credential validation and error
 *              mapping to PublishError.
 * @layer infrastructure
 */
import { describe, it, expect, vi } from "vitest";
import { validateCredentialStructure, mapErrorToPublishError } from "../src/helpers.js";

// ─── validateCredentialStructure ────────────────────────────────────────────

describe("validateCredentialStructure", () => {
  interface Creds extends Record<string, unknown> {
    apiKey: string;
    apiSecret: string;
  }

  it("returns ok with the credentials when every required field is non-empty", () => {
    const creds: Creds = { apiKey: "k", apiSecret: "s" };
    const result = validateCredentialStructure<Creds>(creds, ["apiKey", "apiSecret"]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe(creds);
    }
  });

  it("returns AUTH_INVALID when credentials is null", () => {
    const result = validateCredentialStructure(null, ["apiKey"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("AUTH_INVALID");
  });

  it("returns AUTH_INVALID when credentials is not an object (string)", () => {
    const result = validateCredentialStructure("not-an-object", ["apiKey"]);
    expect(result.ok).toBe(false);
  });

  it("returns AUTH_INVALID when a required field is missing", () => {
    const result = validateCredentialStructure<Creds>({ apiKey: "k" }, ["apiKey", "apiSecret"]);
    expect(result.ok).toBe(false);
  });

  it("returns AUTH_INVALID when a required field is the empty string (falsy)", () => {
    const result = validateCredentialStructure<Creds>({ apiKey: "k", apiSecret: "" }, [
      "apiKey",
      "apiSecret",
    ]);
    expect(result.ok).toBe(false);
  });

  it("logs a warn including providerId when provided", () => {
    const logger = { warn: vi.fn() } as unknown as Parameters<
      typeof validateCredentialStructure
    >[2];
    validateCredentialStructure({ apiKey: "k" }, ["apiKey", "apiSecret"], logger, "youtube");
    const warnSpy = (logger as unknown as { warn: ReturnType<typeof vi.fn> }).warn;
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("apiSecret"));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("youtube"));
  });
});

// ─── mapErrorToPublishError ─────────────────────────────────────────────────

describe("mapErrorToPublishError", () => {
  it("maps non-Error values to NETWORK", () => {
    expect(mapErrorToPublishError("string")).toBe("NETWORK");
    expect(mapErrorToPublishError(null)).toBe("NETWORK");
    expect(mapErrorToPublishError(undefined)).toBe("NETWORK");
    expect(mapErrorToPublishError(42)).toBe("NETWORK");
  });

  it("maps HTTP 429 to RATE_LIMIT", () => {
    const e = Object.assign(new Error("rate limited"), { status: 429 });
    expect(mapErrorToPublishError(e)).toBe("RATE_LIMIT");
  });

  it("maps code RATE_LIMIT_EXCEEDED to RATE_LIMIT regardless of status", () => {
    const e = Object.assign(new Error("rate limited"), { code: "RATE_LIMIT_EXCEEDED" });
    expect(mapErrorToPublishError(e)).toBe("RATE_LIMIT");
  });

  it("maps HTTP 401 and 403 to AUTH", () => {
    const e401 = Object.assign(new Error("unauth"), { status: 401 });
    const e403 = Object.assign(new Error("forbid"), { status: 403 });
    expect(mapErrorToPublishError(e401)).toBe("AUTH");
    expect(mapErrorToPublishError(e403)).toBe("AUTH");
  });

  it("maps other 4xx (e.g. 422) to VALIDATION", () => {
    const e = Object.assign(new Error("unprocessable"), { status: 422 });
    expect(mapErrorToPublishError(e)).toBe("VALIDATION");
  });

  it("maps 5xx to NETWORK", () => {
    const e500 = Object.assign(new Error("server"), { status: 500 });
    const e503 = Object.assign(new Error("unavail"), { status: 503 });
    expect(mapErrorToPublishError(e500)).toBe("NETWORK");
    expect(mapErrorToPublishError(e503)).toBe("NETWORK");
  });

  it("falls through to NETWORK when status is missing", () => {
    expect(mapErrorToPublishError(new Error("bare"))).toBe("NETWORK");
  });
});
