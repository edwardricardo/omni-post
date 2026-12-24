/**
 * @file securityHeaders.mutations.test.ts
 * @description Mutation-killing boundary tests for SecurityManager.
 *              Targets: buildCSPHeader, buildPermissionsPolicyHeader
 *              and the hook that adds the custom headers.
 * @layer infrastructure
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { SecurityManager } from "../../src/security/securityHeaders.js";
import type { FastifyRequest, FastifyReply } from "fastify";

// ============================================================================
// Helpers
// ============================================================================

function createMockRequest(overrides: Partial<FastifyRequest> = {}): FastifyRequest {
  return {
    id: "req-test",
    method: "GET",
    url: "/api/test",
    headers: { "user-agent": "Mozilla/5.0" },
    ip: "192.168.1.100",
    socket: { remoteAddress: "192.168.1.100" },
    ...overrides,
  } as FastifyRequest;
}

function createMockReply(
  elapsedTime = 42.5
): FastifyReply & { body: any; getAllHeaders: () => Record<string, any> } {
  const headers: Record<string, any> = {};
  const reply: any = {
    statusCode: 200,
    elapsedTime,
    sent: false,
    body: null,
    getHeader: (name: string) => headers[name.toLowerCase()],
    hasHeader: (name: string) => headers[name.toLowerCase()] !== undefined,
    header(name: string, value: any) {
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
    getAllHeaders: () => ({ ...headers }),
  };
  return reply;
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

// ============================================================================
// Tests
// ============================================================================

describe("SecurityManager — mutation-killing boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // --------------------------------------------------------------------------
  // buildCSPHeader
  // --------------------------------------------------------------------------

  describe("buildCSPHeader", () => {
    it("returns default CSP when no directives configured", () => {
      const mgr = new SecurityManager({
        contentSecurityPolicy: { enabled: true },
      });
      // Remove directives to trigger the no-directives path
      (mgr as any).config.contentSecurityPolicy.directives = undefined;
      const csp = (mgr as any).buildCSPHeader();
      expect(csp).toBe("default-src 'self'");
    });

    it("joins multiple directives with semicolons", () => {
      const mgr = new SecurityManager({
        contentSecurityPolicy: {
          enabled: true,
          directives: {
            "default-src": ["'self'"],
            "script-src": ["'self'", "https://cdn.com"],
          },
        },
      });
      const csp = (mgr as any).buildCSPHeader();
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("; ");
      expect(csp).toContain("script-src 'self' https://cdn.com");
    });

    it("includes standalone directives for empty arrays", () => {
      const mgr = new SecurityManager({
        contentSecurityPolicy: {
          enabled: true,
          directives: {
            "upgrade-insecure-requests": [],
          },
        },
      });
      const csp = (mgr as any).buildCSPHeader();
      expect(csp).toBe("upgrade-insecure-requests");
    });

    it("skips directives with non-array non-true values", () => {
      const mgr = new SecurityManager({
        contentSecurityPolicy: {
          enabled: true,
          directives: {
            "default-src": ["'self'"],
          },
        },
      });
      // Force a boolean false value
      (mgr as any).config.contentSecurityPolicy.directives["bogus"] = false;
      const csp = (mgr as any).buildCSPHeader();
      expect(csp).not.toContain("bogus");
    });
  });

  // --------------------------------------------------------------------------
  // buildPermissionsPolicyHeader
  // --------------------------------------------------------------------------

  describe("buildPermissionsPolicyHeader", () => {
    it("quotes non-self values", () => {
      const mgr = new SecurityManager({
        permissionsPolicy: {
          geolocation: ["self", "https://maps.google.com"],
        },
      });
      const policy = (mgr as any).buildPermissionsPolicyHeader();
      expect(policy).toContain('geolocation=(self "https://maps.google.com")');
    });

    it("does not quote self value", () => {
      const mgr = new SecurityManager({
        permissionsPolicy: {
          camera: ["self"],
        },
      });
      const policy = (mgr as any).buildPermissionsPolicyHeader();
      expect(policy).toBe("camera=(self)");
    });

    it("produces empty parens for empty allowlist", () => {
      const mgr = new SecurityManager({
        permissionsPolicy: {
          microphone: [],
        },
      });
      const policy = (mgr as any).buildPermissionsPolicyHeader();
      expect(policy).toBe("microphone=()");
    });

    it("joins multiple features with comma-space", () => {
      const mgr = new SecurityManager({
        permissionsPolicy: {
          camera: [],
          microphone: [],
        },
      });
      const policy = (mgr as any).buildPermissionsPolicyHeader();
      expect(policy).toBe("camera=(), microphone=()");
    });
  });

  // --------------------------------------------------------------------------
  // The hook register installs
  // --------------------------------------------------------------------------

  describe("custom headers hook edge paths", () => {
    it("applies custom headers even when request is valid", async () => {
      const mgr = new SecurityManager();
      const middleware = await customHeadersHook(mgr);
      const req = createMockRequest();
      const reply = createMockReply();

      await middleware(req, reply);

      expect(reply.getHeader("x-content-type-options")).toBe("nosniff");
      expect(reply.getHeader("x-api-version")).toBe("1.0");
      expect(reply.getHeader("x-download-options")).toBe("noopen");
    });

    it("does not set CSP when disabled", async () => {
      const mgr = new SecurityManager({ contentSecurityPolicy: { enabled: false } });
      const middleware = await customHeadersHook(mgr);
      const req = createMockRequest();
      const reply = createMockReply();

      await middleware(req, reply);
      expect(reply.getHeader("content-security-policy")).toBeUndefined();
    });

    it("skips Permissions-Policy when no policies defined", async () => {
      const mgr = new SecurityManager({ permissionsPolicy: {} });
      const middleware = await customHeadersHook(mgr);
      const req = createMockRequest();
      const reply = createMockReply();

      await middleware(req, reply);
      expect(reply.getHeader("permissions-policy")).toBeUndefined();
    });

    it("sets X-Response-Time from the time Fastify measured for the reply", async () => {
      const mgr = new SecurityManager();
      const middleware = await customHeadersHook(mgr);
      const req = createMockRequest();
      const reply = createMockReply(50.25);

      await middleware(req, reply);

      expect(reply.getHeader("x-response-time")).toBe("51ms");
    });

    it("rounds an answer under a millisecond up to 1ms", async () => {
      const mgr = new SecurityManager();
      const middleware = await customHeadersHook(mgr);
      const req = createMockRequest();
      const reply = createMockReply(0.04);

      await middleware(req, reply);

      expect(reply.getHeader("x-response-time")).toBe("1ms");
    });

    it("writes 0ms when Fastify has not started timing the reply", async () => {
      const mgr = new SecurityManager();
      const middleware = await customHeadersHook(mgr);
      const req = createMockRequest();
      // Fastify's elapsedTime reads 0 for a reply whose timing never started
      const reply = createMockReply(0);

      await middleware(req, reply);

      expect(reply.getHeader("x-response-time")).toBe("0ms");
    });
  });
});
