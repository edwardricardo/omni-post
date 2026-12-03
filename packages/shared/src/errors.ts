/**
 * @file errors.ts
 * @description Standardized error code enum covering authentication, validation, resource,
 *              rate-limit, external-service, configuration and generic failure categories for
 *              consistent, safe client-facing responses.
 * @layer domain
 */
export enum ErrorCode {
  // Authentication
  AUTH_INVALID_CREDENTIALS = "AUTH_INVALID_CREDENTIALS",

  // Validation
  VALIDATION_ERROR = "VALIDATION_ERROR",

  // Resources
  RESOURCE_NOT_FOUND = "RESOURCE_NOT_FOUND",
  RESOURCE_CONFLICT = "RESOURCE_CONFLICT",

  // Rate Limiting
  RATE_LIMIT_EXCEEDED = "RATE_LIMIT_EXCEEDED",

  // External Services
  EXTERNAL_SERVICE_ERROR = "EXTERNAL_SERVICE_ERROR",

  // Configuration
  CONFIGURATION_ERROR = "CONFIGURATION_ERROR",

  // Generic
  INTERNAL_SERVER_ERROR = "INTERNAL_SERVER_ERROR",
  BAD_REQUEST = "BAD_REQUEST",
  NOT_IMPLEMENTED = "NOT_IMPLEMENTED",
}

/**
 * Application Error Class
 * Provides structured error handling without exposing sensitive information.
 * Shared across the entire monorepo (apps, packages, providers).
 */
export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly isOperational: boolean;
  public readonly details?: Record<string, unknown>;
  public readonly timestamp: Date;

  constructor(
    code: ErrorCode,
    statusCode: number,
    message: string,
    isOperational = true,
    details?: Record<string, unknown>
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);

    this.code = code;
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    // Use conditional spreading to comply with exactOptionalPropertyTypes
    if (details !== undefined) {
      this.details = details;
    }
    this.timestamp = new Date();

    Error.captureStackTrace(this);
  }

  /**
   * @method toJSON
   * @description The error's serialized form: its code, message and timestamp, and its details
   *   only when `NODE_ENV` is `development`.
   * @returns The object `JSON.stringify` writes for this error.
   */
  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        timestamp: this.timestamp.toISOString(),
        // Only include details in development
        ...(process.env.NODE_ENV === "development" && this.details && { details: this.details }),
      },
    };
  }

  /**
   * Factory Methods for Common Errors
   * These provide a convenient API for creating standard errors
   */

  /**
   * @method badRequest
   * @description An operational `BAD_REQUEST` error at 400.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static badRequest(message = "Bad request", details?: Record<string, unknown>): AppError {
    return new AppError(ErrorCode.BAD_REQUEST, 400, message, true, details);
  }

  /**
   * @method unauthorized
   * @description An operational `AUTH_INVALID_CREDENTIALS` error at 401.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static unauthorized(message = "Unauthorized", details?: Record<string, unknown>): AppError {
    return new AppError(ErrorCode.AUTH_INVALID_CREDENTIALS, 401, message, true, details);
  }

  /**
   * @method notFound
   * @description An operational `RESOURCE_NOT_FOUND` error at 404, whose message is
   *   `<resource> not found`.
   * @param resource - The name of what was not found.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static notFound(resource = "Resource", details?: Record<string, unknown>): AppError {
    return new AppError(ErrorCode.RESOURCE_NOT_FOUND, 404, `${resource} not found`, true, details);
  }

  /**
   * @method conflict
   * @description An operational `RESOURCE_CONFLICT` error at 409.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static conflict(message = "Resource conflict", details?: Record<string, unknown>): AppError {
    return new AppError(ErrorCode.RESOURCE_CONFLICT, 409, message, true, details);
  }

  /**
   * @method internal
   * @description A non-operational `INTERNAL_SERVER_ERROR` error at 500.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static internal(message = "Internal server error", details?: Record<string, unknown>): AppError {
    return new AppError(ErrorCode.INTERNAL_SERVER_ERROR, 500, message, false, details);
  }

  /**
   * @method notImplemented
   * @description An operational `NOT_IMPLEMENTED` error at 501.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static notImplemented(
    message = "Feature not yet implemented",
    details?: Record<string, unknown>
  ): AppError {
    return new AppError(ErrorCode.NOT_IMPLEMENTED, 501, message, true, details);
  }

  /**
   * @method validationFailed
   * @description An operational `VALIDATION_ERROR` error at 400.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static validationFailed(
    message = "Validation failed",
    details?: Record<string, unknown>
  ): AppError {
    return new AppError(ErrorCode.VALIDATION_ERROR, 400, message, true, details);
  }

  /**
   * @method tooManyRequests
   * @description An operational `RATE_LIMIT_EXCEEDED` error at 429, whose details carry
   *   `retryAfter` when one is given.
   * @param message - The error's message.
   * @param retryAfter - The wait the caller is told to observe before trying again.
   * @returns The error, not raised.
   */
  static tooManyRequests(message = "Too many requests", retryAfter?: number): AppError {
    return new AppError(
      ErrorCode.RATE_LIMIT_EXCEEDED,
      429,
      message,
      true,
      retryAfter !== undefined ? { retryAfter } : undefined
    );
  }

  /**
   * @method externalService
   * @description An operational `EXTERNAL_SERVICE_ERROR` error at 502.
   * @param service - The name of the service that failed.
   * @param message - The error's message; when it is absent or empty it is
   *   `External service '<service>' unavailable`.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static externalService(
    service: string,
    message?: string,
    details?: Record<string, unknown>
  ): AppError {
    return new AppError(
      ErrorCode.EXTERNAL_SERVICE_ERROR,
      502,
      message || `External service '${service}' unavailable`,
      true,
      details
    );
  }

  /**
   * @method configuration
   * @description An operational `CONFIGURATION_ERROR` error at 500.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static configuration(message: string, details?: Record<string, unknown>): AppError {
    return new AppError(ErrorCode.CONFIGURATION_ERROR, 500, message, true, details);
  }
}
