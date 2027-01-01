/**
 * @file rbacRoleWrites.test.ts
 * @description Route-level boundary for the four role-write routes of the RBAC plugin: create a
 *   role, update its metadata, replace its permissions, delete it. The real plugin runs behind
 *   the real `requireAdminAuth` and `requirePermission`, over the real `RoleManagementService`,
 *   the real `RbacCacheInvalidatorAdapter` and the real `RbacService` with an in-memory shared
 *   cache; only the role store and the token check are fixtures. So what an administrator
 *   receives is pinned, and so is what the next permission check grants after a write: a
 *   permission taken away from a role is refused on the next request although an earlier
 *   request cached the grant, and another role's cached grant stays.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { err, ok } from "@shared/types";
import type { RoleManagementRepository } from "@core/domain/repositories/RoleManagementRepository.js";
import type { RoleRepository } from "@core/domain/repositories/RoleRepository.js";
import type { AdminUserRepositoryPort } from "@core/domain/repositories/AdminUserRepository.js";
import { Permission } from "@core/domain/auth/Permission.js";
import { InMemoryCacheAdapter } from "../../../../../packages/adapters/cache-redis/src/in-memory-cache-adapter.js";
import { InMemoryAuditLogRepository } from "../helpers/InMemoryAuditLogRepository.js";
import { createFakeLoggerPort } from "../helpers/fakeLoggerPort.js";

vi.mock("../../../src/lib/logger.js", () => {
  const noop = vi.fn();
  const noopLogger = {
    info: noop,
    warn: noop,
    error: noop,
    debug: noop,
    trace: noop,
    fatal: noop,
    child: () => noopLogger,
  };
  return { logger: noopLogger, authLogger: noopLogger, createLogger: () => noopLogger };
});

const Fastify = (await import("fastify")).default;
const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");
const { rbacRoutes } = await import("../../../src/auth/rbacRoutes.js");
const { RbacService } = await import("../../../src/auth/rbacService.js");
const { RbacCacheInvalidatorAdapter } =
  await import("../../../src/auth/RbacCacheInvalidatorAdapter.js");
const { RoleManagementService } = await import("@core/auth/RoleManagementService.js");
const { Container } = await import("../../../src/infrastructure/container/Container.js");
const { TOKENS } = await import("../../../src/infrastructure/container/types.js");
const { FIXTURE_SESSION_ID, administratorHeaders, holdsFixtureCsrfToken, registerLiveSessions } =
  await import("../helpers/sessionStateDouble.js");

const CREATED_AT = new Date("2026-11-02T08:00:00.000Z");

/** One stored role, as the store holds it. */
interface StoredRole {
  id: string;
  name: string;
  description: string;
  level: number;
  isSystem: boolean;
  isActive: boolean;
  permissions: string[];
  userCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A role with defaults first and the test's fields last. */
function makeRole(overrides: Partial<StoredRole> & Pick<StoredRole, "id" | "name">): StoredRole {
  return {
    description: `The ${overrides.name} role`,
    level: 30,
    isSystem: false,
    isActive: true,
    permissions: [],
    userCount: 0,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  };
}

const SUPER_ADMIN_ROLE = makeRole({
  id: "role-super-admin",
  name: "SUPER_ADMIN",
  level: 100,
  isSystem: true,
  userCount: 1,
});
const SUPPORT_ROLE = makeRole({
  id: "role-support",
  name: "SUPPORT",
  level: 20,
  isSystem: true,
  permissions: [Permission.USER_READ],
  userCount: 2,
});
const REVIEWER_ROLE = makeRole({
  id: "role-reviewer",
  name: "REVIEWER",
  permissions: [Permission.USER_READ, Permission.ANALYTICS_READ],
  userCount: 1,
});
const DRAFTS_ROLE = makeRole({
  id: "role-drafts",
  name: "DRAFTS",
  permissions: [Permission.ANALYTICS_READ],
});

/** The access tokens the fixture issued, each naming an administrator, a session and a role. */
const SIGNED: Record<string, { sub: string; sid: string; role: string }> = {
  "token-super-admin": { sub: "admin-super", sid: FIXTURE_SESSION_ID, role: "SUPER_ADMIN" },
  "token-support": { sub: "admin-support", sid: FIXTURE_SESSION_ID, role: "SUPPORT" },
  "token-reviewer": { sub: "admin-reviewer", sid: FIXTURE_SESSION_ID, role: "REVIEWER" },
};

/**
 * The role store behind both ports over one map: the role-management side the writes go
 * through, and the permission reader the permission checks go through. Each read hands out a
 * copy, so a cached value can only change through the cache.
 */
function makeRoleStore(seed: StoredRole[]) {
  const roles = new Map(
    seed.map((role) => [role.id, { ...role, permissions: [...role.permissions] }])
  );
  const permissionReads: string[] = [];
  const byName = (name: string) => [...roles.values()].find((role) => role.name === name) ?? null;
  const detail = (role: StoredRole) => ({ ...role, permissions: [...role.permissions] });
  const summary = (role: StoredRole) => ({
    id: role.id,
    name: role.name,
    isSystem: role.isSystem,
    userCount: role.userCount,
  });
  const write = (id: string, patch: Partial<StoredRole>) => {
    const current = roles.get(id);
    if (!current) return err("DATABASE_ERROR" as const);
    const next = { ...current, ...patch, updatedAt: new Date() };
    roles.set(id, next);
    return ok(detail(next));
  };

  const management: RoleManagementRepository = {
    findByName: async (name) => {
      const role = byName(name);
      return ok(role ? summary(role) : null);
    },
    findSummaryById: async (id) => {
      const role = roles.get(id);
      return ok(role ? summary(role) : null);
    },
    findDetailById: async (id) => {
      const role = roles.get(id);
      return ok(role ? detail(role) : null);
    },
    create: async (input) => {
      const role = makeRole({
        id: `role-${input.name.toLowerCase()}`,
        name: input.name,
        description: input.description,
        level: input.level,
        permissions: [...input.permissions],
      });
      roles.set(role.id, role);
      return ok(detail(role));
    },
    update: async (id, fields) => write(id, fields),
    replacePermissions: async (id, permissions) => write(id, { permissions: [...permissions] }),
    delete: async (id) => {
      roles.delete(id);
      return ok(undefined);
    },
  };

  const reader: RoleRepository = {
    findByName: async () => null,
    findPermissionNamesByName: async (name) => {
      permissionReads.push(name);
      return [...(byName(name)?.permissions ?? [])];
    },
    findAllActiveInfo: async () => [],
  };

  return {
    management,
    reader,
    permissionReads,
    read: (id: string) => roles.get(id),
  };
}

/** The plugin over the real services, the in-memory cache and the role store. */
async function makeHarness() {
  const store = makeRoleStore([SUPER_ADMIN_ROLE, SUPPORT_ROLE, REVIEWER_ROLE, DRAFTS_ROLE]);
  const rbacService = new RbacService(
    {} as AdminUserRepositoryPort,
    store.reader,
    new InMemoryAuditLogRepository(),
    new InMemoryCacheAdapter()
  );
  const roleManagement = new RoleManagementService(
    store.management,
    new RbacCacheInvalidatorAdapter(rbacService),
    createFakeLoggerPort()
  );
  const adminAuth = {
    verifyAccessToken: (token: string) => {
      const signed = SIGNED[token];
      return signed
        ? ok({ ...signed, email: `${signed.sub}@rbac.test`, name: signed.sub, type: "access" })
        : err("INVALID_TOKEN");
    },
    holdsCsrfToken: holdsFixtureCsrfToken,
  };

  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const container = new Container();
  container.registerInstance(TOKENS.AdminAuthService, adminAuth);
  container.registerInstance(TOKENS.RbacService, rbacService);
  container.registerInstance(TOKENS.RoleManagementService, roleManagement);
  registerLiveSessions(container);
  app.decorate("container", container);
  await app.register(rbacRoutes);
  await app.ready();
  return { app, store };
}

type Harness = Awaited<ReturnType<typeof makeHarness>>;

let harness: Harness | undefined;

/** Builds the harness the test runs on and keeps it so `afterEach` closes it. */
async function arrange(): Promise<Harness> {
  harness = await makeHarness();
  return harness;
}

/** A request on the harness, signed with the named access token. */
async function send(
  target: Harness,
  token: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  payload?: Record<string, unknown>
) {
  const res = await target.app.inject({
    method,
    url,
    headers: administratorHeaders(token),
    ...(payload !== undefined && { payload }),
  });
  return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
}

/** The role the response body carries. */
function roleOf(body: Record<string, unknown>): Record<string, unknown> {
  return (body.data as { role: Record<string, unknown> }).role;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// Closed here rather than at the end of each case, so a failed assertion does not leave it open.
afterEach(async () => {
  await harness?.app.close();
  harness = undefined;
});

describe("the permission every role-write route requires", () => {
  it.each([
    {
      method: "POST" as const,
      route: "/admin/rbac/roles",
      url: "/admin/rbac/roles",
      payload: { name: "ESCALATED", description: "", level: 99, permissions: [] },
    },
    {
      method: "PUT" as const,
      route: "/admin/rbac/roles/:roleId",
      url: `/admin/rbac/roles/${SUPPORT_ROLE.id}`,
      payload: { level: 99 },
    },
    {
      method: "PUT" as const,
      route: "/admin/rbac/roles/:roleId/permissions",
      url: `/admin/rbac/roles/${SUPPORT_ROLE.id}/permissions`,
      payload: { permissions: [Permission.USER_MANAGE_ROLES] },
    },
    {
      method: "DELETE" as const,
      route: "/admin/rbac/roles/:roleId",
      url: `/admin/rbac/roles/${DRAFTS_ROLE.id}`,
    },
  ])(
    "refuses $method $route to an administrator whose role lacks user:manage_roles, and no role changes",
    async ({ method, url, payload }) => {
      const target = await arrange();

      const res = await send(target, "token-support", method, url, payload);

      expect(res.status).toBe(403);
      expect(res.body.error).toEqual({
        code: "PERMISSION_DENIED",
        message: `Required permissions: ${Permission.USER_MANAGE_ROLES}`,
      });
      expect(target.store.read("role-escalated")).toBeUndefined();
      expect(target.store.read(SUPPORT_ROLE.id)).toEqual(SUPPORT_ROLE);
      expect(target.store.read(DRAFTS_ROLE.id)).toEqual(DRAFTS_ROLE);
    }
  );
});

describe("POST /admin/rbac/roles", () => {
  it("creates the role a super administrator names and answers 201 with it", async () => {
    const target = await arrange();

    const res = await send(target, "token-super-admin", "POST", "/admin/rbac/roles", {
      name: "CAMPAIGN_REVIEWER",
      description: "Reviews campaigns",
      level: 40,
      permissions: [Permission.ANALYTICS_READ],
    });

    expect(res.status).toBe(201);
    expect(roleOf(res.body)).toMatchObject({
      name: "CAMPAIGN_REVIEWER",
      description: "Reviews campaigns",
      level: 40,
      isSystem: false,
      permissions: [Permission.ANALYTICS_READ],
    });
    expect(target.store.read("role-campaign_reviewer")?.permissions).toEqual([
      Permission.ANALYTICS_READ,
    ]);
  });

  it("refuses a permission the catalogue does not hold with 400, and creates no role", async () => {
    const target = await arrange();

    const res = await send(target, "token-super-admin", "POST", "/admin/rbac/roles", {
      name: "INVENTED",
      description: "",
      level: 10,
      permissions: ["secrets:view_all"],
    });

    expect(res).toEqual({
      status: 400,
      body: { ok: false, error: "One or more invalid permissions" },
    });
    expect(target.store.read("role-invented")).toBeUndefined();
  });

  it("answers 409 when another role already holds the name", async () => {
    const target = await arrange();

    const res = await send(target, "token-super-admin", "POST", "/admin/rbac/roles", {
      name: DRAFTS_ROLE.name,
      description: "",
      level: 10,
      permissions: [],
    });

    expect(res).toEqual({
      status: 409,
      body: { ok: false, error: "A role with this name already exists" },
    });
  });
});

describe("PUT /admin/rbac/roles/:roleId", () => {
  it("updates the description and the level of a custom role and answers the role", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "token-super-admin",
      "PUT",
      `/admin/rbac/roles/${DRAFTS_ROLE.id}`,
      {
        description: "Drafts only",
        level: 12,
      }
    );

    expect(res.status).toBe(200);
    expect(roleOf(res.body)).toMatchObject({
      name: "DRAFTS",
      description: "Drafts only",
      level: 12,
    });
    expect(target.store.read(DRAFTS_ROLE.id)).toMatchObject({
      description: "Drafts only",
      level: 12,
    });
  });

  it("refuses to change the level of SUPER_ADMIN with 403, and the level stays", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "token-super-admin",
      "PUT",
      `/admin/rbac/roles/${SUPER_ADMIN_ROLE.id}`,
      { level: 1 }
    );

    expect(res).toEqual({
      status: 403,
      body: { ok: false, error: "Cannot modify SUPER_ADMIN role level" },
    });
    expect(target.store.read(SUPER_ADMIN_ROLE.id)?.level).toBe(100);
  });
});

describe("PUT /admin/rbac/roles/:roleId/permissions", () => {
  it("replaces the permissions of a custom role and answers the role with them", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "token-super-admin",
      "PUT",
      `/admin/rbac/roles/${DRAFTS_ROLE.id}/permissions`,
      { permissions: [Permission.AUDIT_READ, Permission.ANALYTICS_EXPORT] }
    );

    expect(res.status).toBe(200);
    expect(roleOf(res.body).permissions).toEqual([
      Permission.AUDIT_READ,
      Permission.ANALYTICS_EXPORT,
    ]);
    expect(target.store.read(DRAFTS_ROLE.id)?.permissions).toEqual([
      Permission.AUDIT_READ,
      Permission.ANALYTICS_EXPORT,
    ]);
  });

  it("refuses a permission taken away from a role on the next request, although an earlier request cached the grant", async () => {
    const target = await arrange();
    const before = await send(target, "token-reviewer", "GET", "/admin/rbac/roles");

    await send(
      target,
      "token-super-admin",
      "PUT",
      `/admin/rbac/roles/${REVIEWER_ROLE.id}/permissions`,
      {
        permissions: [Permission.ANALYTICS_READ],
      }
    );
    const after = await send(target, "token-reviewer", "GET", "/admin/rbac/roles");

    expect(before.status).toBe(200);
    expect(after.status).toBe(403);
  });

  it("keeps another role's cached grant when one role's permissions change", async () => {
    const target = await arrange();
    await send(target, "token-support", "GET", "/admin/rbac/roles");
    await send(target, "token-reviewer", "GET", "/admin/rbac/roles");

    await send(
      target,
      "token-super-admin",
      "PUT",
      `/admin/rbac/roles/${REVIEWER_ROLE.id}/permissions`,
      {
        permissions: [Permission.ANALYTICS_READ],
      }
    );
    const support = await send(target, "token-support", "GET", "/admin/rbac/roles");

    expect(support.status).toBe(200);
    expect(target.store.permissionReads.filter((name) => name === "SUPPORT")).toEqual(["SUPPORT"]);
  });

  it("refuses to change the permissions of SUPER_ADMIN with 403", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "token-super-admin",
      "PUT",
      `/admin/rbac/roles/${SUPER_ADMIN_ROLE.id}/permissions`,
      { permissions: [] }
    );

    expect(res).toEqual({
      status: 403,
      body: { ok: false, error: "Cannot modify SUPER_ADMIN permissions" },
    });
  });
});

describe("DELETE /admin/rbac/roles/:roleId", () => {
  it("deletes a custom role no administrator holds", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "token-super-admin",
      "DELETE",
      `/admin/rbac/roles/${DRAFTS_ROLE.id}`
    );

    expect(res).toEqual({
      status: 200,
      body: { ok: true, data: { message: "Role deleted successfully" } },
    });
    expect(target.store.read(DRAFTS_ROLE.id)).toBeUndefined();
  });

  it("refuses to delete a system role with 403, and the role stays", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "token-super-admin",
      "DELETE",
      `/admin/rbac/roles/${SUPPORT_ROLE.id}`
    );

    expect(res).toEqual({ status: 403, body: { ok: false, error: "Cannot delete a system role" } });
    expect(target.store.read(SUPPORT_ROLE.id)).toEqual(SUPPORT_ROLE);
  });

  it("refuses to delete a role administrators hold with 409, and the role stays", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "token-super-admin",
      "DELETE",
      `/admin/rbac/roles/${REVIEWER_ROLE.id}`
    );

    expect(res).toEqual({
      status: 409,
      body: { ok: false, error: "Cannot delete a role with assigned users" },
    });
    expect(target.store.read(REVIEWER_ROLE.id)).toEqual(REVIEWER_ROLE);
  });
});
