/**
 * @file CustomerTokenServiceAdapter.test.ts
 * @description Tests the customer token-service adapter: sign→verify round-trip,
 *              typed failure on garbage, the expired token a sign-out accepts, and the RFC 8725
 *              algorithm-pin (tokens signed with a non-HS256 algorithm or "none"
 *              are rejected even when the shared secret is correct).
 * @layer infrastructure
 */

import { describe, it } from "vitest";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { CustomerTokenServiceAdapter } from "../../../../src/infrastructure/adapters/CustomerTokenServiceAdapter.js";
import { env } from "../../../../src/config/env.js";

describe("CustomerTokenServiceAdapter", () => {
  const adapter = new CustomerTokenServiceAdapter();

  it("verifies a refresh token it signed (round-trip)", () => {
    const token = adapter.signRefreshToken("user-1", "session-1");
    const result = adapter.verifyRefreshToken(token);

    assert.ok(result.ok, "Expected a valid refresh token to verify");
    assert.strictEqual(result.value.sub, "user-1");
    assert.strictEqual(result.value.sessionId, "session-1");
  });

  it("returns INVALID_TOKEN for a garbage refresh token", () => {
    const result = adapter.verifyRefreshToken("not-a-jwt");

    assert.ok(!result.ok);
    assert.strictEqual(result.error, "INVALID_TOKEN");
  });

  it("verifies an expired refresh token to close its session, and never to renew it", () => {
    const expired = jwt.sign(
      { sub: "user-2", sessionId: "session-2", type: "customer-refresh" },
      env.CUSTOMER_JWT_SECRET,
      { algorithm: "HS256", expiresIn: -60 }
    );

    assert.deepStrictEqual(adapter.verifyRefreshTokenToClose(expired), {
      ok: true,
      value: { sub: "user-2", sessionId: "session-2" },
    });
    assert.deepStrictEqual(adapter.verifyRefreshToken(expired), {
      ok: false,
      error: "INVALID_TOKEN",
    });
  });

  it("returns INVALID_TOKEN when a token of another secret or algorithm is to close a session", () => {
    const claims = { sub: "attacker", sessionId: "s", type: "customer-refresh" };
    const refused = { ok: false, error: "INVALID_TOKEN" };

    assert.deepStrictEqual(
      [
        jwt.sign(claims, "fixture-secret-of-someone-else"),
        jwt.sign(claims, env.CUSTOMER_JWT_SECRET, { algorithm: "HS512" }),
        jwt.sign(claims, "", { algorithm: "none" }),
        "not-a-jwt",
      ].map((token) => adapter.verifyRefreshTokenToClose(token)),
      [refused, refused, refused, refused]
    );
  });

  it("rejects a refresh token signed with a non-HS256 algorithm (RFC 8725)", () => {
    // Correct shared secret + valid type, but HS512 instead of the pinned HS256.
    const forged = jwt.sign(
      { sub: "attacker", sessionId: "s", type: "customer-refresh" },
      env.CUSTOMER_JWT_SECRET,
      { algorithm: "HS512" }
    );

    const result = adapter.verifyRefreshToken(forged);

    assert.ok(!result.ok, "Algorithm-confused token must be rejected");
    assert.strictEqual(result.error, "INVALID_TOKEN");
  });

  it('rejects a refresh token with alg:"none" (RFC 8725)', () => {
    const forged = jwt.sign({ sub: "attacker", sessionId: "s", type: "customer-refresh" }, "", {
      algorithm: "none",
    });

    const result = adapter.verifyRefreshToken(forged);

    assert.ok(!result.ok, 'alg:"none" token must be rejected');
    assert.strictEqual(result.error, "INVALID_TOKEN");
  });
});
