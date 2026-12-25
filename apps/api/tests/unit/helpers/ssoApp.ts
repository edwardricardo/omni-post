/**
 * @file ssoApp.ts
 * @description The OIDC sign-on plugin running in Fastify under the real environment module and the
 *   real tenant pre-handler, over a container of doubles: the configuration repository answers one
 *   active configuration.
 *
 *   The suite that calls it neutralises `process.loadEnvFile` with its own hoisted spy, and
 *   replaces `openid-client` only when it wants a double.
 * @layer infrastructure
 */
import fastifyCookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { vi } from "vitest";
import type { AdminUserRepositoryPort } from "@core/domain/repositories/AdminUserRepository.js";
import type {
  OidcConfigurationData,
  OidcConfigurationRepository,
} from "@core/domain/repositories/OidcConfigurationRepository.js";
import { makeApiEnv, makePublicAddressEnv, withEnvironment } from "./publicAddressEnv.js";

/** The account every configuration of these suites belongs to. */
export const ACCOUNT_ID = "3f2b8c1e-6a4d-4e7f-9b0a-5c1d2e3f4a5b";

/**
 * @function callbackOn
 * @description The callback address a protocol's routes must build for the account.
 * @param protocol - The single sign-on protocol.
 * @returns The address on the API's public origin.
 */
export function callbackOn(protocol: "oidc"): string {
  return `${makePublicAddressEnv().API_BASE_URL}/customer/auth/${protocol}/${ACCOUNT_ID}/callback`;
}

/**
 * @function makeOidcConfiguration
 * @description An active OIDC configuration of the account.
 * @param overrides - The fields to replace.
 * @returns The stored configuration.
 */
export function makeOidcConfiguration(
  overrides: Partial<OidcConfigurationData> = {}
): OidcConfigurationData {
  return {
    id: "oidc-configuration-1",
    accountId: ACCOUNT_ID,
    issuerUrl: "https://idp.example.test",
    clientId: "client-1",
    clientSecret: "client-secret-1",
    scopes: ["openid", "email"],
    attributeMapping: { email: "email" },
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

let running: FastifyInstance | undefined;

/**
 * @function closeSsoApp
 * @description Closes the app of the case that ended, for a suite's `afterEach`.
 */
export async function closeSsoApp(): Promise<void> {
  await running?.close();
  running = undefined;
}

/**
 * @function makeSsoApp
 * @description Loads the plugin under an environment the schema accepts and registers it.
 * @param configurations - The stored OIDC configuration, and the administrators' credential store
 *   when a case observes it.
 * @returns The app, ready until `closeSsoApp`, and the OIDC library the plugin loaded.
 */
export async function makeSsoApp(
  configurations: {
    oidc?: OidcConfigurationData;
    administrators?: Pick<AdminUserRepositoryPort, "findCredentialsByEmail">;
  } = {}
): Promise<{ app: FastifyInstance; library: typeof import("openid-client") }> {
  const loaded = await withEnvironment(makeApiEnv(), async () => ({
    oidc: await import("../../../src/auth/oidcRoutes.js"),
    container: await import("../../../src/infrastructure/container/Container.js"),
    tokens: await import("../../../src/infrastructure/container/types.js"),
    library: await import("openid-client"),
  }));
  const { TOKENS } = loaded.tokens;
  const container = new loaded.container.Container();
  for (const token of [
    TOKENS.ConfigureOidcUseCase,
    TOKENS.EnableOidcSsoUseCase,
    TOKENS.DisableOidcSsoUseCase,
    TOKENS.GetOidcConfigurationQuery,
  ]) {
    container.registerInstance(token, {});
  }
  const oidcRepository: Pick<OidcConfigurationRepository, "findByAccountId"> = {
    findByAccountId: vi.fn(async () => configurations.oidc ?? makeOidcConfiguration()),
  };
  container.registerInstance(TOKENS.OidcConfigurationRepository, oidcRepository);
  const { administrators } = configurations;
  if (administrators !== undefined) {
    container.registerInstance(TOKENS.AdminUserRepository, administrators);
  }
  const app = Fastify({ logger: false });
  running = app;
  app.decorate("container", container);
  // The API registers the plugin, so a route of this app can set a cookie as it could there.
  await app.register(fastifyCookie);
  await app.register(loaded.oidc.oidcRoutes);
  await app.ready();
  return { app, library: loaded.library };
}
