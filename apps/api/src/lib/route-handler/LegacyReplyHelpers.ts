/**
 * @file LegacyReplyHelpers.ts
 * @description The reply helpers of the route base class that answer a failure with a status and
 *   a text written at the call, outside the error registry: `sendError` and
 *   `handleUnexpectedError`. `BaseRouteHandler` extends this class, so a route calls them as its
 *   own methods.
 * @layer infrastructure
 */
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
