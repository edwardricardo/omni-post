/**
 * @file setupOidcUseCases.ts
 * @description DI registrations for OIDC single sign-on: its repository adapter and its use
 *              cases, as singletons.
 * @layer infrastructure
 */

import type { Container } from "./Container.js";
import { TOKENS } from "./types.js";
import type { PrismaClient } from "@infra/prisma";
import { PrismaOidcConfigurationRepository } from "../repositories/PrismaOidcConfigurationRepository.js";
import type { EncryptionService } from "../../security/EncryptionService.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { AccountQueryRepositoryPort } from "@core/domain/repositories/AccountQueryRepository.js";
import { ConfigureOidcUseCase } from "@core/auth/ConfigureOidcUseCase.js";
import { EnableOidcSsoUseCase } from "@core/auth/EnableOidcSsoUseCase.js";
import { DisableOidcSsoUseCase } from "@core/auth/DisableOidcSsoUseCase.js";
import { GetOidcConfigurationQuery } from "@core/auth/GetOidcConfigurationQuery.js";
import { ReplaceOidcClientSecretUseCase } from "@core/auth/ReplaceOidcClientSecretUseCase.js";
import { OpenidClientHandshakeProbe } from "../auth/OpenidClientHandshakeProbe.js";

/**
 * @function setupOidcUseCases
 * @description Registers the OIDC repository and use cases into the DI container.
 * @param container - The application DI container
 */
export function setupOidcUseCases(container: Container): void {
  // The container's client, never the `@infra/prisma` singleton — `setup.ts` applies the tenant
  // guard and the request-scoped GUC binding there. `oidcConfiguration` is
  // guard-enrolled and RLS-covered.
  //
  // Scope declaration for the PRE-AUTH SSO surface: the login and callback routes read
  // a configuration before any credential has been verified, so they carry no tenant of their
  // own. They do not need a system bypass and do not get one — the tenant IS the `:accountId`
  // path segment, and `makeTenantParamPreHandler("accountId")` binds it before the handler runs
  // (see `auth/oidcRoutes.ts`). That is strictly narrower than
  // `__system__`: the request declares which tenant it is asking about, and the guard then holds
  // it to that one. Admin configuration endpoints in the same file run under admin auth and are
  // tenant-bound by the same seam.
  const prisma = container.resolve<PrismaClient>(TOKENS.PrismaClient);
  const resolveUoW = (): UnitOfWork => container.resolve<UnitOfWork>(TOKENS.UnitOfWork);
  const resolveAccountQueryRepo = (): AccountQueryRepositoryPort =>
    container.resolve<AccountQueryRepositoryPort>(TOKENS.AccountQueryRepository);

  // Lazy registration so EncryptionService doesn't have to be wired before
  // this setup function runs — keeps tests and bootstrap order flexible.
  container.register(
    TOKENS.OidcConfigurationRepository,
    () =>
      new PrismaOidcConfigurationRepository(
        prisma,
        container.resolve<EncryptionService>(TOKENS.EncryptionService)
      ),
    true
  );
  const resolveOidcRepo = () =>
    container.resolve<PrismaOidcConfigurationRepository>(TOKENS.OidcConfigurationRepository);

  container.register(
    TOKENS.ConfigureOidcUseCase,
    () => new ConfigureOidcUseCase(resolveOidcRepo(), resolveUoW()),
    true
  );

  container.register(
    TOKENS.EnableOidcSsoUseCase,
    () => new EnableOidcSsoUseCase(resolveOidcRepo(), resolveAccountQueryRepo()),
    true
  );

  container.register(
    TOKENS.DisableOidcSsoUseCase,
    () => new DisableOidcSsoUseCase(resolveAccountQueryRepo()),
    true
  );

  container.register(
    TOKENS.ReplaceOidcClientSecretUseCase,
    () =>
      new ReplaceOidcClientSecretUseCase(
        resolveOidcRepo(),
        new OpenidClientHandshakeProbe(),
        resolveUoW()
      ),
    true
  );

  container.register(
    TOKENS.GetOidcConfigurationQuery,
    () => new GetOidcConfigurationQuery(resolveOidcRepo()),
    true
  );
}
