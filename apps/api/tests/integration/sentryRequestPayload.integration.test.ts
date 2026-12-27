/**
 * @file sentryRequestPayload.integration.test.ts
 * @description What a request leaves in Sentry: the method, the path, the status and four harmless
 *   headers, and never a cookie, a token, the body, the caller's address or a secret of the query.
 *   The real `initSentry` runs with the real SDK over a Fastify route that fails, answered to a
 *   client outside the SDK's reach, and every envelope handed to the transport is read whole: the
 *   error, the transaction and their breadcrumbs. The transport records instead of sending, and the
 *   DSN names a host under the reserved `.invalid` domain.
 *
 *   The suite fails on an empty run too: it first asserts that the error and the transaction arrived
 *   and name the request, because the absence of a secret proves nothing when nothing was sent.
 * @layer infrastructure
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { connect, type AddressInfo } from "node:net";
import Fastify from "fastify";
import { env } from "../../src/config/env.js";
import { captureError, initSentry, Sentry } from "../../src/observability/sentryInit.js";

const DSN = "https://public@sentry-request-payload.invalid/1";

/** Each secret the request carries, by the place it travels in. */
const SECRETS = {
  "the session cookie": "SECRET-COOKIE",
  "the bearer token": "SECRET-BEARER",
  "the body": "SECRET-BODY",
  "the query of an OAuth callback": "SECRET-CODE",
  "the query inside a referer": "SECRET-REFERER",
  "a header of ours nobody listed": "SECRET-HEADER",
  "a proxy's view of the caller": "203.0.113.7",
} as const;

/** The headers of the request that keep their value: the ones of our list that it carries. */
const LISTED_HEADERS = ["content-length", "content-type", "user-agent"];

/** One item of an envelope: its type, and the payload the SDK serialized. */
interface SentItem {
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** The names of the headers an item holds with a value the SDK did not hide. */
function readableHeaders(item: SentItem): string[] {
  const request = item.payload["request"] as { headers: Readonly<Record<string, unknown>> };
  return Object.entries(request.headers)
    .filter(([, value]) => value !== "[Filtered]")
    .map(([name]) => name)
    .sort();
}

describe("what a request leaves in Sentry", () => {
  const items: SentItem[] = [];
  const app = Fastify({ logger: false });

  before(async () => {
    assert.equal(
      env.TRACING_ENABLED,
      false,
      "the gate reads Sentry's own traces: run it with tracing off"
    );
    initSentry(DSN, "integration", 1);
    const transport = Sentry.getClient()?.getTransport();
    assert.ok(transport, "initSentry did not create a Sentry client with a transport");
    transport.send = async (envelope) => {
      const [, sent] = JSON.parse(JSON.stringify(envelope)) as [
        unknown,
        [{ type: string }, Record<string, unknown>][],
      ];
      for (const [header, payload] of sent) items.push({ type: header.type, payload });
      return {};
    };
    app.setErrorHandler((error, _request, reply) => {
      captureError(error);
      void reply.code(500).send({});
    });
    app.post("/members/:id", async () => {
      throw new Error("the route failed");
    });
    await app.listen({ host: "127.0.0.1", port: 0 });

    const { port } = app.server.address() as AddressInfo;
    const body = JSON.stringify({ password: SECRETS["the body"] });
    const head = [
      `POST /members/7?page=2&code=${SECRETS["the query of an OAuth callback"]} HTTP/1.1`,
      "host: api.example.test",
      "connection: close",
      "content-type: application/json",
      `content-length: ${body.length}`,
      `cookie: session=${SECRETS["the session cookie"]}; theme=${SECRETS["the session cookie"]}`,
      `authorization: Bearer ${SECRETS["the bearer token"]}`,
      `referer: https://client.example.test/callback?code=${SECRETS["the query inside a referer"]}`,
      `x-internal-note: ${SECRETS["a header of ours nobody listed"]}`,
      `x-forwarded-for: ${SECRETS["a proxy's view of the caller"]}`,
      "user-agent: payload-gate/1",
    ];
    // A raw socket: the SDK instruments `fetch` and `http`, and would trace this client too.
    await new Promise<void>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () =>
        socket.write([...head, "", body].join("\r\n"))
      );
      socket.on("data", () => undefined);
      socket.on("error", reject);
      socket.on("close", () => resolve());
    });
    assert.ok(await Sentry.flush(5_000), "Sentry did not flush within 5 s");
  });

  after(async () => {
    await app.close();
    await Sentry.close(2_000);
  });

  for (const type of ["event", "transaction"]) {
    it(`sends the ${type} of the request with its method, path and listed headers`, () => {
      const [only, ...rest] = items.filter((item) => item.type === type);
      assert.ok(only, `no ${type} reached the transport: ${items.map((i) => i.type).join(", ")}`);
      assert.equal(rest.length, 0);
      const request = only.payload["request"] as Record<string, unknown>;

      assert.equal(only.payload["transaction"], "POST /members/7");
      assert.equal(request["method"], "POST");
      assert.match(String(request["url"]), /^http:\/\/api\.example\.test\/members\/7\?page=2&/);
      assert.equal((request["headers"] as Record<string, unknown>)["user-agent"], "payload-gate/1");
      assert.equal("cookies" in request, false);
      assert.equal("data" in request, false);
    });
  }

  for (const [place, secret] of Object.entries(SECRETS)) {
    it(`sends nothing of ${place}`, () => {
      const holders = items.filter((item) => JSON.stringify(item.payload).includes(secret));

      assert.deepEqual(
        holders.map((item) => item.type),
        []
      );
      // The SDK hides a header whose name looks like a credential whatever our list says, so an
      // absent token alone says nothing of the list: the headers that keep a value are the ones
      // it names, in the error and in the transaction.
      const requests = items.filter((item) => "request" in item.payload);
      assert.deepEqual(requests.map(readableHeaders), [LISTED_HEADERS, LISTED_HEADERS]);
    });
  }
});
