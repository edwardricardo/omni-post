/**
 * @file LogoutCustomerUseCase.test.ts
 * @description Unit tests for the sign-out: it marks the session of the refresh token for longer
 *   than any refresh token of it lives, and it does not report a sign-out whose marker was not
 *   stored.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { LogoutCustomerUseCase } from "../../src/LogoutCustomerUseCase.js";
import { makeSessionRevocation, makeTokenService } from "./sessionRevocationDouble.js";

const SESSION_ID = "session-1";
/** Seven days, the life of a refresh token, and an hour for a renewal in flight. */
const MARKER_SECONDS = 608_400;
const SIGNED_OUT = { ok: true, value: { message: "Logged out successfully" } };

describe("LogoutCustomerUseCase", () => {
  it("marks the session of the refresh token for an hour longer than a refresh token lives", async () => {
    const { revocations, markers } = makeSessionRevocation();
    const useCase = new LogoutCustomerUseCase(revocations, makeTokenService([SESSION_ID]));

    const signedOut = await useCase.execute({ refreshToken: SESSION_ID });

    expect(signedOut).toEqual(SIGNED_OUT);
    expect(markers).toEqual([{ sessionId: SESSION_ID, ttlSeconds: MARKER_SECONDS }]);
  });

  it("returns INTERNAL_ERROR when the marker cannot be stored", async () => {
    const { revocations } = makeSessionRevocation({ answers: false });
    const useCase = new LogoutCustomerUseCase(revocations, makeTokenService([SESSION_ID]));

    const signedOut = await useCase.execute({ refreshToken: SESSION_ID });

    expect(signedOut).toEqual({ ok: false, error: "INTERNAL_ERROR" });
  });

  it.each([
    ["no refresh token", null],
    ["a text that is no refresh token", "not-a-token"],
  ])("signs out and marks nothing when it is given %s", async (_case, refreshToken) => {
    const { revocations, markers } = makeSessionRevocation();
    const useCase = new LogoutCustomerUseCase(revocations, makeTokenService([SESSION_ID]));

    expect(await useCase.execute({ refreshToken })).toEqual(SIGNED_OUT);
    expect(markers).toEqual([]);
  });
});
