/**
 * @file sessionRevocationDouble.ts
 * @description The doubles the suites of the sign-out and of the renewal share: a revocation store
 *   that either keeps the markers it is given or does not answer, and a token service whose tokens
 *   are their own claims.
 * @layer infrastructure
 */
import { COMMON_ERRORS, RegisteredError, err, ok } from "@shared/types";
import type { CustomerTokenService } from "@core/domain/repositories/CustomerTokenService.js";
import type { SessionRevocationPort } from "@ports/core";

/** The Member every token of these suites names. */
export const MEMBER_ID = "member-1";

/** One marker as it was written. */
export interface WrittenMarker {
  readonly sessionId: string;
  readonly ttlSeconds: number;
}

/**
 * @description Builds the revocation store.
 * @param answers - Whether the store answers; one that does not returns its `err` arm every time
 * @returns The store and the markers it took
 */
export function makeSessionRevocation({ answers = true }: { readonly answers?: boolean } = {}): {
  readonly revocations: SessionRevocationPort;
  readonly markers: WrittenMarker[];
} {
  const markers: WrittenMarker[] = [];
  const unanswered = err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE));
  return {
    markers,
    revocations: {
      revoke: async (sessionId, ttlSeconds) => {
        if (!answers) return unanswered;
        markers.push({ sessionId, ttlSeconds });
        return ok(undefined);
      },
      isRevoked: async (sessionId) =>
        answers ? ok(markers.some((marker) => marker.sessionId === sessionId)) : unanswered,
    },
  };
}

/**
 * @description Builds the token service: the refresh token of a session is the session's id, and
 *   any other text is no token.
 * @param sessionIds - The sessions whose refresh tokens verify
 * @returns The token service
 */
export function makeTokenService(sessionIds: readonly string[]): CustomerTokenService {
  const claimsOf = (token: string) =>
    sessionIds.includes(token) ? { sub: MEMBER_ID, sessionId: token } : null;
  return {
    signAccessToken: ({ sub }) => `access-token-of-${sub}`,
    signRefreshToken: (_userId, sessionId) => sessionId,
    verifyRefreshToken: (token) => {
      const claims = claimsOf(token);
      return claims === null ? err("INVALID_TOKEN") : ok(claims);
    },
    decodeRefreshToken: claimsOf,
    signMfaChallengeToken: () => "challenge",
    verifyMfaChallengeToken: () => err("INVALID_TOKEN"),
  };
}
