/**
 * @file authService.ts
 * @description Authentication service facade: the public API of AuthServiceCore and of the shared
 *              authentication types.
 * @layer infrastructure
 */

import type { Result } from "@shared/types";
import type { AdminRoleKind } from "@core/domain/repositories/ReadModelDtos.js";
import type { MfaService } from "../admin/auth/MfaService.js";
import type { AdminUserRepositoryPort } from "@core/domain/repositories/AdminUserRepository.js";
import type { AuditLogRepository } from "@core/domain/repositories/AuditLogRepository.js";
import type { RoleRepository } from "@core/domain/repositories/RoleRepository.js";
import type { AdminSessionRepository } from "@core/domain/repositories/AdminSessionRepository.js";
import { AuthServiceCore } from "./authServiceCore.js";
import type {
  AuthenticatedUser,
  AuthTokens,
  LoginCredentials,
  SessionFingerprint,
} from "./authTypes.js";

// Re-export helpers from extracted modules.
export { setRedisInstance } from "./redisSessionHelpers.js";

// ---------------------------------------------------------------------------
// Core interfaces — re-exported from authTypes.ts to maintain public API
// ---------------------------------------------------------------------------

export type {
  TokenPayload,
  LoginCredentials,
  AuthTokens,
  AuthenticatedUser,
  SessionFingerprint,
} from "./authTypes.js";

// ---------------------------------------------------------------------------
// Facade Class
// ---------------------------------------------------------------------------

export class AuthService {
  private core: AuthServiceCore;

  constructor(
    userRepo: AdminUserRepositoryPort,
    mfaSvc: MfaService,
    roleRepo: RoleRepository,
    sessionRepo: AdminSessionRepository,
    auditLog: AuditLogRepository
  ) {
    this.core = new AuthServiceCore(userRepo, mfaSvc, roleRepo, sessionRepo, auditLog);
  }

  /**
   * @method registerAdmin
   * @description Delegates to {@link AuthServiceCore.registerAdmin}, which states the contract.
   * @param email - Passed through
   * @param password - Passed through
   * @param name - Passed through
   * @param role - Passed through
   * @returns What the delegate returns
   */
  async registerAdmin(
    email: string,
    password: string,
    name: string,
    role: AdminRoleKind = "ADMIN"
  ): Promise<Result<AuthenticatedUser, "EMAIL_EXISTS" | "VALIDATION_ERROR" | "DATABASE_ERROR">> {
    return this.core.registerAdmin(email, password, name, role);
  }

  /**
   * @method login
   * @description Delegates to {@link AuthServiceCore.login}, which states the contract.
   * @param credentials - Passed through
   * @param ipAddress - Passed through
   * @param userAgent - Passed through
   * @param fingerprint - Passed through
   * @returns What the delegate returns
   */
  async login(
    credentials: LoginCredentials,
    ipAddress?: string,
    userAgent?: string,
    fingerprint?: SessionFingerprint
  ): Promise<
    Result<
      { user: AuthenticatedUser; tokens: AuthTokens } | { mfaRequired: true; userId: string },
      | "INVALID_CREDENTIALS"
      | "USER_INACTIVE"
      | "MFA_REQUIRED"
      | "INVALID_MFA_TOKEN"
      | "TOO_MANY_SESSIONS"
      | "PASSWORD_CHANGE_REQUIRED"
      | "DATABASE_ERROR"
    >
  > {
    return this.core.login(credentials, ipAddress, userAgent, fingerprint);
  }
}
