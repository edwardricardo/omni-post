/**
 * @file preAuthSsoTenantIsolation.integration.test.ts
 * @layer infrastructure
 * @description MERGE-BLOCKING two-tenant integration proof for the two public
 *   OIDC routes that derive their tenant from the `:accountId` path param via
 *   `makeTenantParamPreHandler`. Drives the live `oidcRoutes` public flows THROUGH HTTP (`app.inject`) against a REAL database with two
 *   tenants (A, B), proving the param-derived tenant seam on every route:
 *
 *   OIDC — `/customer/auth/oidc/:accountId/{login,callback}`:
 *   - callback for the URL account reads that account's own `oidcConfiguration`
 *     (reaching the "Missing state parameter" 400), while a foreign account that
 *     has no config resolves to 404 — one account cannot surface another's config;
 *   - login/callback for an absent account resolve to 404, never a 500.
 *
 *   The config repository runs on the guarded client, wired exactly like
 *   production. The public routes carry no auth, so the preHandler seam is the
 *   only thing that binds a tenant context for the enrolled read; a 500 on any of
 *   these would be a `TenantContextMissingError` the seam is here to prevent.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { type PrismaClient } from "@infra/prisma";
import { createSeedPrismaClient } from "./helpers/seedPrismaClient.js";
import { tenantGuardWithGucBindingExtension } from "@infra/prisma/extensions/tenantGucBinding.js";
import { getTenantContext, getSystemContext } from "../../src/security/tenantContext.js";
import { Container } from "../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../src/infrastructure/container/types.js";
import { PrismaOidcConfigurationRepository } from "../../src/infrastructure/repositories/PrismaOidcConfigurationRepository.js";
import { EncryptionService } from "../../src/security/EncryptionService.js";
import { oidcRoutes } from "../../src/auth/oidcRoutes.js";

const TAG = `preauth-sso-${Date.now()}`;

interface SeededTenant {
  accountId: string;
}

/** Inert instance for a DI token the public SSO routes never invoke. */
function inertToken(): object {
  return {};
}

describe("Public SSO (OIDC) — two-tenant isolation across both param-seam routes (MERGE-BLOCKING)", () => {
  let base: PrismaClient;
  let app: FastifyInstance;

  // Explicit key so the OIDC repo can round-trip the seeded clientSecret without
  // depending on the ambient PLATFORM_ENCRYPTION_KEY.
  const encryption = new EncryptionService({
    activeKeyBase64: randomBytes(32).toString("base64"),
    activeKeyVersion: 1,
    priorKeys: new Map(),
  });

  let tenantA: SeededTenant;
  let tenantB: SeededTenant;

  async function seedAccount(name: string): Promise<string> {
    const account = await base.account.create({
      data: {
        name: `${TAG}-${name}`,
        email: `${TAG}-${name}-${randomUUID()}@test.local`,
        slug: `${TAG}-${name}-${randomUUID()}`,
      },
    });
    return account.id;
  }

  async function seedOidc(accountId: string, name: string): Promise<void> {
    const encrypted = encryption.encrypt("client-secret", {
      fieldName: "OidcConfiguration.clientSecret",
      recordId: accountId,
    });
    await base.oidcConfiguration.create({
      data: {
        accountId,
        issuerUrl: `https://idp-${name}.example/oidc`,
        clientId: `${TAG}-client-${name}`,
        clientSecretCiphertext: encrypted.encryptedValue,
        clientSecretIv: encrypted.iv,
        clientSecretAuthTag: encrypted.authTag,
        clientSecretKeyVersion: encrypted.keyVersion,
        scopes: ["openid", "email"],
        attributeMapping: { email: "email" },
        isActive: true,
      },
    });
  }

  before(async () => {
    base = createSeedPrismaClient();

    // Tenant A carries an OIDC config and tenant B none, so the routes prove that
    // B cannot surface A's oidcConfiguration — a scoped 404, never a leak.
    const accountA = await seedAccount("A");
    await seedOidc(accountA, "A");
    tenantA = { accountId: accountA };

    const accountB = await seedAccount("B");
    tenantB = { accountId: accountB };

    const guarded = base.$extends(
      tenantGuardWithGucBindingExtension(base, { getTenantContext, getSystemContext })
    ) as unknown as PrismaClient;

    const container = new Container();
    container.registerInstance(
      TOKENS.OidcConfigurationRepository,
      new PrismaOidcConfigurationRepository(guarded, encryption)
    );
    // Tokens the plugins resolve at registration but the public routes never
    // invoke — inert instances keep plugin registration happy.
    container.registerInstance(TOKENS.ConfigureOidcUseCase, inertToken());
    container.registerInstance(TOKENS.EnableOidcSsoUseCase, inertToken());
    container.registerInstance(TOKENS.DisableOidcSsoUseCase, inertToken());
    container.registerInstance(TOKENS.GetOidcConfigurationQuery, inertToken());

    app = Fastify();
    app.decorate("container", container);
    await app.register(oidcRoutes);
    await app.ready();
  });

  after(async () => {
    await app?.close();
    const accountIds = [tenantA.accountId, tenantB.accountId];
    await base.oidcConfiguration
      .deleteMany({ where: { accountId: { in: accountIds } } })
      .catch(() => undefined);
    await base.account.deleteMany({ where: { id: { in: accountIds } } }).catch(() => undefined);
    await base.$disconnect();
  });

  // ── OIDC login ───────────────────────────────────────────────────────────────

  it("OIDC login: absent config resolves to a scoped 404, never a 500 context-miss", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/customer/auth/oidc/${randomUUID()}/login`,
    });

    assert.strictEqual(
      res.statusCode,
      404,
      "absent config must be a scoped 404, not a context-miss"
    );
  });

  it("OIDC login: an account without OIDC config cannot surface another account's config (404)", async () => {
    // B has SAML but no OIDC config; A does. B's OIDC login must scope to B and
    // find nothing — never leak A's oidcConfiguration.
    const res = await app.inject({
      method: "GET",
      url: `/customer/auth/oidc/${tenantB.accountId}/login`,
    });

    assert.strictEqual(res.statusCode, 404, "B must not see A's oidcConfiguration");
  });

  // ── OIDC callback ────────────────────────────────────────────────────────────

  it("OIDC callback: reads A's own oidcConfiguration under a bound context (reaches Missing state 400)", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/customer/auth/oidc/${tenantA.accountId}/callback`,
    });

    // The scoped read finds A's config (past the 404) under a bound context, so
    // the handler reaches the state check and fails with 400 — proving the read
    // succeeded (no context-miss) and read A's own config.
    assert.strictEqual(
      res.statusCode,
      400,
      "A's callback must reach the state check, not context-miss"
    );
    const body = res.json() as { error?: string };
    assert.strictEqual(body.error, "Missing state parameter");
  });

  it("OIDC callback: an account without OIDC config cannot surface another account's config (404)", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/customer/auth/oidc/${tenantB.accountId}/callback`,
    });

    assert.strictEqual(res.statusCode, 404, "B must not see A's oidcConfiguration");
  });

  it("OIDC callback: absent config resolves to a scoped 404, never a 500 context-miss", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/customer/auth/oidc/${randomUUID()}/callback`,
    });

    assert.strictEqual(
      res.statusCode,
      404,
      "absent config must be a scoped 404, not a context-miss"
    );
  });
});
