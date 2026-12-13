/**
 * @file providerRoutes.ts
 * @description REST API endpoints for querying the providers, their metadata and capabilities,
 *              one provider's health, and a project's provider connections.
 * @layer infrastructure
 */
import { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import type { ProviderRegistryService } from "./providerRegistry.js";
import type { ProviderService } from "./providerService.js";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { TOKENS } from "../infrastructure/container/types.js";
import { requireClientAuth } from "../auth/customerAuthMiddleware.js";

// Provider-specific schemas
const ProviderCapabilitySchema = z.enum([
  "publish",
  "schedule",
  "analytics",
  "comments",
  "replies",
  "threading",
  "stories",
  "reels",
  "carousel",
]);

const GetProviderByCapabilityParamsSchema = z.object({
  capability: ProviderCapabilitySchema,
});

const GetProviderParamsSchema = z.object({
  id: z.string().min(1),
});

const GetProviderConnectionsParamsSchema = z.object({
  projectId: z.string().min(1),
});

/**
 * Provider route handler extending BaseRouteHandler
 */
class ProviderRouteHandler extends BaseRouteHandler {
  protected routeName = "providers";

  constructor(
    private readonly providerService: ProviderService,
    private readonly providerRegistry: ProviderRegistryService
  ) {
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

  /**
   * @method getActiveProviders
   * @description GET /providers/active. Answers the providers whose status is active.
   * @param ctx - The request and the reply the providers are sent on
   */
  async getActiveProviders(ctx: RouteContext): Promise<void> {
    const result = await this.providerService.getActiveProviders();
    this.sendSuccess(ctx, result);
  }

  /**
   * @method getProvidersByCapability
   * @description GET /providers/by-capability/:capability. Answers the active providers that
   *   support the capability; 400 with the valid capabilities when it is not one of them.
   * @param ctx - The request, whose params carry the capability, and the reply
   */
  async getProvidersByCapability(ctx: RouteContext): Promise<void> {
    // Validate params
    const validationResult = await this.validateRequest(ctx, {
      params: GetProviderByCapabilityParamsSchema,
    });

    if (!validationResult.ok) {
      return this.sendError(ctx, 400, "Invalid capability", {
        validCapabilities: ProviderCapabilitySchema.options,
      });
    }

    const { params } = validationResult.value as {
      params: z.infer<typeof GetProviderByCapabilityParamsSchema>;
    };

    const result = await this.providerService.getProvidersByCapability(params.capability);
    this.sendSuccess(ctx, result);
  }

  /**
   * @method getProviderById
   * @description GET /providers/:id. Answers the provider's details; 404 when none has that id.
   * @param ctx - The request, whose params carry the provider id, and the reply
   */
  async getProviderById(ctx: RouteContext): Promise<void> {
    // Validate params
    const validationResult = await this.validateRequest(ctx, {
      params: GetProviderParamsSchema,
    });

    if (!validationResult.ok) {
      return this.sendError(ctx, 400, "Invalid provider ID");
    }

    const { params } = validationResult.value as {
      params: z.infer<typeof GetProviderParamsSchema>;
    };

    const provider = await this.providerService.getProviderById(params.id);

    if (!provider) {
      return this.sendError(ctx, 404, "Provider not found");
    }

    this.sendSuccess(ctx, { provider });
  }

  /**
   * @method getProviderHealth
   * @description GET /providers/:id/health. Runs the registry's health check of one provider and
   *   answers it with the provider's name; 404 when the registry holds no provider with that id.
   * @param ctx - The request, whose params carry the provider id, and the reply
   */
  async getProviderHealth(ctx: RouteContext): Promise<void> {
    // Validate params
    const validationResult = await this.validateRequest(ctx, {
      params: GetProviderParamsSchema,
    });

    if (!validationResult.ok) {
      return this.sendError(ctx, 400, "Invalid provider ID");
    }

    const { params } = validationResult.value as {
      params: z.infer<typeof GetProviderParamsSchema>;
    };

    const provider = this.providerRegistry.getProvider(params.id);

    if (!provider) {
      return this.sendError(ctx, 404, "Provider not found");
    }

    const health = await this.providerRegistry.checkProviderHealth(params.id);

    this.sendSuccess(ctx, {
      providerId: params.id,
      providerName: provider.displayName,
      health,
    });
  }

  /**
   * @method getProviderConnections
   * @description GET /providers/connections/:projectId. Answers the project's provider
   *   connections and their count; 500 with the error's message when reading them fails.
   * @param ctx - The request, whose params carry the project id, and the reply
   */
  async getProviderConnections(ctx: RouteContext): Promise<void> {
    // Validate params
    const validationResult = await this.validateRequest(ctx, {
      params: GetProviderConnectionsParamsSchema,
    });

    if (!validationResult.ok) {
      return this.sendError(ctx, 400, "Invalid project ID");
    }

    const { params } = validationResult.value as {
      params: z.infer<typeof GetProviderConnectionsParamsSchema>;
    };

    try {
      const connections = await this.providerService.getConnectionsByProjectId(params.projectId);

      this.sendSuccess(ctx, {
        projectId: params.projectId,
        connections,
        total: connections.length,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to fetch provider connections";
      this.sendError(ctx, 500, message);
    }
  }
}

/**
 * Fastify plugin wiring provider routes through ProviderRouteHandler.
 */
const providerRoutes: FastifyPluginAsync = async (fastify) => {
  const svcProvider = fastify.container!.resolve<ProviderService>(TOKENS.ProviderService);
  const svcRegistry = fastify.container!.resolve<ProviderRegistryService>(TOKENS.ProviderRegistry);
  const handler = new ProviderRouteHandler(svcProvider, svcRegistry);

  // Register routes
  fastify.get(
    "/providers",
    { schema: { tags: ["Providers"], summary: "Get all providers" } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await handler.getAllProviders({ request, reply });
    }
  );

  fastify.get(
    "/providers/active",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Providers"], summary: "Get active providers" },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await handler.getActiveProviders({ request, reply });
    }
  );

  fastify.get(
    "/providers/by-capability/:capability",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Providers"], summary: "Get providers by capability" },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await handler.getProvidersByCapability({ request, reply });
    }
  );

  fastify.get(
    "/providers/:id",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Providers"], summary: "Get provider details by ID" },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await handler.getProviderById({ request, reply });
    }
  );

  fastify.get(
    "/providers/:id/health",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Providers"], summary: "Check provider health" },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await handler.getProviderHealth({ request, reply });
    }
  );

  fastify.get(
    "/providers/connections/:projectId",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Providers"], summary: "Get provider connections for a project" },
    },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await handler.getProviderConnections({ request, reply });
    }
  );
};

export { providerRoutes };
