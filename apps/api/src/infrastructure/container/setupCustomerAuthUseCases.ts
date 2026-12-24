/**
 * @file setupCustomerAuthUseCases.ts
 * @description Registers CustomerUser repository and customer authentication
 *   use cases in the DI container.
 * @layer infrastructure
 */

import type {
  BruteForceProtectionPort,
  MfaChallengeStorePort,
  MfaVerificationPort,
  SessionRevocationPort,
  SessionStatePort,
} from "@ports/core";
import type { PrismaClient } from "@infra/prisma";
import { RedisSessionRevocationAdapter, type RedisCacheManager } from "@adapters/cache-redis";

import type { Container } from "./Container.js";
import { TOKENS } from "./types.js";
import { env } from "../../config/env.js";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import type { CustomerRoleRepository } from "@core/domain/repositories/CustomerRoleRepository.js";
import type { AccountRepositoryPort } from "@core/domain/repositories/AccountRepository.js";
import type { AccountQueryRepositoryPort } from "@core/domain/repositories/AccountQueryRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { EmailPort } from "@core/domain/repositories/EmailPort.js";
import type { WelcomeMailer } from "@core/domain/repositories/WelcomeMailer.js";
import type { DeletedAccountNoticeMailer } from "@core/domain/repositories/DeletedAccountNoticeMailer.js";
import type { PasswordHasher } from "@core/domain/repositories/PasswordHasher.js";
import type { CustomerTokenService } from "@core/domain/repositories/CustomerTokenService.js";
import type { PlatformCredentialReader } from "@core/domain/repositories/PlatformCredentialReader.js";
import { PrismaAccountSubscriptionAdapter } from "../repositories/PrismaAccountSubscriptionAdapter.js";
import { PrismaCustomerUserRepository } from "../repositories/PrismaCustomerUserRepository.js";
import { PrismaCustomerRoleRepository } from "../repositories/PrismaCustomerRoleRepository.js";
import { PrismaCustomerSessionStateAdapter } from "../adapters/PrismaCustomerSessionStateAdapter.js";
import { createLogger } from "../../lib/logger.js";
import {
  RegisterCustomerUseCase,
  LoginCustomerUseCase,
  CompleteCustomerMfaLoginUseCase,
  RefreshCustomerTokenUseCase,
  LogoutCustomerUseCase,
  RequestPasswordResetUseCase,
  ResetPasswordUseCase,
} from "@core/customer-auth/index.js";

/**
 * @function setupCustomerAuthUseCases
 * @description Registers all customer auth dependencies in the DI container.
 * @param container - The composition root's container.
 */
export function setupCustomerAuthUseCases(container: Container): void {
  // Repositories
  container.register<CustomerUserRepository>(
    TOKENS.CustomerUserRepository,
    () => new PrismaCustomerUserRepository(container.resolve(TOKENS.PrismaClient)),
    true
  );

  container.register<CustomerRoleRepository>(
    TOKENS.CustomerRoleRepository,
    () => new PrismaCustomerRoleRepository(container.resolve(TOKENS.PrismaClient)),
    true
  );

  // The marker of a closed session. It goes over the one RedisCacheManager, whose failures its
  // adapter passes on, and not over CachePort, which answers "absent" when Redis fails.
  container.register<SessionRevocationPort>(
    TOKENS.SessionRevocationPort,
    () =>
      new RedisSessionRevocationAdapter(
        container.resolve<RedisCacheManager>(TOKENS.RedisCacheManager)
      ),
    true
  );
  container.register<SessionStatePort>(
    TOKENS.CustomerSessionState,
    () =>
      new PrismaCustomerSessionStateAdapter(
        container.resolve<PrismaClient>(TOKENS.PrismaClient),
        container.resolve<SessionRevocationPort>(TOKENS.SessionRevocationPort)
      ),
    true
  );

  // Register
  container.register<RegisterCustomerUseCase>(
    TOKENS.RegisterCustomerUseCase,
    () =>
      new RegisterCustomerUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        container.resolve<CustomerRoleRepository>(TOKENS.CustomerRoleRepository),
        container.resolve<AccountRepositoryPort>(TOKENS.AccountRepository),
        container.resolve<PasswordHasher>(TOKENS.PasswordHasher),
        container.resolve<CustomerTokenService>(TOKENS.CustomerTokenService),
        createLogger("customer-registration"),
        container.resolve<DeletedAccountNoticeMailer>(TOKENS.DeletedAccountNoticeMailer),
        new PrismaAccountSubscriptionAdapter(container.resolve<PrismaClient>(TOKENS.PrismaClient)),
        container.resolve<WelcomeMailer>(TOKENS.WelcomeMailer),
        container.resolve<PlatformCredentialReader>(TOKENS.PlatformCredentialService),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // Login (step 1). MFA-enabled customers receive a single-use challenge from
  // TOKENS.MfaChallengeStore instead of a session.
  container.register<LoginCustomerUseCase>(
    TOKENS.LoginCustomerUseCase,
    () =>
      new LoginCustomerUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        container.resolve<AccountRepositoryPort>(TOKENS.AccountRepository),
        container.resolve<PasswordHasher>(TOKENS.PasswordHasher),
        container.resolve<CustomerTokenService>(TOKENS.CustomerTokenService),
        container.resolve<BruteForceProtectionPort>(TOKENS.BruteForceProtectionPort),
        container.resolve<MfaChallengeStorePort>(TOKENS.MfaChallengeStore)
      ),
    true
  );

  // Login step 2 — verify the challenge + second factor and mint the session.
  // MfaVerificationPort is the SAME unified MfaService instance (resolved and
  // typed as the port) — no second token, keeping fitness #21 at one instance.
  container.register<CompleteCustomerMfaLoginUseCase>(
    TOKENS.CompleteCustomerMfaLoginUseCase,
    () =>
      new CompleteCustomerMfaLoginUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        container.resolve<AccountRepositoryPort>(TOKENS.AccountRepository),
        container.resolve<MfaVerificationPort>(TOKENS.MfaService),
        container.resolve<CustomerTokenService>(TOKENS.CustomerTokenService),
        container.resolve<MfaChallengeStorePort>(TOKENS.MfaChallengeStore),
        container.resolve<BruteForceProtectionPort>(TOKENS.BruteForceProtectionPort),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // Refresh
  container.register<RefreshCustomerTokenUseCase>(
    TOKENS.RefreshCustomerTokenUseCase,
    () =>
      new RefreshCustomerTokenUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        container.resolve<SessionRevocationPort>(TOKENS.SessionRevocationPort),
        container.resolve<CustomerTokenService>(TOKENS.CustomerTokenService)
      ),
    true
  );

  // Logout — receives the refresh token from the caller and marks its
  // sessionId as revoked so subsequent refresh attempts are rejected.
  container.register<LogoutCustomerUseCase>(
    TOKENS.LogoutCustomerUseCase,
    () =>
      new LogoutCustomerUseCase(
        container.resolve<SessionRevocationPort>(TOKENS.SessionRevocationPort),
        container.resolve<CustomerTokenService>(TOKENS.CustomerTokenService)
      ),
    true
  );

  // Request Password Reset
  container.register<RequestPasswordResetUseCase>(
    TOKENS.RequestPasswordResetUseCase,
    () =>
      new RequestPasswordResetUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        env.CLIENT_URL,
        container.resolve<EmailPort>(TOKENS.EmailPort),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork),
        // Supplies the per-account label on each reset link when one address is
        // registered on several accounts.
        container.resolve<AccountQueryRepositoryPort>(TOKENS.AccountQueryRepository)
      ),
    true
  );

  // Reset Password
  container.register<ResetPasswordUseCase>(
    TOKENS.ResetPasswordUseCase,
    () =>
      new ResetPasswordUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        container.resolve<PasswordHasher>(TOKENS.PasswordHasher),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
}
