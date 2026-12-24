/**
 * @file AdminUserAdminService.ts
 * @description The reads of the administrators the admin console lists and looks up, over the
 *              administrators' repository port. The writes are use cases of `@core/auth`.
 * @layer infrastructure
 */

import type { Result } from "@shared/types";
import type { AdminUserRepositoryPort } from "@core/domain/repositories/AdminUserRepository.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";

/**
 * Reads administrators for the admin console.
 *
 * Register as a singleton in the DI container via TOKENS.AdminUserAdminService.
 */
export class AdminUserAdminService {
  constructor(
    private readonly adminUserRepo: Pick<AdminUserRepositoryPort, "findAll" | "findById">
  ) {}

  /**
   * @method list
   * @description List every admin user (active and inactive).
   * @returns All admin users as AdminUserDto records
   */
  async list(): Promise<AdminUserDto[]> {
    return this.adminUserRepo.findAll();
  }

  /**
   * @method findById
   * @description Look up an admin user by ID (for flows that need the target's
   *   contact info, e.g. admin-initiated password reset).
   * @param id - AdminUser primary key
   * @returns Ok(user) or Err("NOT_FOUND")
   */
  async findById(id: string): Promise<Result<AdminUserDto, "NOT_FOUND">> {
    return this.adminUserRepo.findById(id);
  }
}
