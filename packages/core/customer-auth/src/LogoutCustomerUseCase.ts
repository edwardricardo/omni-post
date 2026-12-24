/**
 * @file LogoutCustomerUseCase.ts
 * @description Ends a customer session by marking its `sessionId`, read from the refresh token, as
 *   revoked. `RefreshCustomerTokenUseCase` refuses to renew a marked session. Without the marker a
 *   leaked refresh token would stay usable for the rest of its life after the sign-out.
 * @layer application
 */

import { type Result, ok, err } from "@shared/types";
import type { SessionRevocationPort } from "@ports/core";
import type { CustomerTokenService } from "@core/domain/repositories/CustomerTokenService.js";

/** Error code union */
export type LogoutCustomerError = "INTERNAL_ERROR";

/** Input DTO */
export interface LogoutCustomerInput {
  /**
   * Refresh token JWT from the active session. Decoded (without verifying)
   * so even expired tokens can be revoked — the `sessionId` claim is the
   * stable identifier the marker is kept under.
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
   * @description Decodes the refresh token, extracts the `sessionId`, and marks it revoked.
   *   Idempotent — re-revoking is a no-op. Missing/invalid token → success (the user is logged
   *   out anyway from the frontend's perspective; nothing to revoke).
   * @param input - The refresh token of the session to end
   * @returns The confirmation once the session is marked or when there is none to mark;
   *   `INTERNAL_ERROR` when the marker could not be stored, so a session that is still open is
   *   never reported as ended
   */
  async execute(
    input: LogoutCustomerInput
  ): Promise<Result<{ message: string }, LogoutCustomerError>> {
    // Decode WITHOUT verifying — we want to revoke even malformed/expired
    // tokens so a logout request always closes the session deterministically.
    const session = input.refreshToken
      ? this.tokenService.decodeRefreshToken(input.refreshToken)
      : null;
    if (session === null) {
      return ok(SIGNED_OUT);
    }

    const revoked = await this.revocations.revoke(session.sessionId, REVOKED_TTL_SECONDS);
    return revoked.ok ? ok(SIGNED_OUT) : err("INTERNAL_ERROR");
  }
}
