/**
 * @file ssoApp.ts
 * @description The two single sign-on plugins running in Fastify under the real environment module
 *   and the real tenant pre-handler, over a container of doubles: the configuration repositories
 *   answer one active configuration per protocol, and the sign-in finds no member, so a callback
 *   that accepts an answer ends in the provisioning answer.
 *
 *   The suite that calls it neutralises `process.loadEnvFile` with its own hoisted spy, and
 *   replaces `openid-client` only when it wants a double.
 * @layer infrastructure
 */
import Fastify, { type FastifyInstance } from "fastify";
import { vi } from "vitest";
import type {
  OidcConfigurationData,
  OidcConfigurationRepository,
} from "@core/domain/repositories/OidcConfigurationRepository.js";
import type {
  SamlConfigurationData,
  SamlConfigurationRepository,
} from "@core/domain/repositories/SamlConfigurationRepository.js";
import { makeApiEnv, makePublicAddressEnv, withEnvironment } from "./publicAddressEnv.js";

/** The account every configuration of these suites belongs to. */
export const ACCOUNT_ID = "3f2b8c1e-6a4d-4e7f-9b0a-5c1d2e3f4a5b";

/**
 * @function callbackOn
 * @description The callback address a protocol's routes must build for the account.
 * @param protocol - The single sign-on protocol.
 * @returns The address on the API's public origin.
 */
export function callbackOn(protocol: "oidc" | "saml"): string {
  return `${makePublicAddressEnv().API_BASE_URL}/auth/${protocol}/${ACCOUNT_ID}/callback`;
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

/**
 * @function makeSamlConfiguration
 * @description An active SAML configuration of the account. The library reads its certificate only
 *   to check an answer's signature.
 * @param overrides - The fields to replace.
 * @returns The stored configuration.
 */
export function makeSamlConfiguration(
  overrides: Partial<SamlConfigurationData> = {}
): SamlConfigurationData {
  return {
    id: "saml-configuration-1",
    accountId: ACCOUNT_ID,
    entityId: `https://sp.example.test/saml/${ACCOUNT_ID}`,
    idpEntityId: "https://idp.example.test/entity",
    idpSsoUrl: "https://idp.example.test/sso",
    idpCertificate: "IDP-CERTIFICATE-FOR-TESTS",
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
 * @description Loads both plugins under an environment the schema accepts and registers them.
 * @param configurations - The stored configuration of each protocol.
 * @returns The app, ready until `closeSsoApp`, and the OIDC library the plugin loaded.
 */
export async function makeSsoApp(
  configurations: { oidc?: OidcConfigurationData; saml?: SamlConfigurationData } = {}
): Promise<{ app: FastifyInstance; library: typeof import("openid-client") }> {
  const loaded = await withEnvironment(makeApiEnv(), async () => ({
    oidc: await import("../../../src/auth/oidcRoutes.js"),
    saml: await import("../../../src/auth/samlRoutes.js"),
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
    TOKENS.ConfigureSamlUseCase,
    TOKENS.EnableSsoUseCase,
    TOKENS.DisableSsoUseCase,
    TOKENS.GetSamlConfigurationQuery,
  ]) {
    container.registerInstance(token, {});
  }
  const oidcRepository: Pick<OidcConfigurationRepository, "findByAccountId"> = {
    findByAccountId: vi.fn(async () => configurations.oidc ?? makeOidcConfiguration()),
  };
  const samlRepository: Pick<SamlConfigurationRepository, "findByAccountId"> = {
    findByAccountId: vi.fn(async () => configurations.saml ?? makeSamlConfiguration()),
  };
  container.registerInstance(TOKENS.OidcConfigurationRepository, oidcRepository);
  container.registerInstance(TOKENS.SamlConfigurationRepository, samlRepository);
  container.registerInstance(TOKENS.AuthService, {
    login: vi.fn(async () => ({ ok: false, error: new Error("no member") })),
  });
  const app = Fastify({ logger: false });
  running = app;
  app.decorate("container", container);
  await app.register(loaded.oidc.oidcRoutes);
  await app.register(loaded.saml.samlRoutes);
  await app.ready();
  return { app, library: loaded.library };
}
