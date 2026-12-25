/**
 * @file internalServer.ts
 * @description A real server on the loopback interface for provider tests: it counts what reaches
 *   it, so a test proves that a request to an address inside the network was never sent.
 * @layer infrastructure
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";

/** A server inside the network, and what reached it. */
export interface InternalServer {
  /** Its address, `http://127.0.0.1:<port>`, with no trailing slash. */
  readonly url: string;
  /** The method and path of each request that reached it, in order. */
  readonly received: string[];
  readonly close: () => Promise<void>;
}

/**
 * @function startInternalServer
 * @description Opens the server on a free port. It answers every request with 200 and a small body.
 * @returns The server, already listening
 */
export async function startInternalServer(): Promise<InternalServer> {
  const received: string[] = [];
  const server = createServer((request, response) => {
    received.push(`${request.method ?? ""} ${request.url ?? ""}`);
    request.resume();
    response.setHeader("Content-Type", "image/png");
    response.end("internal");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}`,
    received,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * @function fetchBeside
 * @description Builds the `fetch` a test puts in the place of the global one: a request to the
 *   internal server takes the real `fetch`, so only the caller's own guard can stop it, and every
 *   other request is answered by the test.
 * @param server - The internal server
 * @param realFetch - The platform's `fetch`, read before the test replaces it
 * @param answer - Answers a request that goes anywhere else
 * @returns The `fetch`
 */
export function fetchBeside(
  server: InternalServer,
  realFetch: typeof fetch,
  answer: (request: Request) => Response | Promise<Response>
): typeof fetch {
  return async (input, init) => {
    const address = input instanceof Request ? input.url : String(input);
    return address.startsWith(server.url)
      ? realFetch(input, init)
      : answer(new Request(input, init));
  };
}
