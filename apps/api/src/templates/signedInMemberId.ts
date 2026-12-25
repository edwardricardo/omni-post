/**
 * @file signedInMemberId.ts
 * @description The Member a template write is signed with, read from the request's principal.
 * @layer infrastructure
 */
import { COMMON_ERRORS, RegisteredError } from "@shared/types";
import { sendProblem } from "../lib/errors/sendProblem.js";
import type { RouteContext } from "../lib/route-handler/index.js";

/**
 * @function signedInMemberId
 * @description Returns the signed-in Member's id, or answers 401 when the request has none.
 * @param ctx - The request and its reply
 * @returns The id, or null once the 401 is sent
 */
export function signedInMemberId({ request, reply }: RouteContext): string | null {
  const principal = request.customerUser;
  if (principal === undefined) {
    sendProblem(request, reply, RegisteredError.of(COMMON_ERRORS.UNAUTHORIZED), request.log);
    return null;
  }
  return principal.id;
}
