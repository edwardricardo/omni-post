/**
 * @file outboxAdminRoutesAccess.test.ts
 * @description Pins whom the outbox dead-letter routes take for an administrator, through real HTTP
 *   (`fastify.inject`), the real `requireAdminAuth`, the real `TokenService`, which verifies a
 *   bearer token's signature, issuer, audience and kind, and a real `RbacService` over a role store
 *   that holds no role. A customer's access token, an administrator's refresh token and an
 *   unsigned token are each refused on the list, the retry and the resolve with the answer an
 *   unauthenticated administrator receives, and the refusal reads and writes nothing of the
 *   dead-letter and outbox tables.
 * @layer infrastructure
 */
import { describe, it, beforeEach, afterEach, vi, expect } from "vitest";
import jwt from "jsonwebtoken";
import type { RoleRepository } from "@core/domain/repositories/RoleRepository.js";
import type { AdminAuthService } from "../../../src/admin/auth/AdminAuthService.js";
import type { CustomerJwtPayload } from "../../../src/auth/customerJwt.js";
import { buildModelMock, createMockPrismaModule, createStore } from "../helpers/mockPrisma.js";
import { InMemoryAdminUserRepository } from "../helpers/InMemoryAdminUserRepository.js";
import { InMemoryAuditLogRepository } from "../helpers/InMemoryAuditLogRepository.js";

// ─── Mock setup (must precede any import that touches @infra/prisma) ──────────
const { mockPrisma } = createMockPrismaModule();

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
});

// ─── Dynamic imports after mocks ─────────────────────────────────────────────
const Fastify = (await import("fastify")).default;
type FastifyInstance = import("fastify").FastifyInstance;
const { Container } = await import("../../../src/infrastructure/container/Container.js");
const { TOKENS } = await import("../../../src/infrastructure/container/types.js");
const { RbacService } = await import("../../../src/auth/rbacService.js");
const { TokenService } = await import("../../../src/admin/auth/TokenService.js");
const { adminAuthConfig } = await import("../../../src/admin/auth/adminAuthConfig.js");
const { signCustomerAccessToken } = await import("../../../src/auth/customerJwt.js");
const { outboxAdminRoutes } = await import("../../../src/outbox/outboxAdminRoutes.js");
const { registerLiveSessions } = await import("../helpers/sessionStateDouble.js");

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** Every column of `OutboxDeadLetter` (`infra/prisma/schema.prisma`), as a stored row holds them. */
interface DeadLetterRow extends Record<string, unknown> {
  id: string;
  originalEventId: string;
  eventType: string;
  aggregateId: string;
  aggregateType: string;
  payload: unknown;
  failureReason: string;
  retryCount: number;
  firstFailedAt: Date;
  archivedAt: Date;
  resolvedAt: Date | null;
  resolvedBy: string | null;
}

const ENTRY_ID = "dl-1";

function makeDeadLetterRow(overrides: Partial<DeadLetterRow> = {}): DeadLetterRow {
  return {
    id: ENTRY_ID,
    originalEventId: "evt-1",
    eventType: "InboxMessageReceived",
    aggregateId: "msg-0123456789abcdef",
    aggregateType: "SocialMessage",
    payload: { authorName: "Ada Lovelace", text: "Is the launch still on for Friday?" },
    failureReason: "Relay gave up after 5 attempts: connection refused",
    retryCount: 5,
    firstFailedAt: new Date("2026-11-30T10:00:00.000Z"),
    archivedAt: new Date("2026-12-01T10:00:00.000Z"),
    resolvedAt: null,
    resolvedBy: null,
    ...overrides,
  };
}

type RouteName = "list" | "retry" | "resolve";

const ROUTES: Record<RouteName, { method: "GET" | "POST"; url: string }> = {
  list: { method: "GET", url: "/admin/outbox/dead-letter" },
  retry: { method: "POST", url: `/admin/outbox/dead-letter/${ENTRY_ID}/retry` },
  resolve: { method: "POST", url: `/admin/outbox/dead-letter/${ENTRY_ID}/resolve` },
};

/** What a route answered: its status and its parsed body. */
interface Answer {
  status: number;
  body: unknown;
}

/** What `requireAdminAuth` answers a bearer token that is not a valid administrator's access token. */
const UNAUTHENTICATED: Answer = {
  status: 401,
  body: {
    ok: false,
    error: { code: "INVALID_TOKEN", message: "Invalid access token. Please login again." },
  },
};

// ─── Tokens ──────────────────────────────────────────────────────────────────

/** How long each token the suite signs stays unexpired, so expiry never decides a refusal. */
const TOKEN_LIFETIME_SECONDS = 15 * 60;

/** The claims of an administrator's access token, as `TokenService.generateAccessToken` writes them. */
interface AdminAccessClaims {
  sub: string;
  sid: string;
  email: string;
  name: string;
  role: string;
  type: string;
}

function makeAdminAccessClaims(overrides: Partial<AdminAccessClaims> = {}): AdminAccessClaims {
  return {
    sub: "outbox-super-admin",
    sid: "session-1",
    email: "outbox-super-admin@example.com",
    name: "Outbox Super Admin",
    role: "SUPER_ADMIN",
    type: "access",
    ...overrides,
  };
}

type CustomerAccessClaims = Omit<CustomerJwtPayload, "type">;

function makeCustomerAccessClaims(
  overrides: Partial<CustomerAccessClaims> = {}
): CustomerAccessClaims {
  return {
    sub: "customer-owner-1",
    sid: "session-1",
    accountId: "account-1",
    roleId: "customer-role-owner",
    roleName: "OWNER",
    permissions: ["post:create", "post:publish"],
    ...overrides,
  };
}

/** A customer's access token, signed by the customer portal's own signer. */
function customerAccessToken(): string {
  return signCustomerAccessToken(makeCustomerAccessClaims());
}

/** An administrator's refresh token, signed by the token service that signs every admin token. */
function adminRefreshToken(): string {
  return new TokenService().generateRefreshToken("outbox-super-admin", "session-1", false);
}

/**
 * A token with the claims, issuer and audience of a SUPER_ADMIN's access token that carries no
 * signature: only the signature check tells it from a genuine one.
 */
function unsignedAdminToken(): string {
  return jwt.sign(makeAdminAccessClaims(), null, {
    algorithm: "none",
    issuer: adminAuthConfig.jwt.issuer,
    audience: adminAuthConfig.jwt.audience,
    expiresIn: TOKEN_LIFETIME_SECONDS,
  });
}

/** Bearer tokens that are not an administrator's access token, each named by what it is. */
const FOREIGN_TOKENS: ReadonlyArray<readonly [string, () => string]> = [
  ["a customer's access token", customerAccessToken],
  ["an administrator's refresh token", adminRefreshToken],
  ["an unsigned token", unsignedAdminToken],
];

// ─── Store doubles ───────────────────────────────────────────────────────────

let deadLetterStore = createStore();
let outboxEventStore = createStore();
let deadLetters = buildModelMock(deadLetterStore);
let outboxEvents = buildModelMock(outboxEventStore);

/** How many times each operation of the two outbox tables ran. */
function storeCalls(): Record<string, number> {
  return {
    findMany: deadLetters.findMany.mock.calls.length,
    count: deadLetters.count.mock.calls.length,
    findUnique: deadLetters.findUnique.mock.calls.length,
    update: deadLetters.update.mock.calls.length,
    outboxCreate: outboxEvents.create.mock.calls.length,
  };
}

const UNTOUCHED = { findMany: 0, count: 0, findUnique: 0, update: 0, outboxCreate: 0 };

// ─── App ─────────────────────────────────────────────────────────────────────

/**
 * The one method `requireAdminAuth` calls on the administrator auth service, answered as that
 * service answers it: by the token service's own verification.
 */
function adminAuthVerifyingWith(
  tokens: InstanceType<typeof TokenService>
): Pick<AdminAuthService, "verifyAccessToken"> {
  return { verifyAccessToken: (token) => tokens.verifyAccessToken(token) };
}

/**
 * A role store that holds no role. The tokens here name SUPER_ADMIN or no role at all, and the RBAC
 * service grants SUPER_ADMIN every permission on the role's name alone, as it does in the API.
 */
const NO_ROLES: RoleRepository = {
  findByName: async () => null,
  findPermissionNamesByName: async () => [],
  findAllActiveInfo: async () => [],
};

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const container = new Container();
  container.registerInstance(TOKENS.AdminAuthService, adminAuthVerifyingWith(new TokenService()));
  container.registerInstance(
    TOKENS.RbacService,
    new RbacService(new InMemoryAdminUserRepository(), NO_ROLES, new InMemoryAuditLogRepository())
  );
  container.registerInstance(TOKENS.PrismaClient, mockPrisma.prisma);
  // Every session is live, so only the token itself decides a refusal here.
  registerLiveSessions(container);
  app.decorate("container", container);
  await app.register(outboxAdminRoutes);
  await app.ready();
  return app;
}

async function answerOf(app: FastifyInstance, route: RouteName, token: string): Promise<Answer> {
  const response = await app.inject({
    ...ROUTES[route],
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: response.statusCode, body: JSON.parse(response.body) as unknown };
}

/** Calls the list, the retry and the resolve in that order, and returns what each answered. */
async function answersOf(app: FastifyInstance, token: string): Promise<Record<RouteName, Answer>> {
  return {
    list: await answerOf(app, "list", token),
    retry: await answerOf(app, "retry", token),
    resolve: await answerOf(app, "resolve", token),
  };
}

describe("outbox dead-letter routes behind the real administrator authentication", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    deadLetterStore = createStore();
    outboxEventStore = createStore();
    deadLetters = buildModelMock(deadLetterStore);
    outboxEvents = buildModelMock(outboxEventStore);
    Object.assign(mockPrisma.prisma, { outboxDeadLetter: deadLetters, outboxEvent: outboxEvents });
    deadLetterStore.add(makeDeadLetterRow());
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it.each(FOREIGN_TOKENS)(
    "refuses the list, the retry and the resolve with the unauthenticated administrator answer when the bearer token is %s, reading and writing nothing",
    async (_kind, signToken) => {
      const token = signToken();

      const answers = await answersOf(app, token);

      expect(answers).toEqual({
        list: UNAUTHENTICATED,
        retry: UNAUTHENTICATED,
        resolve: UNAUTHENTICATED,
      });
      expect(storeCalls()).toEqual(UNTOUCHED);
    }
  );
});
