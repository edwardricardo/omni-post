/**
 * @file RefreshCustomerTokenUseCase.test.ts
 * @description Unit tests for the renewal: it keeps the session it renews, so that ending the
 *   session ends every token it issued; a session that was signed out renews nothing, and neither
 *   does one whose marker or whose Member could not be read.
 * @layer infrastructure
 */
import { describe, expect, it, vi } from "vitest";
import { err, ok, type Result } from "@shared/types";
import {
  EntityNotFoundError,
  RepositoryFailureError,
  type DomainError,
} from "@core/domain/errors/index.js";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import type { SessionRevocationPort } from "@ports/core";
import { RefreshCustomerTokenUseCase } from "../../src/RefreshCustomerTokenUseCase.js";
import { MEMBER_ID, makeSessionRevocation, makeTokenService } from "./sessionRevocationDouble.js";

const SESSION_ID = "session-1";

const ACTIVE_MEMBER = {
  id: MEMBER_ID,
  accountId: "account-1",
  roleId: "role-1",
  roleName: "OWNER",
  permissions: new Set(["post:read"]),
  isActive: true,
};

/** The renewal of a session over the given revocation store, of an active Member by default. */
function renew(
  revocations: SessionRevocationPort,
  {
    found = ok(ACTIVE_MEMBER),
    tokens = makeTokenService([SESSION_ID]),
  }: {
    readonly found?: Result<typeof ACTIVE_MEMBER, DomainError>;
    readonly tokens?: ReturnType<typeof makeTokenService>;
  } = {}
) {
  const members = { findById: async () => found } as unknown as CustomerUserRepository;
  return new RefreshCustomerTokenUseCase(members, revocations, tokens).execute({
    refreshToken: SESSION_ID,
  });
}

describe("RefreshCustomerTokenUseCase", () => {
  it("renews a session no marker closes", async () => {
    const { revocations } = makeSessionRevocation();

    const renewed = await renew(revocations);

    expect(renewed).toMatchObject({
      ok: true,
      value: { accessToken: `access-token-of-${MEMBER_ID}` },
    });
  });

  it("issues both tokens in the session it renews", async () => {
    const tokens = makeTokenService([SESSION_ID]);
    const signedAccess = vi.spyOn(tokens, "signAccessToken");

    const renewed = await renew(makeSessionRevocation().revocations, { tokens });

    // The double's refresh token is the id of its session.
    expect(renewed).toMatchObject({ ok: true, value: { refreshToken: SESSION_ID } });
    expect(signedAccess.mock.calls).toEqual([[expect.objectContaining({ sid: SESSION_ID })]]);
  });

  it("returns INVALID_TOKEN when the session was signed out", async () => {
    const { revocations } = makeSessionRevocation();
    await revocations.revoke(SESSION_ID, 60);

    expect(await renew(revocations)).toEqual({ ok: false, error: "INVALID_TOKEN" });
  });

  it("returns UNAVAILABLE and no token when the marker cannot be read", async () => {
    const { revocations } = makeSessionRevocation({ answers: false });

    expect(await renew(revocations)).toEqual({ ok: false, error: "UNAVAILABLE" });
  });

  it.each([
    ["USER_NOT_FOUND", "no Member has the id", new EntityNotFoundError("CustomerUser", MEMBER_ID)],
    [
      "UNAVAILABLE",
      "the Member cannot be read",
      new RepositoryFailureError("the fixture's read failed", new Error("no connection")),
    ],
  ])("returns %s and no token when %s", async (error, _case, failure) => {
    const { revocations } = makeSessionRevocation();

    expect(await renew(revocations, { found: err(failure) })).toEqual({ ok: false, error });
  });
});
