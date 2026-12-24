/**
 * @file administratorManagement.ts
 * @description The use cases that write administrators, as the group the composition root resolves
 *              and the administrators' route plugin takes as its options. It names use cases alone,
 *              so the root reads it without loading a route module.
 * @layer infrastructure
 */
import type {
  CreateAdministratorUseCase,
  DeactivateAdministratorUseCase,
  ReactivateAdministratorUseCase,
  UpdateAdministratorUseCase,
} from "@core/auth";

/** The use cases that write administrators, the options of the route plugin. */
export interface AdministratorManagement {
  readonly createAdministrator: Pick<CreateAdministratorUseCase, "execute">;
  readonly updateAdministrator: Pick<UpdateAdministratorUseCase, "execute">;
  readonly deactivateAdministrator: Pick<DeactivateAdministratorUseCase, "execute">;
  readonly reactivateAdministrator: Pick<ReactivateAdministratorUseCase, "execute">;
}
