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
import { randomUUID } from "node:crypto";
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

  it("refuses, to renew a session or to close it, a token not signed with HS256 and the API's secret", () => {
    const claims = { sub: "user-3", sessionId: "session-3", type: "customer-refresh" };
    const tokens = {
      own: jwt.sign(claims, env.CUSTOMER_JWT_SECRET, { algorithm: "HS256" }),
      anotherSecret: jwt.sign(claims, randomUUID(), { algorithm: "HS256" }),
      hs384: jwt.sign(claims, env.CUSTOMER_JWT_SECRET, { algorithm: "HS384" }),
      hs512: jwt.sign(claims, env.CUSTOMER_JWT_SECRET, { algorithm: "HS512" }),
      unsigned: jwt.sign(claims, null, { algorithm: "none" }),
      garbage: "not-a-jwt",
    };
    const refused = { ok: false, error: "INVALID_TOKEN" };
    const expected = {
      own: { ok: true, value: { sub: "user-3", sessionId: "session-3" } },
      anotherSecret: refused,
      hs384: refused,
      hs512: refused,
      unsigned: refused,
      garbage: refused,
    };
    const answers = (verify: (token: string) => unknown) =>
      Object.fromEntries(Object.entries(tokens).map(([name, token]) => [name, verify(token)]));

    const renewing = answers((token) => adapter.verifyRefreshToken(token));
    const closing = answers((token) => adapter.verifyRefreshTokenToClose(token));

    assert.deepStrictEqual({ renewing, closing }, { renewing: expected, closing: expected });
  });
});
