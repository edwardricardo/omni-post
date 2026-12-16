/**
 * @file authRefusalOnClientDisconnect.test.ts
 * @description GHSA-xf8g-mcp2-r5vm against this API's own authentication pre-handlers. Each one
 *   refuses a caller by returning the reply it sent (`return reply.code(401).send(...)`), so
 *   Fastify waits on the reply's thenable before it decides whether the route's handler runs. The
 *   attack: a request with a forged bearer token whose client closes the connection while an
 *   asynchronous hook still holds the 401. Fastify must not read that disconnect as the 401 having
 *   been sent, or the handler runs its side effect for a caller nobody authenticated, and the
 *   attacker needs no answer to profit from it.
 *
 *   The first case holds the 401 in an `onSend` hook that waits, as a hook awaiting I/O would. The
 *   second pins the order that keeps the API's own response path out of that window: the security
 *   headers hook, its one asynchronous `onSend` hook, awaits nothing, so the 401 is ended before
 *   the reply's thenable is read, even when the client left while an earlier hook awaited I/O.
 *   Both are read over a real connection, since the disconnect is a socket event.
 * @layer infrastructure
 */
import { connect, type AddressInfo, type Socket } from "node:net";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { err, type Result } from "@shared/types";
import { createGate, until, type Gate } from "@packages/vitest-shared/determinism";
import { requireAdminAuth } from "../../../src/admin/auth/adminAuthMiddleware.js";
import type { AccessTokenPayload, AuthErrorCode } from "../../../src/admin/auth/adminAuthTypes.js";
import { requireClientAuth } from "../../../src/auth/customerAuthMiddleware.js";
import { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { SecurityManager } from "../../../src/security/securityHeaders.js";

const HOST = "127.0.0.1";

/** A state-changing request whose bearer token no key signed. */
const FORGED_REQUEST =
  "DELETE /records/42 HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer forged.token.value\r\n\r\n";

/** The shape both pre-handlers share: they answer a refusal through the reply. */
type AuthPreHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

/** The part of the administrators' auth service `requireAdminAuth` resolves and calls. */
interface AdminAuthServiceDouble {
  verifyAccessToken(token: string): Result<AccessTokenPayload, AuthErrorCode>;
}

/** What reached the end of the `onSend` chain, the point after which Fastify writes the socket. */
interface Written {
  readonly statusCode: number;
  readonly body: unknown;
}

/** A listening app, with what its protected handler did and what it wrote. */
interface Harness {
  readonly app: FastifyInstance;
  /** The side effects of the protected handler, which must never run for a refused caller. */
  readonly effects: string[];
  readonly written: Written[];
  /** Whether the server has seen the client's connection close. */
  readonly clientLeft: () => boolean;
}

/**
 * @description Builds the administrators' auth service double: by default it refuses every
 *   token, as it refuses one no key signed.
 * @param overrides - Methods to replace.
 * @returns The double.
 */
function makeAdminAuthServiceDouble(
  overrides?: Partial<AdminAuthServiceDouble>
): AdminAuthServiceDouble {
  return {
    verifyAccessToken: vi.fn(() => err<AuthErrorCode>("INVALID_TOKEN")),
    ...overrides,
  };
}

const GUARDS = [
  {
    name: "requireClientAuth",
    preHandler: requireClientAuth as AuthPreHandler,
    refusal: { error: "Invalid or expired token" },
  },
  {
    name: "requireAdminAuth",
    preHandler: requireAdminAuth as AuthPreHandler,
    refusal: {
      ok: false,
      error: { code: "INVALID_TOKEN", message: "Invalid access token. Please login again." },
    },
  },
] as const;

/**
 * @description Starts an app whose one route is guarded by `preHandler`, with the hooks `extend`
 *   adds registered before the hook that records what is written.
 * @param preHandler - The API's pre-handler under attack.
 * @param extend - Registers the hooks the case needs, in their order.
 * @returns The listening harness.
 */
async function listen(
  preHandler: AuthPreHandler,
  extend: (app: FastifyInstance) => Promise<void> | void
): Promise<Harness> {
  const app = Fastify({ logger: false });
  const container = new Container();
  container.registerInstance(TOKENS.AdminAuthService, makeAdminAuthServiceDouble());
  app.decorate("container", container);
  const effects: string[] = [];
  const written: Written[] = [];
  let left = false;
  app.addHook("onRequest", (_request, reply, done) => {
    reply.raw.once("close", () => {
      left = true;
    });
    done();
  });
  await extend(app);
  app.addHook("onSend", (_request, reply, payload, done) => {
    written.push({ statusCode: reply.statusCode, body: JSON.parse(String(payload)) });
    done(null, payload);
  });
  app.delete("/records/:id", { preHandler: [preHandler] }, async () => {
    effects.push("record 42 deleted");
  });
  await app.listen({ host: HOST, port: 0 });
  return { app, effects, written, clientLeft: () => left };
}

/**
 * @description Opens a raw connection to the app, so the test decides when the client leaves.
 * @param app - The listening app.
 * @returns The connected socket.
 */
async function openConnection(app: FastifyInstance): Promise<Socket> {
  const socket = connect({ host: HOST, port: (app.server.address() as AddressInfo).port });
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  return socket;
}

describe.each(GUARDS)(
  "$name against a client that disconnects from its refusal (GHSA-xf8g-mcp2-r5vm)",
  ({ preHandler, refusal }) => {
    let harness: Harness | undefined;
    let socket: Socket | undefined;
    let held: Gate;

    beforeEach(() => {
      vi.clearAllMocks();
      harness = undefined;
      socket = undefined;
      held = createGate();
    });

    afterEach(async () => {
      held.release();
      socket?.destroy();
      await harness?.app.close();
    });

    it("never runs the protected handler when the client disconnects while an onSend hook holds the 401", async () => {
      harness = await listen(preHandler, (app) => {
        app.addHook("onSend", async (_request, _reply, payload) => held.pass(() => payload));
      });
      held.arm();
      socket = await openConnection(harness.app);
      socket.write(FORGED_REQUEST);
      await held.reached();
      socket.destroy();
      const { clientLeft } = harness;
      await until(clientLeft, { description: "the server to see the client leave" });
      held.release();
      const { written } = harness;
      await until(() => written.length === 1, { description: "the held 401 to be written" });

      expect(harness.effects).toEqual([]);
      expect(harness.written).toEqual([{ statusCode: 401, body: refusal }]);
    });

    it("never runs the protected handler when the client left while an earlier hook awaited I/O, because the API's onSend hooks end the 401 before the reply is read", async () => {
      harness = await listen(preHandler, async (app) => {
        app.addHook("preHandler", async () => held.pass(() => undefined));
        await new SecurityManager().register(app.withTypeProvider<ZodTypeProvider>());
      });
      held.arm();
      socket = await openConnection(harness.app);
      socket.write(FORGED_REQUEST);
      await held.reached();
      socket.destroy();
      const { clientLeft } = harness;
      await until(clientLeft, { description: "the server to see the client leave" });
      held.release();
      const { written } = harness;
      await until(() => written.length === 1, { description: "the 401 to be written" });

      expect(harness.effects).toEqual([]);
      expect(harness.written).toEqual([{ statusCode: 401, body: refusal }]);
    });
  }
);
