/**
 * @file index.ts
 * @description Barrel export for errors — re-exports all domain error classes and types.
 * @layer domain
 */

export {
  DomainError,
  InvalidValueError,
  InvalidIdError,
  EmptyValueError,
  InvalidStateTransitionError,
  EntityNotFoundError,
  InvariantViolationError,
  VersionConflictError,
  VERSION_CONFLICT_CODE,
} from "./DomainError.js";
export { RepositoryFailureError, REPOSITORY_FAILURE_CODE } from "./RepositoryFailureError.js";
