/**
 * @file ProviderError.ts
 * @description Structured error class for provider adapters.
 * Mirrors the factory-method API of apps/api AppError so that
 * upstream error handlers can inspect `code` and `statusCode`
 * without importing the API layer.
 * @layer infrastructure
 */

/**
 * Error codes used across all provider adapters.
 */
export enum ProviderErrorCode {
  /** The external platform API returned an error or was unreachable. */
  EXTERNAL_SERVICE = "EXTERNAL_SERVICE_ERROR",
  /** Input validation failed before calling the platform API. */
  BAD_REQUEST = "BAD_REQUEST",
  /** A requested resource (video, playlist, channel, etc.) was not found. */
  NOT_FOUND = "RESOURCE_NOT_FOUND",
  /** The OAuth token is invalid, expired, or revoked. */
  UNAUTHORIZED = "AUTH_INVALID_CREDENTIALS",
  /** Internal invariant violation -- should not reach the client. */
  INTERNAL = "INTERNAL_SERVER_ERROR",
}

/**
 * Typed error thrown by every provider adapter instead of bare `Error`.
 *
 * Each instance carries:
 *  - `code`       – machine-readable enum
 *  - `statusCode` – HTTP-equivalent status (502 for external, 400 for bad request, etc.)
 *  - `provider`   – which platform threw (e.g. "youtube", "tiktok")
 */
export class ProviderError extends Error {
  public readonly code: ProviderErrorCode;
  public readonly statusCode: number;
  public readonly provider: string;
  public readonly details?: Record<string, unknown>;
  public readonly timestamp: Date;

  constructor(
    code: ProviderErrorCode,
    statusCode: number,
    provider: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "ProviderError";
    this.code = code;
    this.statusCode = statusCode;
    this.provider = provider;
    if (details !== undefined) {
      this.details = details;
    }
    this.timestamp = new Date();

    Error.captureStackTrace(this);
  }

  // ------------------------------------------------------------------
  // Factory helpers
  // ------------------------------------------------------------------

  /**
   * @method externalService
   * @description An external platform API error, at HTTP 502.
   * @param provider - The platform that failed.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static externalService(
    provider: string,
    message: string,
    details?: Record<string, unknown>
  ): ProviderError {
    return new ProviderError(ProviderErrorCode.EXTERNAL_SERVICE, 502, provider, message, details);
  }

  /**
   * @method badRequest
   * @description A validation or bad-request error, at HTTP 400.
   * @param provider - The platform the request was meant for.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static badRequest(
    provider: string,
    message: string,
    details?: Record<string, unknown>
  ): ProviderError {
    return new ProviderError(ProviderErrorCode.BAD_REQUEST, 400, provider, message, details);
  }

  /**
   * @method notFound
   * @description A resource the platform does not hold, at HTTP 404, whose message is
   *   `<resource> not found`.
   * @param provider - The platform that was asked.
   * @param resource - The name of what was not found.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static notFound(
    provider: string,
    resource: string,
    details?: Record<string, unknown>
  ): ProviderError {
    return new ProviderError(
      ProviderErrorCode.NOT_FOUND,
      404,
      provider,
      `${resource} not found`,
      details
    );
  }

  /**
   * @method unauthorized
   * @description An authentication or token error, at HTTP 401.
   * @param provider - The platform that refused the credentials.
   * @param message - The error's message.
   * @param details - Context kept on the error.
   * @returns The error, not raised.
   */
  static unauthorized(
    provider: string,
    message: string,
    details?: Record<string, unknown>
  ): ProviderError {
    return new ProviderError(ProviderErrorCode.UNAUTHORIZED, 401, provider, message, details);
  }
}
