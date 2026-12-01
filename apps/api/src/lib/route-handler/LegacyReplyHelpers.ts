/**
 * @file LegacyReplyHelpers.ts
 * @description The reply helpers of the route base class that answer a failure with a status and
 *   a text written at the call, outside the error registry: `handleResult`, `sendError` and
 *   `handleUnexpectedError`. `BaseRouteHandler` extends this class, so a route calls them as its
 *   own methods.
 * @layer infrastructure
 */
import type { Result } from "@shared/types";
import type { RouteContext } from "./routeContext.js";

/**
 * The reply helpers `errors/no-inline-error` names as legacy, held in one abstract class.
 */
export abstract class LegacyReplyHelpers {
  /**
   * @method logError
   * @description Writes the line of a failure with the route's context.
   * @param ctx - The route's context.
   * @param message - The line's message.
   * @param meta - Fields added to the line.
   */
  protected abstract logError(
    ctx: RouteContext,
    message: string,
    meta?: Record<string, unknown>
  ): void;

  /**
   * Handle Result type responses with error mapping
   */
  protected async handleResult<T>(
    ctx: RouteContext,
    result: Result<T, string>,
    errorMap: Record<string, { code: number; message: string }>
  ): Promise<void> {
    if (result.ok) {
      return ctx.reply.send({
        ok: true,
        data: result.value,
      });
    }

    const errorConfig = errorMap[result.error] || {
      code: 500,
      message: "Internal server error",
    };

    this.logError(ctx, `Request failed: ${result.error}`, { error: result.error });

    return ctx.reply.code(errorConfig.code).send({
      ok: false,
      error: errorConfig.message,
    });
  }

  /**
   * Send error response
   */
  protected sendError(
    ctx: RouteContext,
    statusCode: number,
    message: string,
    details?: unknown
  ): void {
    this.logError(ctx, message, details as Record<string, unknown> | undefined);

    ctx.reply.code(statusCode).send({
      ok: false,
      error: message,
      ...(details && typeof details === "object" && details !== null ? { details } : {}),
    });
  }

  /**
   * Handle unexpected errors
   */
  protected handleUnexpectedError(ctx: RouteContext, error: unknown): void {
    this.logError(ctx, "Unexpected error", { error });

    ctx.reply.code(500).send({
      ok: false,
      error: "Internal server error",
    });
  }
}
