#!/usr/bin/env tsx
/**
 * Unit Tests for securityHeaders (SecurityManager)
 * Testing security headers, CSP, the absence of CORS, and request validation
 *
 * Coverage Target: 95%+
 *
 * @file securityHeaders.test.ts
 * @description Tests for SecurityManager Tests
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { SecurityManager } from "../../src/security/securityHeaders.js";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";

// ============================================================================
// Test Utilities
// ============================================================================

// Mock Fastify Request
function createMockRequest(overrides?: Partial<FastifyRequest>): FastifyRequest {
  return {
    id: `req-${Date.now()}`,
    method: "GET",
    url: "/api/test",
    headers: {
      "user-agent": "Mozilla/5.0 (Test Browser)",
    },
    ip: "192.168.1.100",
    socket: { remoteAddress: "192.168.1.100" },
    ...overrides,
  } as FastifyRequest;
}

// Mock Fastify Reply - Pick<> documents what methods the SUT actually uses
type MockReply = Pick<
  FastifyReply,
  | "statusCode"
  | "elapsedTime"
  | "getHeader"
  | "hasHeader"
  | "header"
  | "removeHeader"
  | "code"
  | "send"
  | "sent"
> & {
  body: any;
  getAllHeaders: () => Record<string, string | number>;
};

function createMockReply(elapsedTime = 42.5): MockReply & FastifyReply {
  const headers: Record<string, string | number> = {};

  const reply: MockReply = {
    statusCode: 200,
    elapsedTime,
    getHeader: (name: string) => headers[name.toLowerCase()],
    hasHeader: (name: string) => headers[name.toLowerCase()] !== undefined,
    header(name: string, value: string | number) {
      headers[name.toLowerCase()] = value;
      return reply;
    },
    removeHeader(name: string) {
      delete headers[name.toLowerCase()];
      return reply;
    },
    code(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send(body: any) {
      reply.sent = true;
      reply.body = body;
      return reply;
    },
    sent: false,
    body: null as any,
    getAllHeaders: () => headers,
  };

  return reply as MockReply & FastifyReply;
}

/**
 * The hook `register` installs, called with a reply double, so a case can set the time Fastify
 * measured or a header another plugin left, which a real response does not let it do.
 */
async function customHeadersHook(manager: SecurityManager) {
  const hooks: Array<(request: unknown, reply: unknown, payload: unknown) => Promise<unknown>> = [];
  const app = {
    register: async () => undefined,
    addHook: (_name: string, hook: (typeof hooks)[number]) => hooks.push(hook),
  };
  await manager.register(app as unknown as Parameters<SecurityManager["register"]>[0]);
  const [hook] = hooks;
  if (!hook) throw new Error("register installed no hook");
  return (request: FastifyRequest, reply: FastifyReply) => hook(request, reply, "payload");
}

/** The headers of a real response, sent by an app `manager` is registered on. */
async function responseHeaders(manager: SecurityManager) {
  const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  await manager.register(app);
  app.get("/", async () => ({ ok: true }));
  try {
    return (await app.inject({ method: "GET", url: "/" })).headers;
  } finally {
    await app.close();
  }
}

// ============================================================================
// Test Setup
// ============================================================================

let securityManager: SecurityManager;

// ============================================================================
// Main Test Suite
// ============================================================================

describe("SecurityManager Tests", () => {
  // ============================================================================
  // Test Group 1: Initialization and Configuration
  // ============================================================================

  describe("Initialization and Configuration", () => {
    it("should initialize with default config", async () => {
      securityManager = new SecurityManager();
      const headers = await responseHeaders(securityManager);

      expect(headers["content-security-policy"]).toContain("default-src 'self'");
      expect(headers["strict-transport-security"]).toContain("max-age=");
      expect(headers["x-xss-protection"]).toBe("0");
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["x-frame-options"]).toBe("DENY");
    });

    it("should initialize with custom config", async () => {
      securityManager = new SecurityManager({
        frameOptions: "SAMEORIGIN",
        xssProtection: false,
      });
      const headers = await responseHeaders(securityManager);

      expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
      expect(headers["x-xss-protection"]).toBeUndefined();
    });
  });

  // ============================================================================
  // Test Group 2: CSP Header Building
  // ============================================================================

  describe("CSP Header Building", () => {
    it("should build CSP header with default directives", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      const csp = reply.getHeader("content-security-policy");
      expect(csp).toBeTruthy();
      expect(typeof csp === "string").toBeTruthy();
      expect(csp.includes("default-src")).toBeTruthy();
    });

    it("should build CSP with custom directives", async () => {
      securityManager = new SecurityManager({
        contentSecurityPolicy: {
          enabled: true,
          directives: {
            "default-src": ["'self'"],
            "script-src": ["'self'", "https://trusted.cdn.com"],
            "style-src": ["'self'", "'unsafe-inline'"],
          },
        },
      });

      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      const csp = reply.getHeader("content-security-policy") as string;
      expect(csp.includes("default-src 'self'")).toBeTruthy();
      expect(csp.includes("script-src 'self' https://trusted.cdn.com")).toBeTruthy();
      expect(csp.includes("style-src 'self' 'unsafe-inline'")).toBeTruthy();
    });

    it("should handle empty directive arrays", async () => {
      securityManager = new SecurityManager({
        contentSecurityPolicy: {
          enabled: true,
          directives: {
            "upgrade-insecure-requests": [],
          },
        },
      });

      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      const csp = reply.getHeader("content-security-policy") as string;
      expect(csp.includes("upgrade-insecure-requests")).toBeTruthy();
    });

    it("defaults Cache-Control to no-store, which is what the ZAP baseline asks for", async () => {
      // The baseline scan reports "Storable and Cacheable Content" (10049)
      // against an API that serves authenticated JSON with no cache directive:
      // a shared intermediary may store a response keyed by URL and hand one
      // tenant's body to the next caller.
      securityManager = new SecurityManager({});

      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("cache-control")).toBe("no-store");
    });

    it("leaves a Cache-Control the route already chose, instead of overwriting it", async () => {
      // Two route families set their own policy deliberately (notifications,
      // analytics). `reply.header()` overwrites, so the default is guarded by
      // `hasHeader` — without that guard this middleware would trade one defect
      // for another, silently.
      securityManager = new SecurityManager({});

      const request = createMockRequest();
      const reply = createMockReply();
      reply.header("Cache-Control", "public, max-age=60");

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("cache-control")).toBe("public, max-age=60");
    });

    it("should disable CSP when configured", async () => {
      securityManager = new SecurityManager({
        contentSecurityPolicy: {
          enabled: false,
        },
      });

      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      const csp = reply.getHeader("content-security-policy");
      expect(csp).toBe(undefined);
    });
  });

  // ============================================================================
  // Test Group 3: Permissions Policy Header
  // ============================================================================

  describe("Permissions Policy Header", () => {
    it("should build Permissions-Policy header", async () => {
      securityManager = new SecurityManager({
        permissionsPolicy: {
          geolocation: ["self"],
          microphone: [],
          camera: [],
        },
      });

      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      const policy = reply.getHeader("permissions-policy") as string;
      expect(policy).toBeTruthy();
      expect(policy.includes("geolocation=(self)")).toBeTruthy();
      expect(policy.includes("microphone=()")).toBeTruthy();
      expect(policy.includes("camera=()")).toBeTruthy();
    });

    it("should handle empty allowlist", async () => {
      securityManager = new SecurityManager({
        permissionsPolicy: {
          payment: [],
        },
      });

      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      const policy = reply.getHeader("permissions-policy") as string;
      expect(policy.includes("payment=()")).toBeTruthy();
    });

    it("should handle multiple sources", async () => {
      securityManager = new SecurityManager({
        permissionsPolicy: {
          geolocation: ["self", "https://maps.example.com"],
        },
      });

      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      const policy = reply.getHeader("permissions-policy") as string;
      expect(policy.includes("geolocation=(self")).toBeTruthy();
    });
  });

  // ============================================================================
  // Test Group 4: Security Headers Application
  // ============================================================================

  describe("Security Headers Application", () => {
    it("should apply X-Content-Type-Options header", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("x-content-type-options")).toBe("nosniff");
    });

    it("should apply X-Download-Options header", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("x-download-options")).toBe("noopen");
    });

    it("should apply X-Permitted-Cross-Domain-Policies header", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("x-permitted-cross-domain-policies")).toBe("none");
    });

    it("should apply Cross-Origin headers", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("cross-origin-embedder-policy")).toBe("require-corp");
      expect(reply.getHeader("cross-origin-opener-policy")).toBe("same-origin");
      expect(reply.getHeader("cross-origin-resource-policy")).toBe("cross-origin");
    });

    it("should remove X-Powered-By header", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply();
      reply.header("X-Powered-By", "Express");

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("x-powered-by")).toBe(undefined);
    });

    it("should remove Server header", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply();
      reply.header("Server", "nginx/1.0");

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("server")).toBe(undefined);
    });

    it("should add X-API-Version header", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply();

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      expect(reply.getHeader("x-api-version")).toBe("1.0");
    });

    it("should add X-Response-Time header", async () => {
      securityManager = new SecurityManager();
      const request = createMockRequest();
      const reply = createMockReply(12.5);

      const middleware = await customHeadersHook(securityManager);
      await middleware(request, reply);

      const responseTime = reply.getHeader("x-response-time");
      expect(responseTime).toBeTruthy();
      expect(typeof responseTime === "string").toBeTruthy();
      expect(responseTime.includes("ms")).toBeTruthy();
      expect(responseTime).toBe("13ms");
    });
  });

  // ============================================================================
  // Test Group 5: Request Validation
  // ============================================================================

  describe("HSTS Configuration", () => {
    it("should enable HSTS by default", async () => {
      securityManager = new SecurityManager();
      const headers = await responseHeaders(securityManager);

      expect(headers["strict-transport-security"]).toBe(
        "max-age=31536000; includeSubDomains; preload"
      );
    });

    it("should allow disabling HSTS", async () => {
      securityManager = new SecurityManager({
        hsts: {
          enabled: false,
          maxAge: 0,
          includeSubDomains: false,
          preload: false,
        },
      });
      const headers = await responseHeaders(securityManager);

      expect(headers["strict-transport-security"]).toBeUndefined();
    });

    it("should allow custom HSTS maxAge", async () => {
      securityManager = new SecurityManager({
        hsts: {
          enabled: true,
          maxAge: 15552000, // 6 months
          includeSubDomains: true,
          preload: false,
        },
      });
      const headers = await responseHeaders(securityManager);

      expect(headers["strict-transport-security"]).toBe("max-age=15552000; includeSubDomains");
    });
  });

  // ============================================================================
  // Test Group 8: Frame Options
  // ============================================================================

  describe("Frame Options", () => {
    it("should default to DENY", async () => {
      securityManager = new SecurityManager();
      const headers = await responseHeaders(securityManager);

      expect(headers["x-frame-options"]).toBe("DENY");
    });

    it("should allow SAMEORIGIN", async () => {
      securityManager = new SecurityManager({
        frameOptions: "SAMEORIGIN",
      });
      const headers = await responseHeaders(securityManager);

      expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
    });
  });

  // ============================================================================
  // Test Group 9: Referrer Policy
  // ============================================================================

  describe("Referrer Policy", () => {
    it("should default to strict-origin-when-cross-origin", async () => {
      securityManager = new SecurityManager();
      const headers = await responseHeaders(securityManager);

      expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    });

    it("should allow custom referrer policy", async () => {
      securityManager = new SecurityManager({
        referrerPolicy: "no-referrer",
      });
      const headers = await responseHeaders(securityManager);

      expect(headers["referrer-policy"]).toBe("no-referrer");
    });
  });

  // ============================================================================
  // Test Group 10: Registered on a Fastify app
  // ============================================================================

  describe("Registered on a Fastify app", () => {
    // No browser calls the API cross-origin: both portals call their own
    // `/api/backend/*` and their servers call the API. A response that carried
    // an `Access-Control-*` header would let a browser on another origin read it.
    const ORDINARY_ROUTE = "/ordinary";
    let app: FastifyInstance;

    const accessControlHeaders = (headers: Record<string, unknown>): string[] =>
      Object.keys(headers).filter((name) => name.toLowerCase().startsWith("access-control-"));

    beforeEach(async () => {
      const typedApp = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
      await new SecurityManager().register(typedApp);
      typedApp.get(ORDINARY_ROUTE, async () => ({ ok: true }));
      await typedApp.ready();
      app = typedApp;
    });

    afterEach(async () => {
      await app.close();
    });

    it("answers a preflight to an ordinary route with no Access-Control header", async () => {
      const response = await app.inject({
        method: "OPTIONS",
        url: ORDINARY_ROUTE,
        headers: {
          origin: "http://localhost:3200",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      });

      expect(accessControlHeaders(response.headers)).toEqual([]);
      expect(response.statusCode).toBe(404);
    });

    it("answers a GET with a foreign Origin with no Access-Control header", async () => {
      const response = await app.inject({
        method: "GET",
        url: ORDINARY_ROUTE,
        headers: { origin: "https://foreign.example" },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true });
      expect(accessControlHeaders(response.headers)).toEqual([]);
    });

    it("keeps helmet, HSTS, the content security policy and the custom headers", async () => {
      const response = await app.inject({ method: "GET", url: ORDINARY_ROUTE });

      expect(response.statusCode).toBe(200);
      expect(response.headers["strict-transport-security"]).toBe(
        "max-age=31536000; includeSubDomains; preload"
      );
      expect(response.headers["x-frame-options"]).toBe("DENY");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
      expect(response.headers["x-dns-prefetch-control"]).toBe("off");
      expect(response.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(response.headers["permissions-policy"]).toContain('camera=("none")');
      expect(response.headers["cross-origin-opener-policy"]).toBe("same-origin");
      expect(response.headers["cross-origin-embedder-policy"]).toBe("require-corp");
      expect(response.headers["x-permitted-cross-domain-policies"]).toBe("none");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["x-api-version"]).toBe("1.0");
    });
  });
});
