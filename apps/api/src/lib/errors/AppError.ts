/**
 * @file AppError.ts
 * @description Re-exports `AppError` from @shared/types and defines `ConflictError`,
 *              the API's 409 subclass of `AppError`.
 * @layer infrastructure
 */
export { AppError } from "@shared/types";

import { AppError, ErrorCode } from "@shared/types";

export class ConflictError extends AppError {
  constructor(message = "Resource conflict", details?: Record<string, unknown>) {
    super(ErrorCode.RESOURCE_CONFLICT, 409, message, true, details);
  }
}
