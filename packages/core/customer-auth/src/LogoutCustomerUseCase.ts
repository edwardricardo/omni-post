/**
 * @file LogoutCustomerUseCase.ts
 * @description Ends a customer session by marking its `sessionId`, read from the refresh token, as
 *   revoked. `RefreshCustomerTokenUseCase` refuses to renew a marked session. Without the marker a
 *   leaked refresh token would stay usable for the rest of its life after the sign-out.
 * @layer application
 */

import { COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { UseCaseError } from "@core/application/UseCase.js";
import type { SessionRevocationPort } from "@ports/core";
import type { CustomerTokenService } from "@core/domain/repositories/CustomerTokenService.js";

/** Input DTO */
export interface LogoutCustomerInput {
  /**
   * The refresh token of the session, the one credential of the sign-out; null when the caller
   * holds none. Its `sessionId` claim is the id the marker is kept under.
   */
  readonly refreshToken: string | null;
}

/**
 * How long the marker is kept: the seven days a refresh token lives (`signCustomerRefreshToken`
 * issues `7d`) and an hour more. The hour covers a renewal in flight during the sign-out, which
 * can sign its tokens just after the marker is written; without it they would outlive the marker.
 */
const REVOKED_TTL_SECONDS = (7 * 24 + 1) * 60 * 60;

const SIGNED_OUT = { message: "Logged out successfully" } as const;

/**
 * @class LogoutCustomerUseCase
 * @description Marks the active session as revoked.
 */
export class LogoutCustomerUseCase {
  constructor(
    private readonly revocations: SessionRevocationPort,
    private readonly tokenService: CustomerTokenService
  ) {}

  /**
   * @method execute
   * @description Verifies who signed the refresh token and marks the session it names as revoked.
   *   A token that has expired closes its session too, since a newer one may still renew it.
   *   Marking a session again changes nothing.
   * @param input - The refresh token of the session to end
   * @returns The confirmation once the session is marked, or when there is no token and so no
   *   session to close; UNAUTHORIZED for a token this API did not sign as a refresh token;
   *   TRANSIENT_FAILURE when the marker could not be stored, so a session that is still open is
   *   never reported as ended
   */
  async execute(input: LogoutCustomerInput): Promise<Result<{ message: string }, UseCaseError>> {
    if (!input.refreshToken) {
      return ok(SIGNED_OUT);
    }
    const token = this.tokenService.verifyRefreshTokenToClose(input.refreshToken);
    if (!token.ok) {
      return err(UseCaseError.of(COMMON_ERRORS.UNAUTHORIZED));
    }
    const revoked = await this.revocations.revoke(token.value.sessionId, REVOKED_TTL_SECONDS);
    return revoked.ok
      ? ok(SIGNED_OUT)
      : err(UseCaseError.of(COMMON_ERRORS.TRANSIENT_FAILURE, { cause: revoked.error }));
  }
}
