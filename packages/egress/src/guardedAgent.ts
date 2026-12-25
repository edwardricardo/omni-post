/**
 * @file guardedAgent.ts
 * @description The connections of the outgoing requests: a dispatcher whose sockets reach the
 *   addresses a predicate admits and no other. The name is resolved once per connection and the
 *   socket goes to the address that was checked, so a name that answers differently a second time
 *   gains nothing (OWASP SSRF Prevention Cheat Sheet, "Domain name": "checking DNS answers
 *   separately does not prevent DNS rebinding",
 *   https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).
 *   A redirection opens its connection through the same dispatcher, so each of its hops is checked.
 * @layer infrastructure
 */
import { lookup as systemLookup, type LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { HTTP_ERRORS, RegisteredError } from "@shared/types";
import { Agent, buildConnector } from "undici";

/** Resolves a name to every address it has. */
export type ResolveAll = (
  hostname: string,
  callback: (error: Error | null, addresses: readonly LookupAddress[]) => void
) => void;

/** What decides where a connection may go. */
export interface ConnectionPolicy {
  /** Whether a socket may be opened to the address. */
  readonly admits: (address: string) => boolean;
  readonly resolveAll: ResolveAll;
}

/**
 * @function resolveWithSystem
 * @description Asks the system's resolver for every address of a name, of both families.
 * @param hostname - The name
 * @param callback - Receives the resolver's failure, or the addresses
 */
export const resolveWithSystem: ResolveAll = (hostname, callback) => {
  systemLookup(hostname, { all: true }, callback);
};

/** The refusal of a destination. It names no address: the caller may show it to who gave the URL. */
function refusal(): RegisteredError {
  return RegisteredError.of(HTTP_ERRORS.EGRESS_DESTINATION_REFUSED);
}

/**
 * The lookup a socket makes. One address that is not admitted refuses the whole answer: a public
 * name has no reason to carry an internal address beside a public one.
 */
function admittedLookup({ admits, resolveAll }: ConnectionPolicy): LookupFunction {
  return (hostname, options, callback) => {
    resolveAll(hostname, (error, addresses) => {
      if (error !== null) return callback(error, "");
      const wanted = addresses.filter(
        ({ family }) => !options.family || options.family === 0 || family === Number(options.family)
      );
      const [first] = wanted;
      if (first === undefined || !addresses.every(({ address }) => admits(address))) {
        return callback(refusal(), "");
      }
      if (options.all === true) return callback(null, [...wanted]);
      return callback(null, first.address, first.family);
    });
  };
}

/**
 * @function createGuardedAgent
 * @description Builds the dispatcher.
 * @param policy - What decides where a connection may go
 * @returns The dispatcher, whose every connection is refused with EGRESS_DESTINATION_REFUSED when
 *   its address, given or resolved, is not admitted
 */
export function createGuardedAgent(policy: ConnectionPolicy): Agent {
  const connect = buildConnector({ lookup: admittedLookup(policy) });
  return new Agent({
    connect: (options, callback) => {
      // A socket asks no lookup for a host that is an address already, so it is checked here.
      const literal = options.hostname.replace(/^\[|\]$/g, "");
      if (isIP(literal) !== 0 && !policy.admits(literal)) {
        return callback(refusal(), null);
      }
      return connect(options, callback);
    },
  });
}
