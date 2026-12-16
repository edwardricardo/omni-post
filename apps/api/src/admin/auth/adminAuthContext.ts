/**
 * @file adminAuthContext.ts
 * @description Builds the authentication context of a request an administrator's access token
 *              signed, the one shape every guard that accepts that token writes in `request.auth`.
 * @layer infrastructure
 */

import type { FastifyRequest } from "fastify";
import type { AccessTokenPayload, AuthContext } from "./adminAuthTypes.js";

/**
 * @description Reads the context from the token's claims and the request. What the token does not
 *   carry (the profile's details, whether a second factor is enabled) has a fixed value: a
 *   handler that needs it reads the administrator.
 * @param payload - The claims of the verified access token
 * @param request - The request the token came with
 * @returns The context to write in `request.auth`
 */
export function adminAuthContextOf(
  payload: AccessTokenPayload,
  request: FastifyRequest
): AuthContext {
  return {
    user: {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
      role: payload.role,
      isActive: true,
      emailVerified: true,
      mfaEnabled: false,
      timezone: null,
      locale: null,
      department: null,
      team: null,
      lastLoginAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    ...(payload.deviceId && { deviceId: payload.deviceId }),
    ...(request.ip && { ipAddress: request.ip }),
    ...(request.headers["user-agent"] && { userAgent: request.headers["user-agent"] }),
  };
}
