/**
 * @file providerRoutes.ts
 * @description REST API endpoint that lists every provider of the catalog with its metadata and
 *              capabilities.
 * @layer infrastructure
 */
import { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import type { ProviderService } from "./providerService.js";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { TOKENS } from "../infrastructure/container/types.js";

/**
 * Provider route handler extending BaseRouteHandler
 */
class ProviderRouteHandler extends BaseRouteHandler {
  protected routeName = "providers";

  constructor(private readonly providerService: ProviderService) {
    super();
  }

  /**
   * @method getAllProviders
   * @description GET /providers. Answers every registered provider.
   * @param ctx - The request and the reply the providers are sent on
   */
  async getAllProviders(ctx: RouteContext): Promise<void> {
    const result = await this.providerService.getAllProviders();
    this.sendSuccess(ctx, result);
  }
}

/**
 * Fastify plugin wiring provider routes through ProviderRouteHandler.
 */
const providerRoutes: FastifyPluginAsync = async (fastify) => {
  const svcProvider = fastify.container!.resolve<ProviderService>(TOKENS.ProviderService);
  const handler = new ProviderRouteHandler(svcProvider);

  // Register routes
  fastify.get(
    "/providers",
    { schema: { tags: ["Providers"], summary: "Get all providers" } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await handler.getAllProviders({ request, reply });
    }
  );
};

export { providerRoutes };
