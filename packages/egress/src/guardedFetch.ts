/**
 * @file guardedFetch.ts
 * @description The one way the servers send a request to an address: `fetch` over connections that
 *   reach the public internet alone. It guards every destination, the fixed ones too, so no caller
 *   has to know whether an address came from a customer, an administrator or a third party's answer.
 * @layer infrastructure
 */
import { HTTP_ERRORS, RegisteredError } from "@shared/types";
import type { Dispatcher } from "undici";
import { createGuardedAgent, resolveWithSystem, type ConnectionPolicy } from "./guardedAgent.js";
import { isPublicAddress } from "./publicAddress.js";

const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"]);

/** The address of a request, whichever of the forms `fetch` takes it comes in. */
function addressOf(input: Parameters<typeof fetch>[0]): string {
  return input instanceof Request ? input.url : String(input);
}

/** The refusal a failed request carries, or null when it failed for another reason. */
function refusalIn(error: unknown): RegisteredError | null {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof RegisteredError &&
    cause.code === HTTP_ERRORS.EGRESS_DESTINATION_REFUSED.code
    ? cause
    : null;
}

/**
 * @function createGuardedFetch
 * @description Builds a `fetch` whose connections follow a policy.
 * @param policy - What decides where a connection may go
 * @returns The `fetch`. Like the platform's it raises when no answer comes: EGRESS_DESTINATION_REFUSED
 *   for an address that is not `http` or `https`, or whose connection, a redirection's included, the
 *   policy refuses; otherwise the platform's own error
 */
export function createGuardedFetch(policy: ConnectionPolicy): typeof fetch {
  const dispatcher = createGuardedAgent(policy);
  return async (input, init) => {
    const address = addressOf(input);
    if (URL.canParse(address) && !ALLOWED_PROTOCOLS.has(new URL(address).protocol)) {
      throw RegisteredError.of(HTTP_ERRORS.EGRESS_DESTINATION_REFUSED);
    }
    const guarded: RequestInit & { readonly dispatcher: Dispatcher } = { ...init, dispatcher };
    try {
      return await globalThis.fetch(input, guarded);
    } catch (error: unknown) {
      throw refusalIn(error) ?? error;
    }
  };
}

/**
 * @function guardedFetch
 * @description `fetch` over connections that reach the public internet alone.
 */
export const guardedFetch: typeof fetch = createGuardedFetch({
  admits: isPublicAddress,
  resolveAll: resolveWithSystem,
});
