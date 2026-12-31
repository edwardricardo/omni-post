/**
 * @file adminAuthRoutes.accountSecurity.test.ts
 * @description Route-level boundary for the administrators' account-security routes: the
 *   profile, the password change, the forgotten-password request, the token refresh, the
 *   sign-out, and the second factor's enrolment, activation, removal and status. Drives the real Fastify plugin,
 *   its schemas, its status maps and the real `requireAdminAuth` over a stubbed service, so what
 *   a caller receives is pinned: who the service is asked about (the administrator the access
 *   token names, never an id the body carries), the refusals before the service is reached, the
 *   status of every code, and the one answer the reset request gives whether or not the address
 *   exists.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { err, ok, type Result } from "@shared/types";

vi.mock("../../src/lib/logger.js", () => {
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
const { adminAuthRoutes } = await import("../../src/admin/auth/adminAuthRoutes.js");
const { Container } = await import("../../src/infrastructure/container/Container.js");
const { TOKENS } = await import("../../src/infrastructure/container/types.js");
const { FIXTURE_SESSION_ID, administratorHeaders, holdsFixtureCsrfToken, registerLiveSessions } =
  await import("./helpers/sessionStateDouble.js");

const ACCESS_TOKEN = "fixture-access-token-of-the-signed-in-admin";
const FORGED_ACCESS_TOKEN = "fixture-access-token-nobody-signed";
const ADMIN = {
  sub: "admin-route-signed-in",
  sid: FIXTURE_SESSION_ID,
  email: "route.admin@account-security.test",
  name: "Route Admin",
  role: "ADMIN",
};
const SECOND_ADMIN_ID = "admin-route-second";

const CURRENT_PASSWORD = "Fixture-Route-Current-4m!";
const NEW_PASSWORD = "Fixture-Route-Next-9v#";
const MFA_CODE = "731406";
const TYPED_EMAIL = "Route.Admin@Account-Security.TEST";
const STORED_EMAIL = "route.admin@account-security.test";
const RESET_TOKEN = "00000000-0000-4000-8000-000000000003";
const ADMIN_URL = "https://admin.account-security.test";
const REFRESH_TOKEN = "fixture-refresh-token";
const CSRF_TOKEN = "0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f";
const RESET_ANSWER = { message: "If the email exists, a password reset link has been sent." };

/** What each stubbed collaborator answers. */
interface Answers {
  refreshToken: Result<unknown, string>;
  logout: Result<boolean, string>;
  changePassword: Result<boolean, string>;
  initiatePasswordReset: Result<string, string>;
  contact: { name: string; email: string } | null;
  setupMfa: Result<unknown, string>;
  verifyAndEnableMfa: Result<boolean, string>;
  disableMfa: Result<boolean, string>;
  getMfaStatus: Result<unknown, string>;
  adminUrl: Result<string | null, string>;
}

const NEW_TOKENS = {
  accessToken: "fixture-new-access-token",
  refreshToken: "fixture-new-refresh-token",
  expiresIn: 900,
  csrfToken: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
};
const ENROLMENT = {
  secret: "JBSWY3DPEHPK3PXP",
  qrCodeUrl: "data:image/png;base64,Zml4dHVyZS1xcg==",
  backupCodes: ["F1X7-AAAA", "F1X7-BBBB"],
  recoveryCodes: ["F1X7-AAAA", "F1X7-BBBB"],
};
const STATUS = { enabled: true, backupCodesRemaining: 6 };

/** Every collaborator succeeds unless a test names its answer. */
const SUCCESSFUL: Answers = {
  refreshToken: ok(NEW_TOKENS),
  logout: ok(true),
  changePassword: ok(true),
  initiatePasswordReset: ok(RESET_TOKEN),
  contact: { name: ADMIN.name, email: STORED_EMAIL },
  setupMfa: ok(ENROLMENT),
  verifyAndEnableMfa: ok(true),
  disableMfa: ok(true),
  getMfaStatus: ok(STATUS),
  adminUrl: ok(ADMIN_URL),
};

/** The service the routes resolve; only the access token the fixture issued verifies. */
function makeAdminAuthService(answers: Answers) {
  return {
    verifyAccessToken: vi.fn((token: string) =>
      token === ACCESS_TOKEN
        ? ok({ ...ADMIN, type: "access", iat: 1_700_000_000, exp: 1_700_000_900 })
        : err("INVALID_TOKEN")
    ),
    holdsCsrfToken: holdsFixtureCsrfToken,
    refreshToken: vi.fn(async (_request: unknown) => answers.refreshToken),
    logout: vi.fn(async (_refreshToken: string) => answers.logout),
    changePassword: vi.fn(
      async (_userId: string, _current: string, _next: string) => answers.changePassword
    ),
    initiatePasswordReset: vi.fn(async (_email: string) => answers.initiatePasswordReset),
    findAdminContactByEmail: vi.fn(async (_email: string) => answers.contact),
    setupMfa: vi.fn(async (_userId: string) => answers.setupMfa),
    verifyAndEnableMfa: vi.fn(async (_userId: string, _code: string) => answers.verifyAndEnableMfa),
    disableMfa: vi.fn(
      async (_userId: string, _password: string, _code: string) => answers.disableMfa
    ),
    getMfaStatus: vi.fn(async (_userId: string) => answers.getMfaStatus),
  };
}

/** The routes over the stubs, on an app with the Zod compilers `createApp()` sets. */
async function makeHarness(overrides: Partial<Answers> = {}) {
  const answers = { ...SUCCESSFUL, ...overrides };
  const service = makeAdminAuthService(answers);
  const credentials = {
    getCredential: vi.fn(async (_scope: string, _key: string) => answers.adminUrl),
  };
  const email = { send: vi.fn(async (_message: unknown) => ok(undefined)) };
  const limiter = { tryConsume: vi.fn(async () => ({ allowed: true })) };

  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const container = new Container();
  container.registerInstance(TOKENS.AdminAuthService, service);
  container.registerInstance(TOKENS.PlatformCredentialService, credentials);
  container.registerInstance(TOKENS.EmailPort, email);
  container.registerInstance(TOKENS.HttpRateLimiter, limiter);
  registerLiveSessions(container);
  app.decorate("container", container);
  app.register(adminAuthRoutes);
  await app.ready();
  return { app, service, email };
}

type Harness = Awaited<ReturnType<typeof makeHarness>>;

let harness: Harness | undefined;

/** Builds the harness the test runs on and keeps it so `afterEach` closes it. */
async function arrange(overrides: Partial<Answers> = {}): Promise<Harness> {
  harness = await makeHarness(overrides);
  return harness;
}

/** A request on the harness, signed with the access token unless another is named. */
async function send(
  target: Harness,
  method: "GET" | "POST",
  url: string,
  payload?: Record<string, unknown>,
  token: string | null = ACCESS_TOKEN
) {
  const res = await target.app.inject({
    method,
    url,
    ...(token !== null && { headers: administratorHeaders(token) }),
    ...(payload !== undefined && { payload }),
  });
  return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
});

// Closed here rather than at the end of each case, so a failed assertion does not leave it open.
afterEach(async () => {
  await harness?.app.close();
  harness = undefined;
});

describe("the access token every account-security route requires", () => {
  it.each([
    { method: "GET" as const, url: "/admin/auth/me" },
    { method: "POST" as const, url: "/admin/auth/password/change" },
    { method: "POST" as const, url: "/admin/auth/mfa/setup" },
    { method: "POST" as const, url: "/admin/auth/mfa/verify" },
    { method: "POST" as const, url: "/admin/auth/mfa/disable" },
    { method: "GET" as const, url: "/admin/auth/mfa/status" },
  ])(
    "refuses a forged access token on $method $url with 401 INVALID_TOKEN and reaches no service method",
    async ({ method, url }) => {
      const target = await arrange();

      const res = await send(
        target,
        method,
        url,
        method === "POST" ? { password: CURRENT_PASSWORD, mfaToken: MFA_CODE } : undefined,
        FORGED_ACCESS_TOKEN
      );

      expect(res.status).toBe(401);
      expect(res.body.error).toEqual({
        code: "INVALID_TOKEN",
        message: "Invalid access token. Please login again.",
      });
      expect(target.service.changePassword).not.toHaveBeenCalled();
      expect(target.service.setupMfa).not.toHaveBeenCalled();
      expect(target.service.verifyAndEnableMfa).not.toHaveBeenCalled();
      expect(target.service.disableMfa).not.toHaveBeenCalled();
      expect(target.service.getMfaStatus).not.toHaveBeenCalled();
    }
  );
});

describe("POST /admin/auth/logout", () => {
  it("closes the session of the refresh token without asking for an access token, and never reads an id from the body", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "POST",
      "/admin/auth/logout",
      { refreshToken: REFRESH_TOKEN, userId: SECOND_ADMIN_ID, sessionId: "session-of-another" },
      null
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, data: { message: "Logged out successfully" } });
    expect(target.service.logout).toHaveBeenCalledTimes(1);
    expect(target.service.logout).toHaveBeenCalledWith(REFRESH_TOKEN);
  });

  it("answers 401 with the code when the service refuses the token", async () => {
    const target = await arrange({ logout: err("INVALID_TOKEN") });

    const res = await send(target, "POST", "/admin/auth/logout", { refreshToken: "forged" }, null);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, error: "INVALID_TOKEN" });
  });

  it.each([
    ["no refresh token", {}],
    ["an empty refresh token", { refreshToken: "" }],
  ])(
    "refuses a body with %s with 400 and closes nothing, whatever access token comes with it",
    async (_case: string, body: Record<string, unknown>) => {
      const target = await arrange();

      const res = await send(target, "POST", "/admin/auth/logout", body);

      expect(res.status).toBe(400);
      expect(target.service.logout).not.toHaveBeenCalled();
    }
  );
});

describe("GET /admin/auth/me", () => {
  it("answers the profile of the administrator the access token names", async () => {
    const target = await arrange();

    const res = await send(target, "GET", "/admin/auth/me");

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      user: { id: ADMIN.sub, email: ADMIN.email, name: ADMIN.name, role: ADMIN.role },
    });
  });
});

describe("POST /admin/auth/password/change", () => {
  it("hands the service the token's administrator and both passwords, never the id a body names", async () => {
    const target = await arrange();

    const res = await send(target, "POST", "/admin/auth/password/change", {
      userId: SECOND_ADMIN_ID,
      currentPassword: CURRENT_PASSWORD,
      newPassword: NEW_PASSWORD,
    });

    expect(res).toEqual({
      status: 200,
      body: { ok: true, data: { message: "Password changed successfully" } },
    });
    expect(target.service.changePassword).toHaveBeenCalledWith(
      ADMIN.sub,
      CURRENT_PASSWORD,
      NEW_PASSWORD
    );
  });

  it("refuses a new password the policy rejects with 400 and never reaches the service", async () => {
    const target = await arrange();

    const res = await send(target, "POST", "/admin/auth/password/change", {
      currentPassword: CURRENT_PASSWORD,
      newPassword: "short",
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Validation failed");
    expect(target.service.changePassword).not.toHaveBeenCalled();
  });

  it.each([
    { code: "INVALID_CREDENTIALS", status: 401 },
    { code: "PASSWORD_TOO_WEAK", status: 400 },
    { code: "PASSWORD_REUSED", status: 400 },
    { code: "USER_NOT_FOUND", status: 404 },
    { code: "INTERNAL_ERROR", status: 500 },
  ])(
    "answers $status with the code when the service refuses the change with $code",
    async ({ code, status }) => {
      const target = await arrange({ changePassword: err(code) });

      const res = await send(target, "POST", "/admin/auth/password/change", {
        currentPassword: CURRENT_PASSWORD,
        newPassword: NEW_PASSWORD,
      });

      expect(res).toEqual({ status, body: { ok: false, error: code } });
    }
  );
});

describe("POST /admin/auth/password/reset", () => {
  it("e-mails the reset link, carrying the issued token, to the stored address of the administrator", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "POST",
      "/admin/auth/password/reset",
      { email: TYPED_EMAIL },
      null
    );

    expect(res).toEqual({ status: 200, body: { ok: true, data: RESET_ANSWER } });
    expect(target.service.initiatePasswordReset).toHaveBeenCalledWith(STORED_EMAIL);
    expect(target.email.send).toHaveBeenCalledTimes(1);
    expect(target.email.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: [STORED_EMAIL],
        subject: "Password reset requested — OmniPost Admin",
        body: `Password reset requested. Visit: ${ADMIN_URL}/reset-password?token=${RESET_TOKEN}`,
      })
    );
  });

  it("answers the same 200 to an address probed for existence, and sends no e-mail", async () => {
    const target = await arrange({ initiatePasswordReset: ok("reset_token_placeholder") });

    const res = await send(
      target,
      "POST",
      "/admin/auth/password/reset",
      { email: "nobody@account-security.test" },
      null
    );

    expect(res).toEqual({ status: 200, body: { ok: true, data: RESET_ANSWER } });
    expect(target.email.send).not.toHaveBeenCalled();
  });

  it("answers the same 200 when the service cannot start the reset, and sends no e-mail", async () => {
    const target = await arrange({ initiatePasswordReset: err("INTERNAL_ERROR") });

    const res = await send(
      target,
      "POST",
      "/admin/auth/password/reset",
      { email: TYPED_EMAIL },
      null
    );

    expect(res).toEqual({ status: 200, body: { ok: true, data: RESET_ANSWER } });
    expect(target.email.send).not.toHaveBeenCalled();
  });
});

describe("POST /admin/auth/refresh", () => {
  it("answers the tokens the service issues for the refresh token and the CSRF token", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "POST",
      "/admin/auth/refresh",
      { refreshToken: REFRESH_TOKEN, csrfToken: CSRF_TOKEN },
      null
    );

    expect(res).toEqual({ status: 200, body: { ok: true, data: NEW_TOKENS } });
    expect(target.service.refreshToken).toHaveBeenCalledWith({
      refreshToken: REFRESH_TOKEN,
      csrfToken: CSRF_TOKEN,
    });
  });

  it("refuses a CSRF token that is not a UUID with 400 and never reaches the service", async () => {
    const target = await arrange();

    const res = await send(
      target,
      "POST",
      "/admin/auth/refresh",
      { refreshToken: REFRESH_TOKEN, csrfToken: "csrf-value-from-another-site" },
      null
    );

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Validation failed");
    expect(target.service.refreshToken).not.toHaveBeenCalled();
  });

  it.each([
    { code: "CSRF_TOKEN_MISMATCH", status: 403 },
    { code: "ACCOUNT_INACTIVE", status: 403 },
    { code: "SESSION_EXPIRED", status: 401 },
    { code: "INVALID_TOKEN", status: 401 },
    { code: "TOKEN_EXPIRED", status: 401 },
    { code: "INTERNAL_ERROR", status: 500 },
  ])(
    "answers $status with the code when the service refuses the refresh with $code",
    async ({ code, status }) => {
      const target = await arrange({ refreshToken: err(code) });

      const res = await send(
        target,
        "POST",
        "/admin/auth/refresh",
        { refreshToken: REFRESH_TOKEN, csrfToken: CSRF_TOKEN },
        null
      );

      expect(res).toEqual({ status, body: { ok: false, error: code } });
    }
  );
});

describe("POST /admin/auth/mfa/setup", () => {
  it("answers the enrolment the service starts for the token's administrator", async () => {
    const target = await arrange();

    const res = await send(target, "POST", "/admin/auth/mfa/setup", {});

    expect(res).toEqual({ status: 200, body: { ok: true, data: ENROLMENT } });
    expect(target.service.setupMfa).toHaveBeenCalledWith(ADMIN.sub);
  });

  it("answers 400 with the service's code when the enrolment is refused", async () => {
    const target = await arrange({ setupMfa: err("INVALID_REQUEST") });

    const res = await send(target, "POST", "/admin/auth/mfa/setup", {});

    expect(res).toEqual({ status: 400, body: { ok: false, error: "INVALID_REQUEST" } });
  });
});

describe("POST /admin/auth/mfa/verify", () => {
  it("hands the service the token's administrator and the code, and answers that the factor is enabled", async () => {
    const target = await arrange();

    const res = await send(target, "POST", "/admin/auth/mfa/verify", { token: MFA_CODE });

    expect(res).toEqual({
      status: 200,
      body: { ok: true, data: { message: "MFA enabled successfully" } },
    });
    expect(target.service.verifyAndEnableMfa).toHaveBeenCalledWith(ADMIN.sub, MFA_CODE);
  });

  it("refuses a code that is not six digits with 400 and never reaches the service", async () => {
    const target = await arrange();

    const res = await send(target, "POST", "/admin/auth/mfa/verify", { token: "73140a" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Validation failed");
    expect(target.service.verifyAndEnableMfa).not.toHaveBeenCalled();
  });

  it("answers 400 with the service's code when the code does not verify", async () => {
    const target = await arrange({ verifyAndEnableMfa: err("MFA_INVALID") });

    const res = await send(target, "POST", "/admin/auth/mfa/verify", { token: MFA_CODE });

    expect(res).toEqual({ status: 400, body: { ok: false, error: "MFA_INVALID" } });
  });
});

describe("POST /admin/auth/mfa/disable", () => {
  it("hands the service the token's administrator, the password and the code, never the id a body names", async () => {
    const target = await arrange();

    const res = await send(target, "POST", "/admin/auth/mfa/disable", {
      userId: SECOND_ADMIN_ID,
      password: CURRENT_PASSWORD,
      mfaToken: MFA_CODE,
    });

    expect(res).toEqual({
      status: 200,
      body: { ok: true, data: { message: "MFA disabled successfully" } },
    });
    expect(target.service.disableMfa).toHaveBeenCalledWith(ADMIN.sub, CURRENT_PASSWORD, MFA_CODE);
  });

  it("refuses a holder of the session who sends a code without the password with 400, and the service is not reached", async () => {
    const target = await arrange();

    const res = await send(target, "POST", "/admin/auth/mfa/disable", { mfaToken: MFA_CODE });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Validation failed");
    expect(target.service.disableMfa).not.toHaveBeenCalled();
  });

  it.each([
    { code: "INVALID_CREDENTIALS", status: 401 },
    { code: "MFA_INVALID", status: 400 },
    { code: "INVALID_REQUEST", status: 400 },
    { code: "USER_NOT_FOUND", status: 404 },
    { code: "INTERNAL_ERROR", status: 500 },
  ])(
    "answers $status with the code when the service refuses the removal with $code",
    async ({ code, status }) => {
      const target = await arrange({ disableMfa: err(code) });

      const res = await send(target, "POST", "/admin/auth/mfa/disable", {
        password: CURRENT_PASSWORD,
        mfaToken: MFA_CODE,
      });

      expect(res).toEqual({ status, body: { ok: false, error: code } });
    }
  );
});

describe("GET /admin/auth/mfa/status", () => {
  it("answers the status the service reads for the token's administrator", async () => {
    const target = await arrange();

    const res = await send(target, "GET", "/admin/auth/mfa/status");

    expect(res).toEqual({ status: 200, body: { ok: true, data: STATUS } });
    expect(target.service.getMfaStatus).toHaveBeenCalledWith(ADMIN.sub);
  });

  it("answers 500 with the service's code when the status cannot be read", async () => {
    const target = await arrange({ getMfaStatus: err("INTERNAL_ERROR") });

    const res = await send(target, "GET", "/admin/auth/mfa/status");

    expect(res).toEqual({ status: 500, body: { ok: false, error: "INTERNAL_ERROR" } });
  });
});
