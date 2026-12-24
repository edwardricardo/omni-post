/**
 * @file RefreshCustomerTokenUseCase.test.ts
 * @description Unit tests for the renewal's reading of the closed-session marker: a session that
 *   was signed out renews nothing, and neither does one whose marker could not be read.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { ok } from "@shared/types";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import type { SessionRevocationPort } from "@ports/core";
import { RefreshCustomerTokenUseCase } from "../../src/RefreshCustomerTokenUseCase.js";
import { MEMBER_ID, makeSessionRevocation, makeTokenService } from "./sessionRevocationDouble.js";

const SESSION_ID = "session-1";

/** The renewal of an active Member's session, over the given revocation store. */
function renew(revocations: SessionRevocationPort) {
  const members = {
    findById: async () =>
      ok({
        id: MEMBER_ID,
        accountId: "account-1",
        roleId: "role-1",
        roleName: "OWNER",
        permissions: new Set(["post:read"]),
        isActive: true,
      }),
  } as unknown as CustomerUserRepository;
  return new RefreshCustomerTokenUseCase(
    members,
    revocations,
    makeTokenService([SESSION_ID])
  ).execute({ refreshToken: SESSION_ID });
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

  it("returns INVALID_TOKEN when the session was signed out", async () => {
    const { revocations } = makeSessionRevocation();
    await revocations.revoke(SESSION_ID, 60);

    expect(await renew(revocations)).toEqual({ ok: false, error: "INVALID_TOKEN" });
  });

  it("returns INTERNAL_ERROR and no token when the marker cannot be read", async () => {
    const { revocations } = makeSessionRevocation({ answers: false });

    expect(await renew(revocations)).toEqual({ ok: false, error: "INTERNAL_ERROR" });
  });
});
