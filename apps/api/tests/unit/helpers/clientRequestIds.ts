/**
 * @file clientRequestIds.ts
 * @description Request ids a client chose, for the suites that hold that the server never takes one:
 *   the headers clients commonly send them in, and the id an app gives a request that carries one
 *   under every name, so a header nobody listed is covered too. It imports no test runner, since a vitest suite and a
 *   node:test suite both use it.
 * @layer infrastructure
 */
import { IncomingMessage, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";

/** The id every header holds in `idGivenWhenEveryHeaderNamesOne`: a well-formed UUID, as the server's own are. */
export const CLIENT_CHOSEN_ID = "00000000-0000-4000-8000-00000000c0de";

/**
 * @description Request id headers a client chose, each a well-formed UUID as the server's own ids
 *   are, so no case passes because of a value's shape.
 * @param overrides - Headers to add or to give another value
 * @returns The headers to send
 */
export function makeClientIdHeaders(
  overrides: Readonly<Record<string, string>> = {}
): Record<string, string> {
  return {
    "x-correlation-id": "00000000-0000-4000-8000-00000000c001",
    "x-request-id": "00000000-0000-4000-8000-00000000c002",
    "request-id": "00000000-0000-4000-8000-00000000c003",
    ...overrides,
  };
}

/**
 * A raw request whose every header, whatever name it is read by, holds `CLIENT_CHOSEN_ID`, on a
 * socket that is connected to nothing.
 */
function makeRequestIdentifiedByEveryHeader(): IncomingMessage {
  const request = new IncomingMessage(new Socket());
  request.headers = new Proxy<IncomingHttpHeaders>({}, { get: () => CLIENT_CHOSEN_ID });
  return request;
}

/**
 * @description The id the app gives a request whose every header, whatever its name, holds
 *   `CLIENT_CHOSEN_ID`: an app that reads any header for it gives that id. The generator asked is
 *   the one Fastify composed from the app's options, `requestIdHeader` included. Fastify serves it
 *   as `genReqId` and its types leave it out, so it is read by name and a release that stops
 *   serving it fails here.
 * @param app - The app asked
 * @returns The id
 */
export function idGivenWhenEveryHeaderNamesOne(app: object): string {
  const generate: unknown = Reflect.get(app, "genReqId");
  if (typeof generate !== "function") {
    throw new Error("the app serves no request id generator as genReqId");
  }
  return String(Reflect.apply(generate, app, [makeRequestIdentifiedByEveryHeader()]));
}
