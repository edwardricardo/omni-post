/**
 * @file guardedFetch.test.ts
 * @description The guarded `fetch` over real sockets: what reaches a server on this machine, what
 *   is refused before a socket opens, and what a name that changes its answer or a redirection
 *   gains. The servers listen on the loopback interface, which the exported `guardedFetch` never
 *   reaches; the cases that need an answer admit one loopback address through a policy of their own.
 * @layer infrastructure
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_ERRORS } from "@shared/types";
import type { ConnectionPolicy } from "../src/guardedAgent.js";
import { createGuardedFetch } from "../src/guardedFetch.js";
import { guardedFetch } from "../src/index.js";

/** The one address the cases' policy admits, and a second one of this machine it does not. */
const ADMITTED = "127.0.0.1";
const INTERNAL = "127.0.0.2";

const REFUSED = { code: HTTP_ERRORS.EGRESS_DESTINATION_REFUSED.code };

describe("the guarded fetch", () => {
  let server: Server;
  let port: number;
  /** The `Host` header and path of each request that reached the server. */
  const received: string[] = [];
  /** Where the server sends a request for `/redirected`; each case that asks for it sets its own. */
  let destination = "";

  beforeAll(async () => {
    server = createServer((request, response) => {
      received.push(`${request.headers.host ?? ""}${request.url ?? ""}`);
      if (request.url === "/redirected") response.writeHead(302, { Location: destination });
      response.end("answer");
    });
    await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    received.length = 0;
    destination = "";
  });

  /** A policy that admits one loopback address, over a resolver that gives the answers in turn. */
  function policyOver(...answers: readonly (readonly string[])[]) {
    let asked = 0;
    const resolveAll = vi.fn<ConnectionPolicy["resolveAll"]>((_hostname, callback) => {
      const answer = answers[Math.min(asked, answers.length - 1)] ?? [];
      asked += 1;
      callback(
        null,
        answer.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))
      );
    });
    return { admits: (address: string) => address === ADMITTED, resolveAll };
  }

  it("reaches an admitted address by its name, and the server reads that name", async () => {
    const answer = await createGuardedFetch(policyOver([ADMITTED]))(`http://name.test:${port}/a`);

    expect([answer.status, await answer.text()]).toEqual([200, "answer"]);
    expect(received).toEqual([`name.test:${port}/a`]);
  });

  it("refuses a name that resolves to an address that is not admitted", async () => {
    const request = createGuardedFetch(policyOver([INTERNAL]))(`http://name.test:${port}/`);

    await expect(request).rejects.toMatchObject(REFUSED);
    expect(received).toEqual([]);
  });

  it.each([
    ["first", [ADMITTED, INTERNAL]],
    ["last", [INTERNAL, ADMITTED]],
    ["only for IPv6", [ADMITTED, "::1"]],
  ])("refuses a name with one admitted address and one that is not, %s", async (_case, answer) => {
    const request = createGuardedFetch(policyOver(answer))(`http://name.test:${port}/`);

    await expect(request).rejects.toMatchObject(REFUSED);
    expect(received).toEqual([]);
  });

  it("resolves a name once per connection, so a second answer is never used", async () => {
    const policy = policyOver([ADMITTED], [INTERNAL]);

    const answer = await createGuardedFetch(policy)(`http://name.test:${port}/`);

    expect(answer.status).toBe(200);
    expect(policy.resolveAll).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirection to an address that is not admitted, by its number and by a name", async () => {
    destination = `http://${INTERNAL}:${port}/secret`;
    const byNumber = createGuardedFetch(policyOver([ADMITTED]))(
      `http://name.test:${port}/redirected`
    );
    await expect(byNumber).rejects.toMatchObject(REFUSED);

    destination = `http://other.test:${port}/secret`;
    const byName = createGuardedFetch(policyOver([ADMITTED], [INTERNAL]))(
      `http://name.test:${port}/redirected`
    );
    await expect(byName).rejects.toMatchObject(REFUSED);

    expect(received).toEqual([`name.test:${port}/redirected`, `name.test:${port}/redirected`]);
  });

  it("follows a redirection to an admitted address", async () => {
    destination = `http://${ADMITTED}:${port}/moved`;
    const answer = await createGuardedFetch(policyOver([ADMITTED]))(
      `http://name.test:${port}/redirected`
    );

    expect(answer.status).toBe(200);
    expect(received.at(-1)).toBe(`${ADMITTED}:${port}/moved`);
  });

  it("passes on the resolver's own failure", async () => {
    const failure = Object.assign(new Error("fixture: no such name"), { code: "ENOTFOUND" });
    const policy: ConnectionPolicy = {
      admits: () => true,
      resolveAll: (_hostname, callback) => callback(failure, []),
    };

    await expect(createGuardedFetch(policy)("http://name.test/")).rejects.toMatchObject({
      cause: failure,
    });
  });
});

describe("guardedFetch", () => {
  let server: Server;
  let port: number;
  let requests = 0;

  beforeAll(async () => {
    server = createServer((_request, response) => {
      requests += 1;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "::", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it.each([
    "http://127.0.0.1:PORT/",
    "http://localhost:PORT/",
    "http://[::1]:PORT/",
    "http://[::ffff:127.0.0.1]:PORT/",
    "http://0.0.0.0:PORT/",
    "http://127.1:PORT/",
    "http://2130706433:PORT/",
    "http://0x7f000001:PORT/",
    "http://0177.0.0.1:PORT/",
    "http://127.0.0.1.:PORT/",
    "http://\uFF11\uFF12\uFF17.0.0.1:PORT/",
    "http://[::7f00:1]:PORT/",
    "http://[64:ff9b::7f00:1]:PORT/",
    "http://[2002:7f00:1::]:PORT/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
  ])("refuses %s, and nothing on this machine is asked", async (address) => {
    const request = guardedFetch(address.replace("PORT", String(port)));

    await expect(request).rejects.toMatchObject(REFUSED);
    expect(requests).toBe(0);
  });

  it.each(["file:///etc/hostname", "data:text/plain,hello", "ftp://example.com/", "blob:x"])(
    "refuses the protocol of %s",
    async (address) => {
      await expect(guardedFetch(address)).rejects.toMatchObject(REFUSED);
    }
  );

  it("refuses the address when the caller brings a dispatcher of its own", async () => {
    const dispatcher = new Agent();
    const address = `http://127.0.0.1:${port}/`;
    requests = 0;

    await expect(guardedFetch(address, { dispatcher } as RequestInit)).rejects.toMatchObject(
      REFUSED
    );
    await expect(
      guardedFetch(new Request(address, { dispatcher } as RequestInit))
    ).rejects.toMatchObject(REFUSED);

    expect(requests).toBe(0);
    await dispatcher.close();
  });

  it("refuses the address of a Request object too", async () => {
    const request = new Request(`http://127.0.0.1:${port}/`, { method: "POST", body: "x" });

    await expect(guardedFetch(request)).rejects.toMatchObject(REFUSED);
    expect(requests).toBe(0);
  });
});
