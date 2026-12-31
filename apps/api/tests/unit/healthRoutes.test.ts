#!/usr/bin/env tsx
/**
 * Unit Tests for healthRoutes
 * Testing health check endpoints for monitoring and Kubernetes probes
 *
 * Coverage Target: 95%+
 *
 * @file healthRoutes.test.ts
 * @description Tests for healthRoutes - Unit Tests. The plugin receives its health checkers and
 *              its scheduler from the composition root through its options, so the suite passes
 *              doubles there and decorates no DI container.
 * @layer infrastructure
 */

import { describe, it, beforeAll, beforeEach, afterAll, afterEach, vi, expect } from "vitest";
import Fastify, { FastifyInstance } from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { HealthChecker, HealthStatus } from "@monitoring/health-checks";
import { NoopBackgroundTaskScheduler } from "@observability/background-scheduler";

// One checker double per dependency the composition root probes. The route registers each one
// under its dependency name, and the doubles are told apart by identity.
const createChecker = (): HealthChecker => ({
  check: vi.fn(async () => ({ status: "healthy" as const, latency: 1 })),
});
const checkers = {
  database: createChecker(),
  redis: createChecker(),
  cache: createChecker(),
  queue: createChecker(),
  storage: createChecker(),
  providers: createChecker(),
};

// What the route registered on the manager, by name. A plain map rather than the spy's own
// record, because `vi.clearAllMocks()` empties that record before every test.
const registrations = new Map<string, unknown>();

// What the route built its manager with, kept for the same reason.
const managerConstruction: { args: unknown[] } = { args: [] };

// The scheduler the composition root hands the route.
const scheduler = new NoopBackgroundTaskScheduler();

// Mock health check manager
const createMockHealthCheckManager = (status: "healthy" | "degraded" | "unhealthy" = "healthy") => {
  return {
    getCurrentStatus: vi.fn(() => ({
      overall: status,
      timestamp: new Date(),
      uptime: 12345,
      score: status === "healthy" ? 100 : status === "degraded" ? 75 : 30,
      dependencies: [
        {
          name: "database",
          type: "database",
          status: status === "unhealthy" ? "unhealthy" : "healthy",
          latency: 5,
          message: "Database is operational",
          critical: true,
          lastChecked: new Date(),
        },
        {
          name: "redis",
          type: "cache",
          status: "healthy",
          latency: 2,
          message: "Redis is operational",
          critical: true,
          lastChecked: new Date(),
        },
      ],
      metrics: {
        memory: {
          heapUsed: 100000000,
          heapTotal: 200000000,
          external: 5000000,
          rss: 150000000,
        },
        cpu: {
          user: 1000,
          system: 500,
        },
      },
      alerts: [],
    })),
    checkAll: vi.fn(async () => ({
      overall: status,
      timestamp: new Date(),
      uptime: 12345,
      score: status === "healthy" ? 100 : status === "degraded" ? 75 : 30,
      dependencies: [
        {
          name: "database",
          type: "database",
          status: status === "unhealthy" ? "unhealthy" : "healthy",
          latency: 5,
          message: "Database is operational",
          critical: true,
          lastChecked: new Date(),
          details: { connected: true },
        },
      ],
      metrics: {
        memory: {
          heapUsed: 100000000,
          heapTotal: 200000000,
          external: 5000000,
          rss: 150000000,
        },
        cpu: {
          user: 1000,
          system: 500,
        },
      },
      alerts: [],
    })),
    checkDependency: vi.fn(async (name: string) => {
      if (name === "database" || name === "redis" || name === "queue") {
        return {
          ok: true,
          value: {
            name,
            type: "database",
            status: "healthy",
            latency: 5,
            message: `${name} is operational`,
            critical: true,
            lastChecked: new Date(),
          },
        };
      }
      // The real HealthCheckManager.checkDependency distinguishes these two,
      // and the route now answers them differently, so the mock has to speak
      // the same contract instead of a lookalike string.
      if (name === "exploding") {
        return { ok: false, error: "CHECK_FAILED" };
      }
      return { ok: false, error: "NOT_FOUND" };
    }),
    register: vi.fn((name: string, checker: unknown) => {
      registrations.set(name, checker);
    }),
    start: vi.fn(),
    stop: vi.fn(),
  };
};

vi.mock("@monitoring/health-checks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@monitoring/health-checks")>();
  return {
    ...actual,
    createHealthCheckManager: vi.fn(),
  };
});

describe("healthRoutes - Unit Tests", () => {
  let app: FastifyInstance;
  let manager: ReturnType<typeof createMockHealthCheckManager>;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  beforeAll(async () => {
    // Configure the mocked createHealthCheckManager
    const healthChecks = await import("@monitoring/health-checks");
    vi.mocked(healthChecks.createHealthCheckManager).mockImplementation(
      () => (manager = createMockHealthCheckManager("healthy"))
    );

    app = Fastify({ logger: false });
    // healthRoutes uses Zod response schemas — register the type-provider
    // compilers so Fastify can serialize them. Mirrors apps/api/src/index.ts.
    app.withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);

    const { healthRoutes } = await import("../../src/health/healthRoutes.js");
    // The manager double records at registration, so the record holds this registration only.
    registrations.clear();
    vi.mocked(healthChecks.createHealthCheckManager).mockClear();
    await app.register(healthRoutes, { scheduler, checkers });
    managerConstruction.args = vi.mocked(healthChecks.createHealthCheckManager).mock.calls[0] ?? [];
  });

  afterAll(async () => {
    await app.close();
  });

  describe("GET /health", () => {
    it("should return 200 with healthy status", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health",
      });

      expect(response.statusCode).toBe(200);

      const body = JSON.parse(response.body);
      expect(body.status).toBe("healthy");
      expect(body.timestamp).toBeTruthy();
      expect(typeof body.uptime === "number").toBeTruthy();
    });

    it("answers from the last refreshed report without running the checks", async () => {
      const response = await app.inject({ method: "GET", url: "/health" });

      expect({
        statusCode: response.statusCode,
        reportsRead: manager.getCurrentStatus.mock.calls.length,
        checksRun: manager.checkAll.mock.calls.length,
      }).toEqual({ statusCode: 200, reportsRead: 1, checksRun: 0 });
    });
  });

  describe("GET /health/detailed", () => {
    it("should return comprehensive health information", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health/detailed",
      });

      expect(response.statusCode).toBe(200);

      const body = JSON.parse(response.body);
      expect(body.ok).toBe(true);
      expect(body.status).toBe("healthy");
      expect(body.score >= 0 && body.score <= 100).toBeTruthy();
      expect(body.timestamp).toBeTruthy();
      expect(body.uptime).toBeTruthy();
      expect(Array.isArray(body.dependencies)).toBeTruthy();
      expect(body.metrics).toBeTruthy();
    });
  });

  describe("GET /health/live", () => {
    it("should always return 200 for liveness probe", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health/live",
      });

      expect(response.statusCode).toBe(200);

      const body = JSON.parse(response.body);
      expect(body.status).toBe("alive");
      expect(body.timestamp).toBeTruthy();
      expect(typeof body.uptime === "number").toBeTruthy();
    });

    it("should include process uptime", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health/live",
      });

      const body = JSON.parse(response.body);
      expect(typeof body.uptime === "number").toBeTruthy();
      expect(body.uptime >= 0).toBeTruthy();
    });
  });

  describe("GET /health/ready", () => {
    it("should return 200 when critical dependencies are healthy", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health/ready",
      });

      expect(response.statusCode).toBe(200);

      const body = JSON.parse(response.body);
      expect(body.status).toBe("ready");
      expect(body.timestamp).toBeTruthy();
    });
  });

  describe("GET /health/dependency/:name", () => {
    it("should return specific dependency health", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health/dependency/database",
      });

      expect(response.statusCode).toBe(200);

      const body = JSON.parse(response.body);
      expect(body.ok).toBe(true);
      expect(body.dependency).toBe("database");
      expect(body.status).toBe("healthy");
      expect(typeof body.latency === "number").toBeTruthy();
      expect(body.message).toBeTruthy();
      expect(typeof body.critical === "boolean").toBeTruthy();
      expect(body.lastChecked).toBeTruthy();
    });

    it("should return 404 for unknown dependency", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health/dependency/unknown",
      });

      expect(response.statusCode).toBe(404);

      const body = JSON.parse(response.body);
      expect(body.ok).toBe(false);
      expect(body.dependency).toBe("unknown");
      expect(body.error).toBeTruthy();
    });

    it("should not enumerate registered dependencies to an unauthenticated caller", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health/dependency/invalid",
      });

      // The route is public. Any field here that lists what IS registered hands
      // the caller the internal dependency topology it could not otherwise
      // discover, so the 404 body must never grow one back.
      const body = JSON.parse(response.body);
      expect(body.availableDependencies).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain("database");
      expect(JSON.stringify(body)).not.toContain("storage");
    });

    it("should return 503 rather than 404 when a registered dependency's check fails", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/health/dependency/exploding",
      });

      // A failing checker means the dependency EXISTS and is down. Reporting it
      // as 404 sends the reader to check their spelling during an outage.
      expect(response.statusCode).toBe(503);

      const body = JSON.parse(response.body);
      expect(body.ok).toBe(false);
      expect(body.dependency).toBe("exploding");
      expect(body.status).toBe("unhealthy");
    });
  });

  describe("composition-root wiring", () => {
    it("registers each checker the composition root built under its dependency name", () => {
      expect([...registrations.keys()].sort()).toEqual(Object.keys(checkers).sort());
      for (const [name, checker] of Object.entries(checkers)) {
        expect(registrations.get(name), name).toBe(checker);
      }
    });

    it("serves its routes from the options alone, with no DI container on the instance", () => {
      expect(app.hasDecorator("container")).toBe(false);
    });

    it("builds its health manager on the composition root's scheduler, overriding no timing", () => {
      // The timeout and the two refresh intervals are the package's, so the API and the workers
      // refresh and give up by the same rule.
      const [config, passedScheduler] = managerConstruction.args;

      expect({ config, sameScheduler: passedScheduler === scheduler }).toEqual({
        config: undefined,
        sameScheduler: true,
      });
    });
  });
});

describe("healthRoutes status codes, over the real health manager", () => {
  const apps: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  /**
   * The routes over the package's own manager, whose every checker reports `status` unless
   * `exceptions` names another for it, on a scheduler the case drives: before its refresh runs,
   * `GET /health` checks on demand; after, it answers from the refreshed report.
   */
  async function routesReporting(
    status: HealthStatus,
    exceptions: Partial<Record<keyof typeof checkers, HealthStatus>> = {}
  ) {
    const healthChecks = await import("@monitoring/health-checks");
    const scheduler = new NoopBackgroundTaskScheduler();
    vi.mocked(healthChecks.createHealthCheckManager).mockImplementationOnce(
      () => new healthChecks.HealthCheckManager(undefined, scheduler)
    );
    const checkerFor = (name: keyof typeof checkers): HealthChecker => ({
      check: async () => ({ status: exceptions[name] ?? status, latency: 1 }),
    });
    const app = Fastify({ logger: false });
    app.withTypeProvider<ZodTypeProvider>();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    apps.push(app);
    const { healthRoutes } = await import("../../src/health/healthRoutes.js");
    await app.register(healthRoutes, {
      scheduler,
      checkers: {
        database: checkerFor("database"),
        redis: checkerFor("redis"),
        cache: checkerFor("cache"),
        queue: checkerFor("queue"),
        storage: checkerFor("storage"),
        providers: checkerFor("providers"),
      },
    });
    return { app, scheduler };
  }

  /** A route's status code and the fields of its body a case names. */
  async function answer(app: FastifyInstance, url: string, fields: readonly string[]) {
    const response = await app.inject({ method: "GET", url });
    const body = JSON.parse(response.body) as Record<string, unknown>;
    return [response.statusCode, ...fields.map((field) => body[field])];
  }

  const STATUSES = ["healthy", "degraded", "unhealthy"] as const;

  it("answers /health with 200 for a healthy or degraded report and 503 for an unhealthy one", async () => {
    const answers: Record<string, unknown[]> = {};
    for (const status of STATUSES) {
      const { app, scheduler } = await routesReporting(status);
      const onDemand = await answer(app, "/health", ["status"]);
      await scheduler.triggerTask("health-check-manager-periodic");
      answers[status] = [onDemand, await answer(app, "/health", ["status"])];
    }

    expect(answers).toEqual({
      healthy: [
        [200, "healthy"],
        [200, "healthy"],
      ],
      degraded: [
        [200, "degraded"],
        [200, "degraded"],
      ],
      unhealthy: [
        [503, "unhealthy"],
        [503, "unhealthy"],
      ],
    });
  });

  it("answers /health/ready with ready for healthy or degraded critical dependencies and 503 for unhealthy ones", async () => {
    const answers: Record<string, unknown[]> = {};
    for (const status of STATUSES) {
      const { app } = await routesReporting(status);
      answers[status] = await answer(app, "/health/ready", ["status", "unhealthyDependencies"]);
    }

    expect(answers).toEqual({
      healthy: [200, "ready", undefined],
      degraded: [200, "ready", undefined],
      unhealthy: [503, "not ready", ["database", "redis", "queue"]],
    });
  });

  it("names, on /health/ready, only the critical dependency that cannot serve", async () => {
    const { app } = await routesReporting("healthy", { redis: "degraded", queue: "unhealthy" });

    expect(await answer(app, "/health/ready", ["status", "unhealthyDependencies"])).toEqual([
      503,
      "not ready",
      ["queue"],
    ]);
  });

  it("answers /health/detailed with 200 for a healthy or degraded report and 503 for an unhealthy one", async () => {
    const answers: Record<string, unknown[]> = {};
    for (const status of STATUSES) {
      const { app } = await routesReporting(status);
      answers[status] = await answer(app, "/health/detailed", ["status", "ok"]);
    }

    expect(answers).toEqual({
      healthy: [200, "healthy", true],
      degraded: [200, "degraded", true],
      unhealthy: [503, "unhealthy", false],
    });
  });

  it("answers each alert of /health/detailed with its id, level, message, dependency and instant", async () => {
    const { app } = await routesReporting("healthy", { queue: "unhealthy" });

    expect(await answer(app, "/health/detailed", ["alerts"])).toEqual([
      503,
      [
        {
          id: expect.stringMatching(/^alert-/),
          level: "critical",
          message: expect.stringContaining("Critical dependency queue is unhealthy"),
          dependency: "queue",
          timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        },
      ],
    ]);
  });

  it("answers /health/dependency/:name with 200 for a healthy or degraded dependency and 503 for an unhealthy one", async () => {
    const answers: Record<string, unknown[]> = {};
    for (const status of STATUSES) {
      const { app } = await routesReporting(status);
      answers[status] = await answer(app, "/health/dependency/database", ["status", "ok"]);
    }

    expect(answers).toEqual({
      healthy: [200, "healthy", true],
      degraded: [200, "degraded", true],
      unhealthy: [503, "unhealthy", false],
    });
  });
});
