/**
 * @file providerOAuth.ts
 * @description Provider OAuth routes facade that re-exports configurations and registers
 *              OAuth route handlers for all supported social media platforms.
 * @layer infrastructure
 */
import { FastifyInstance } from "fastify";
import type { CachePort } from "@ports/core";
import type { ChannelRepository } from "@core/domain/repositories/ChannelRepository.js";
import type { ProjectRepositoryPort } from "@core/domain/repositories/ProjectRepository.js";
import { ProviderOAuthHandler } from "./providerOAuthFlow.js";
import { OAuthFlowStore } from "./oauth/OAuthFlowStore.js";
import { requireClientAuth } from "./customerAuthMiddleware.js";

// Re-export provider OAuth config from the configs module.
export { oauthProviders } from "./providerOAuthConfigs.js";
export type { OAuthConfig, OAuthProvider } from "./providerOAuthConfigs.js";

/**
 * @description Registers the provider OAuth routes on the instance: `GET /auth/:provider` starts a connection and
 *   runs behind client authentication; `GET /auth/callback/:provider` receives the provider's redirect and has no
 *   authentication pre-handler, because the provider redirects the browser to it. Flow state is kept in an
 *   OAuthFlowStore built on the cache.
 * @param fastify - Fastify instance the routes are registered on
 * @param cache - Cache the OAuth flow store keeps its state in
 * @param channelRepository - Channel repository handed to the OAuth handler
 * @param projectRepository - Project repository handed to the OAuth handler
 */
export async function registerOAuthRoutes(
  fastify: FastifyInstance,
  cache: CachePort,
  channelRepository: ChannelRepository,
  projectRepository: ProjectRepositoryPort
) {
  const handler = new ProviderOAuthHandler(
    new OAuthFlowStore(cache),
    channelRepository,
    projectRepository
  );

  // Requires auth: user must be logged in to initiate an OAuth connection
  fastify.get("/auth/:provider", { preHandler: [requireClientAuth] }, async (request, reply) => {
    return handler.initiateOAuth(request, reply);
  });

  // Public: OAuth providers redirect here with the authorization code
  fastify.get("/auth/callback/:provider", async (request, reply) => {
    return handler.handleCallback(request, reply);
  });
}
