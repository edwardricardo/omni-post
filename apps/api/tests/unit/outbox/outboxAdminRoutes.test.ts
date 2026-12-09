/**
 * @file outboxAdminRoutes.test.ts
 * @description Pins the outbox dead-letter routes through real HTTP (`fastify.inject`), the real
 *   `requirePermission` and a real `RbacService` over the in-memory role store. Who reaches them:
 *   the list asks for `system:monitor`, the retry and the resolve for `system:configure`, the two
 *   independent of each other; a stored permission outside the catalog grants nothing; a request
 *   with no bearer token is refused as every unauthenticated admin request is; and a refusal reads
 *   and writes nothing of the dead-letter table. What the list sends: exactly the seven columns
 *   the administrator's page shows, selected in the query, with the pagination it had. And the
 *   retry still sends the stored payload back to the outbox. The bearer token is decoded without
 *   verifying its signature (`createAdminAuthMock`), so its `role` claim drives the permission
 *   check against the stored roles.
 * @layer infrastructure
 */
import { describe, it, beforeEach, afterEach, vi, expect } from "vitest";
import { buildModelMock, createMockPrismaModule, createStore } from "../helpers/mockPrisma.js";
import { InMemoryAuditLogRepository } from "../helpers/InMemoryAuditLogRepository.js";

// ─── Mock setup (must precede any import that touches @infra/prisma) ──────────
const { mockPrisma, stores } = createMockPrismaModule();

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
});

vi.mock("../../../src/admin/auth/adminAuthMiddleware.js", async () => {
  const { createAdminAuthMock } = await import("../helpers/mockAuthMiddleware.js");
  return createAdminAuthMock();
});

// ─── Dynamic imports after mocks ─────────────────────────────────────────────
const Fastify = (await import("fastify")).default;
type FastifyInstance = import("fastify").FastifyInstance;
const { Container } = await import("../../../src/infrastructure/container/Container.js");
const { TOKENS } = await import("../../../src/infrastructure/container/types.js");
const { RbacService } = await import("../../../src/auth/rbacService.js");
const { PrismaAdminUserRepository } =
  await import("../../../src/infrastructure/repositories/PrismaAdminUserRepository.js");
const { PrismaRoleRepository } =
  await import("../../../src/infrastructure/repositories/PrismaRoleRepository.js");
const { generateAdminToken } = await import("../admin/adminTestHelper.js");
const { outboxAdminRoutes } = await import("../../../src/outbox/outboxAdminRoutes.js");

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

/** The columns the administrator's page reads of an entry, the only ones the list may send. */
const PAGE_COLUMNS = [
  "id",
  "eventType",
  "aggregateId",
  "failureReason",
  "retryCount",
  "firstFailedAt",
  "archivedAt",
] as const;

/** An inbox event's payload: a person's name and the text of their social message. */
const PERSONAL_PAYLOAD = {
  authorName: "Ada Lovelace",
  text: "Is the launch still on for Friday? I need to tell my team.",
};

function makeDeadLetterRow(overrides: Partial<DeadLetterRow> = {}): DeadLetterRow {
  return {
    id: ENTRY_ID,
    originalEventId: "evt-1",
    eventType: "InboxMessageReceived",
    aggregateId: "msg-0123456789abcdef",
    aggregateType: "SocialMessage",
    payload: PERSONAL_PAYLOAD,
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

/** What a route answered: its status, and the error code of its body when it refused. */
interface Answer {
  status: number;
  code: string | null;
}

const ALLOWED: Answer = { status: 200, code: null };
const DENIED: Answer = { status: 403, code: "PERMISSION_DENIED" };
const UNAUTHENTICATED: Answer = { status: 401, code: "INVALID_TOKEN" };

// ─── Store doubles ───────────────────────────────────────────────────────────

/** Keeps the columns a Prisma scalar `select` names, as the database returns them. */
function pickSelected(
  row: Record<string, unknown>,
  select: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!select) return row;
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, wanted]) => wanted === true)
      .map(([column]) => [column, row[column]])
  );
}

/**
 * The dead-letter table: the shared in-memory model, whose `findMany` also applies a scalar
 * `select` the way Prisma does, so a reply can only carry the columns its query asked for.
 */
function makeDeadLetterModel(store: ReturnType<typeof createStore>) {
  const model = buildModelMock(store);
  const readRows = model.findMany;
  return {
    ...model,
    findMany: vi.fn(async (args: Parameters<typeof readRows>[0] = {}) => {
      const rows = await readRows(args);
      return rows.map((row) => pickSelected(row, args.select));
    }),
  };
}

let deadLetterStore = createStore();
let outboxEventStore = createStore();
let deadLetters = makeDeadLetterModel(deadLetterStore);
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

// ─── Roles and tokens ────────────────────────────────────────────────────────

/** Stores a role that holds exactly `permissions`, as its role row and its permission rows. */
function storeRole(name: string, permissions: readonly string[]): void {
  const roleId = `role-${name.toLowerCase()}`;
  stores.role.add({
    id: roleId,
    name,
    description: `Test role ${name}`,
    level: 20,
    isSystem: false,
    isActive: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  permissions.forEach((permission, index) => {
    stores.rolePermission.add({
      id: `rp-${roleId}-${index}`,
      roleId,
      permission,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
  });
}

/** Removes every role a test stored, keeping the seeded system roles. */
function removeStoredRoles(): void {
  const testRoleIds = new Set(
    stores.role
      .all()
      .filter((role) => role.isSystem !== true)
      .map((role) => role.id as string)
  );
  for (const permission of stores.rolePermission.all()) {
    if (testRoleIds.has(permission.roleId as string)) {
      stores.rolePermission.remove(permission.id as string);
    }
  }
  for (const roleId of testRoleIds) stores.role.remove(roleId);
}

function tokenFor(role: string): string {
  return generateAdminToken({
    id: `outbox-${role.toLowerCase()}`,
    email: `outbox-${role.toLowerCase()}@example.com`,
    name: `Outbox ${role}`,
    role,
  });
}

// ─── App ─────────────────────────────────────────────────────────────────────

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const container = new Container();
  container.registerInstance(
    TOKENS.RbacService,
    new RbacService(
      new PrismaAdminUserRepository(mockPrisma.prisma as never),
      new PrismaRoleRepository(mockPrisma.prisma as never),
      new InMemoryAuditLogRepository()
    )
  );
  container.registerInstance(TOKENS.PrismaClient, mockPrisma.prisma);
  app.decorate("container", container);
  await app.register(outboxAdminRoutes);
  await app.ready();
  return app;
}

async function answerOf(
  app: FastifyInstance,
  route: RouteName,
  token: string | undefined
): Promise<Answer> {
  const response = await app.inject({
    ...ROUTES[route],
    ...(token !== undefined && { headers: { authorization: `Bearer ${token}` } }),
  });
  const body = JSON.parse(response.body) as { error?: { code?: string } };
  return { status: response.statusCode, code: body.error?.code ?? null };
}

/** Calls the list, the retry and the resolve in that order, and returns what each answered. */
async function answersOf(
  app: FastifyInstance,
  token: string | undefined
): Promise<Record<RouteName, Answer>> {
  return {
    list: await answerOf(app, "list", token),
    retry: await answerOf(app, "retry", token),
    resolve: await answerOf(app, "resolve", token),
  };
}

/** The scalar `select` that names exactly the columns the page shows. */
const PAGE_SELECT = Object.fromEntries(PAGE_COLUMNS.map((column) => [column, true]));

/** What the list sends of a stored row: the page's columns, each date as JSON writes it. */
function listEntryOf(row: DeadLetterRow): Record<string, unknown> {
  return Object.fromEntries(
    PAGE_COLUMNS.map((column) => {
      const value: unknown = row[column];
      return [column, value instanceof Date ? value.toISOString() : value];
    })
  );
}

/**
 * Parameters a caller may add to the list's query string, each with a value that names a column
 * of the stored row the list never sends.
 */
const LIST_QUERY_ADDITIONS: ReadonlyArray<readonly [string, string]> = [
  ["select", "payload"],
  ["include", "payload"],
  ["fields", "payload,resolvedBy"],
  ["sort", "originalEventId"],
  ["where", "aggregateType"],
];

/**
 * Stored spellings of the two system permissions that differ from the catalog's exact value: in
 * another case, with surrounding spaces, and as the enum's key name.
 */
const NEAR_MISS_PERMISSIONS = [
  "SYSTEM:MONITOR",
  "SYSTEM:CONFIGURE",
  " system:monitor ",
  " system:configure ",
  "SYSTEM_MONITOR",
  "SYSTEM_CONFIGURE",
] as const;

/** The status and the headers that describe a reply's body, which a HEAD reply shares with GET's. */
function replyHeadOf(response: Awaited<ReturnType<FastifyInstance["inject"]>>) {
  return {
    status: response.statusCode,
    contentType: response.headers["content-type"],
    contentLength: response.headers["content-length"],
  };
}

describe("outbox dead-letter routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    deadLetterStore = createStore();
    outboxEventStore = createStore();
    deadLetters = makeDeadLetterModel(deadLetterStore);
    outboxEvents = buildModelMock(outboxEventStore);
    Object.assign(mockPrisma.prisma, { outboxDeadLetter: deadLetters, outboxEvent: outboxEvents });
    deadLetterStore.add(makeDeadLetterRow());
    removeStoredRoles();
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("who reaches them", () => {
    it("lets a role with system:monitor and without system:configure list, and refuses it the retry and the resolve without reading the entry", async () => {
      storeRole("OUTBOX_MONITOR", ["system:monitor", "audit:read"]);

      const answers = await answersOf(app, tokenFor("OUTBOX_MONITOR"));

      expect(answers).toEqual({ list: ALLOWED, retry: DENIED, resolve: DENIED });
      expect(storeCalls()).toEqual({ ...UNTOUCHED, findMany: 1, count: 1 });
    });

    it("refuses the list to a role with system:configure and without system:monitor, and lets it retry and resolve the entry", async () => {
      storeRole("OUTBOX_OPERATOR", ["system:configure"]);

      const answers = await answersOf(app, tokenFor("OUTBOX_OPERATOR"));

      expect(answers).toEqual({ list: DENIED, retry: ALLOWED, resolve: ALLOWED });
      expect(storeCalls()).toEqual({ ...UNTOUCHED, findUnique: 2, update: 2, outboxCreate: 1 });
    });

    it("refuses the three routes to a role with neither system permission, reading and writing nothing", async () => {
      storeRole("OUTBOX_AUDITOR", ["audit:read", "analytics:read"]);

      const answers = await answersOf(app, tokenFor("OUTBOX_AUDITOR"));

      expect(answers).toEqual({ list: DENIED, retry: DENIED, resolve: DENIED });
      expect(storeCalls()).toEqual(UNTOUCHED);
    });

    it("refuses the three routes to a role whose only stored permission is webhook:manage, a value outside the catalog", async () => {
      storeRole("WEBHOOK_MANAGER", ["webhook:manage"]);

      const answers = await answersOf(app, tokenFor("WEBHOOK_MANAGER"));

      expect(answers).toEqual({ list: DENIED, retry: DENIED, resolve: DENIED });
      expect(storeCalls()).toEqual(UNTOUCHED);
    });

    it("refuses the three routes with the unauthenticated admin answer when the request carries no bearer token", async () => {
      const answers = await answersOf(app, undefined);

      expect(answers).toEqual({
        list: UNAUTHENTICATED,
        retry: UNAUTHENTICATED,
        resolve: UNAUTHENTICATED,
      });
      expect(storeCalls()).toEqual(UNTOUCHED);
    });

    it("lets SUPER_ADMIN list, retry and resolve", async () => {
      const answers = await answersOf(app, tokenFor("SUPER_ADMIN"));

      expect(answers).toEqual({ list: ALLOWED, retry: ALLOWED, resolve: ALLOWED });
      expect(storeCalls()).toEqual({
        findMany: 1,
        count: 1,
        findUnique: 2,
        update: 2,
        outboxCreate: 1,
      });
    });

    it("lets the seeded ADMIN, which holds system:monitor and not system:configure, list, and refuses it the retry and the resolve", async () => {
      const answers = await answersOf(app, tokenFor("ADMIN"));

      expect(answers).toEqual({ list: ALLOWED, retry: DENIED, resolve: DENIED });
      expect(storeCalls()).toEqual({ ...UNTOUCHED, findMany: 1, count: 1 });
    });

    it("refuses the three routes to the seeded SUPPORT, which holds neither system permission", async () => {
      const answers = await answersOf(app, tokenFor("SUPPORT"));

      expect(answers).toEqual({ list: DENIED, retry: DENIED, resolve: DENIED });
      expect(storeCalls()).toEqual(UNTOUCHED);
    });

    it("refuses HEAD of the list to a role with system:configure and without system:monitor with the status and headers GET receives, reading nothing", async () => {
      storeRole("OUTBOX_OPERATOR", ["system:configure"]);
      const headers = { authorization: `Bearer ${tokenFor("OUTBOX_OPERATOR")}` };

      const head = await app.inject({ method: "HEAD", url: ROUTES.list.url, headers });
      const get = await app.inject({ ...ROUTES.list, headers });

      const getBody = JSON.parse(get.body) as { error?: { code?: string } };
      expect({ status: get.statusCode, code: getBody.error?.code ?? null }).toEqual(DENIED);
      expect(replyHeadOf(head)).toEqual(replyHeadOf(get));
      expect(head.body).toBe("");
      expect(storeCalls()).toEqual(UNTOUCHED);
    });

    it.each(NEAR_MISS_PERMISSIONS)(
      "refuses the three routes, reading and writing nothing, to a role whose only stored permission is %j, a spelling the catalog does not hold",
      async (permission) => {
        storeRole("OUTBOX_NEAR_MISS", [permission]);

        const answers = await answersOf(app, tokenFor("OUTBOX_NEAR_MISS"));

        expect(answers).toEqual({ list: DENIED, retry: DENIED, resolve: DENIED });
        expect(storeCalls()).toEqual(UNTOUCHED);
      }
    );
  });

  describe("what the list sends", () => {
    it("sends, for a stored row that holds every column, exactly the seven columns the page shows and nothing of the payload", async () => {
      const response = await app.inject({
        ...ROUTES.list,
        headers: { authorization: `Bearer ${tokenFor("SUPER_ADMIN")}` },
      });

      const body = JSON.parse(response.body) as { data: { items: Record<string, unknown>[] } };
      expect(response.statusCode).toBe(200);
      expect(body.data.items).toEqual([
        {
          id: ENTRY_ID,
          eventType: "InboxMessageReceived",
          aggregateId: "msg-0123456789abcdef",
          failureReason: "Relay gave up after 5 attempts: connection refused",
          retryCount: 5,
          firstFailedAt: "2026-11-30T10:00:00.000Z",
          archivedAt: "2026-12-01T10:00:00.000Z",
        },
      ]);
      expect(response.body).not.toContain(PERSONAL_PAYLOAD.authorName);
      expect(response.body).not.toContain(PERSONAL_PAYLOAD.text);
    });

    it("asks the store for exactly the seven columns the page shows", async () => {
      await app.inject({
        ...ROUTES.list,
        headers: { authorization: `Bearer ${tokenFor("SUPER_ADMIN")}` },
      });

      const select = deadLetters.findMany.mock.calls[0]?.[0]?.select;
      expect(select).toEqual(Object.fromEntries(PAGE_COLUMNS.map((column) => [column, true])));
    });

    it("keeps its pagination: the unresolved entries, newest archived first, the page and limit asked for, and their total", async () => {
      for (let day = 1; day <= 7; day++) {
        deadLetterStore.add(
          makeDeadLetterRow({
            id: `dl-page-${day}`,
            originalEventId: `evt-page-${day}`,
            archivedAt: new Date(`2026-11-0${day}T10:00:00.000Z`),
          })
        );
      }
      deadLetterStore.add(
        makeDeadLetterRow({
          id: "dl-resolved",
          originalEventId: "evt-resolved",
          resolvedAt: new Date("2026-12-02T10:00:00.000Z"),
          resolvedBy: "outbox-super_admin",
        })
      );

      const response = await app.inject({
        method: "GET",
        url: "/admin/outbox/dead-letter?page=2&limit=3",
        headers: { authorization: `Bearer ${tokenFor("SUPER_ADMIN")}` },
      });

      const body = JSON.parse(response.body) as {
        ok: boolean;
        data: { items: Array<{ id: string }>; total: number; page: number; limit: number };
      };
      const query = deadLetters.findMany.mock.calls[0]?.[0];
      expect({
        where: query?.where,
        orderBy: query?.orderBy,
        skip: query?.skip,
        take: query?.take,
      }).toEqual({
        where: { resolvedAt: null },
        orderBy: { archivedAt: "desc" },
        skip: 3,
        take: 3,
      });
      // Newest archived first: the seeded entry of 1 December, then 7, 6, 5... November.
      expect({ ...body.data, items: body.data.items.map((item) => item.id) }).toEqual({
        items: ["dl-page-5", "dl-page-4", "dl-page-3"],
        total: 8,
        page: 2,
        limit: 3,
      });
      expect(body.ok).toBe(true);
    });

    it.each(LIST_QUERY_ADDITIONS)(
      "sends exactly the seven columns the page shows, and asks the store for no other, when the query string adds %s=%s",
      async (parameter, value) => {
        const response = await app.inject({
          ...ROUTES.list,
          query: { [parameter]: value },
          headers: { authorization: `Bearer ${tokenFor("SUPER_ADMIN")}` },
        });

        const body = JSON.parse(response.body) as { data: { items: Record<string, unknown>[] } };
        expect(response.statusCode).toBe(200);
        expect(body.data.items).toEqual([listEntryOf(makeDeadLetterRow())]);
        expect(deadLetters.findMany.mock.calls[0]?.[0]?.select).toEqual(PAGE_SELECT);
      }
    );
  });

  describe("what the retry does", () => {
    it("sends the stored payload back to the outbox and marks the entry resolved by the administrator", async () => {
      const response = await app.inject({
        ...ROUTES.retry,
        headers: { authorization: `Bearer ${tokenFor("SUPER_ADMIN")}` },
      });

      expect(response.statusCode).toBe(200);
      expect(outboxEventStore.all()).toEqual([
        expect.objectContaining({
          eventType: "InboxMessageReceived",
          aggregateId: "msg-0123456789abcdef",
          aggregateType: "SocialMessage",
          payload: PERSONAL_PAYLOAD,
          version: 1,
          retryCount: 0,
          maxRetries: 5,
        }),
      ]);
      expect(deadLetterStore.get(ENTRY_ID)).toMatchObject({
        resolvedBy: "outbox-super_admin",
        resolvedAt: expect.any(Date),
      });
    });
  });
});
