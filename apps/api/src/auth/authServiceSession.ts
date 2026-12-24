/**
 * @file authServiceSession.ts
 * @description Access token verification against the administrator's stored session.
 * @layer infrastructure
 */

import jwt from "jsonwebtoken";
import { ok, err, type Result } from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";
import type { TokenPayload, AuthenticatedUser, SessionFingerprint } from "./authTypes.js";

import { isTokenBlacklisted } from "./redisSessionHelpers.js";
import { hashFingerprint } from "./deviceFingerprint.js";
import type { AuthServiceCore } from "./authServiceCore.js";

/**
 * Verifies an access token against the session it names.
 */
export class AuthServiceSession {
  constructor(
    private readonly prisma: PrismaClient,
    private core: AuthServiceCore
  ) {}

  /**
   * @method verifyAccessToken
   * @description Verifies the signature of an access token, then that it is not blacklisted, that
   *   its session is open and that its administrator is active. The blacklist, the issuer, the
   *   audience and the device fingerprint are read only when Redis is available.
   * @param token - The access token presented
   * @param fingerprint - The caller's device, compared with the one the token carries
   * @returns The administrator; otherwise `INVALID_TOKEN`, `TOKEN_BLACKLISTED`,
   *   `SESSION_EXPIRED` or `USER_INACTIVE`
   */
  async verifyAccessToken(
    token: string,
    fingerprint?: SessionFingerprint
  ): Promise<
    Result<
      AuthenticatedUser,
      "INVALID_TOKEN" | "TOKEN_BLACKLISTED" | "SESSION_EXPIRED" | "USER_INACTIVE"
    >
  > {
    try {
      if (this.core.hasRedis) {
        const isBlacklisted = await isTokenBlacklisted(token);
        if (isBlacklisted) return err("TOKEN_BLACKLISTED");
      }

      const jwtOptions: jwt.VerifyOptions = {};
      if (this.core.hasRedis) {
        jwtOptions.issuer = this.core.issuer;
        jwtOptions.audience = this.core.audience;
      }
      const decoded = jwt.verify(token, this.core.jwtSecret, jwtOptions) as TokenPayload;

      const session = await this.prisma.adminSession.findUnique({
        where: { id: decoded.sessionId },
        include: { user: { include: { role: true } } },
      });
      if (!session || !session.isActive || session.expiresAt < new Date()) {
        return err("SESSION_EXPIRED");
      }
      if (!session.user.isActive) return err("USER_INACTIVE");

      if (this.core.hasRedis && fingerprint && decoded.deviceFingerprint) {
        const currentFingerprint = hashFingerprint(fingerprint);
        if (decoded.deviceFingerprint !== currentFingerprint) {
          return err("SESSION_EXPIRED");
        }
      }

      const userDto = {
        ...session.user,
        role: session.user.role.name,
      } as unknown as AdminUserDto;
      return ok(this.core.mapUserToAuthenticatedUser(userDto));
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) {
        return err("INVALID_TOKEN");
      }
      throw error;
    }
  }
}
