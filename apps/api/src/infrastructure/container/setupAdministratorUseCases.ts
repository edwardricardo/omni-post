/**
 * @file setupAdministratorUseCases.ts
 * @description DI registrations of the use cases that create, edit, deactivate and reactivate an
 *              administrator, and the group of them the administrators' route plugin takes.
 * @layer infrastructure
 */
import type { Container } from "./Container.js";
import { TOKENS } from "./types.js";
import type { AdminSessionRepository } from "@core/domain/repositories/AdminSessionRepository.js";
import type { AdminUserRepositoryPort } from "@core/domain/repositories/AdminUserRepository.js";
import type { AuditLogRepository } from "@core/domain/repositories/AuditLogRepository.js";
import type { PasswordHasher } from "@core/domain/repositories/PasswordHasher.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { RoleRepository } from "@core/domain/repositories/RoleRepository.js";
import {
  CreateAdministratorUseCase,
  DeactivateAdministratorUseCase,
  ReactivateAdministratorUseCase,
  UpdateAdministratorUseCase,
} from "@core/auth";
import type { AdministratorManagement } from "../../admin/administratorManagement.js";
import { NodeCryptoSingleUsePasswordGenerator } from "../adapters/NodeCryptoSingleUsePasswordGenerator.js";

/**
 * @function setupAdministratorUseCases
 * @description Registers the four use cases as singletons, each with the Unit of Work.
 * @param container - The application DI container
 */
export function setupAdministratorUseCases(container: Container): void {
  const administrators = () =>
    container.resolve<AdminUserRepositoryPort>(TOKENS.AdminUserRepository);
  const roles = () => container.resolve<RoleRepository>(TOKENS.RoleRepository);
  const auditLog = () => container.resolve<AuditLogRepository>(TOKENS.AuditLogRepository);
  const unitOfWork = () => container.resolve<UnitOfWork>(TOKENS.UnitOfWork);

  container.register(
    TOKENS.CreateAdministratorUseCase,
    () =>
      new CreateAdministratorUseCase(
        administrators(),
        roles(),
        auditLog(),
        container.resolve<PasswordHasher>(TOKENS.PasswordHasher),
        new NodeCryptoSingleUsePasswordGenerator(),
        unitOfWork()
      ),
    true
  );
  container.register(
    TOKENS.UpdateAdministratorUseCase,
    () => new UpdateAdministratorUseCase(administrators(), roles(), auditLog(), unitOfWork()),
    true
  );
  container.register(
    TOKENS.DeactivateAdministratorUseCase,
    () =>
      new DeactivateAdministratorUseCase(
        administrators(),
        roles(),
        container.resolve<AdminSessionRepository>(TOKENS.AdminSessionRepository),
        auditLog(),
        unitOfWork()
      ),
    true
  );
  container.register(
    TOKENS.ReactivateAdministratorUseCase,
    () => new ReactivateAdministratorUseCase(administrators(), auditLog(), unitOfWork()),
    true
  );
}

/**
 * @function resolveAdministratorManagement
 * @description Resolves the use cases the administrators' route plugin takes as its options.
 * @param container - The application DI container
 * @returns The four use cases, one per write the plugin offers
 */
export function resolveAdministratorManagement(
  container: Pick<Container, "resolve">
): AdministratorManagement {
  return {
    createAdministrator: container.resolve<CreateAdministratorUseCase>(
      TOKENS.CreateAdministratorUseCase
    ),
    updateAdministrator: container.resolve<UpdateAdministratorUseCase>(
      TOKENS.UpdateAdministratorUseCase
    ),
    deactivateAdministrator: container.resolve<DeactivateAdministratorUseCase>(
      TOKENS.DeactivateAdministratorUseCase
    ),
    reactivateAdministrator: container.resolve<ReactivateAdministratorUseCase>(
      TOKENS.ReactivateAdministratorUseCase
    ),
  };
}
