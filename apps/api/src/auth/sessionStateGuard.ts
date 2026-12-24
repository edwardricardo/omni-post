/**
 * @file sessionStateGuard.ts
 * @description The check every authentication guard makes once an access token's signature is
 *   verified and before it sets the request's principal: whether the session the token names is
 *   still open and its subject still the one the token describes. The guards that accept one kind
 *   of token call the same function here, so none of them can check less than another.
 *
 *   A store that does not answer never admits a request (OWASP Authorization Cheat Sheet, §Deny by
 *   Default and §Exit Safely when Authorization Checks Fail,
 *   https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html), and a session
 *   closed on the server ends the access tokens issued in it (OWASP Session Management Cheat
 *   Sheet, §Session Expiration,
 *   https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
 * @layer infrastructure
 */

import type { FastifyRequest } from "fastify";
import { COMMON_ERRORS, RegisteredError, err, type Result } from "@shared/types";
import {
  SESSION_STATE,
  type SessionState,
  type SessionStatePort,
  type SessionStateQuery,
} from "@ports/core";
import { adminAuthContextOf } from "../admin/auth/adminAuthContext.js";
import type { AccessTokenPayload, AuthErrorCode } from "../admin/auth/adminAuthTypes.js";
import { TOKENS } from "../infrastructure/container/types.js";
import { enterTenantContext } from "../security/tenantContext.js";
import type { CustomerJwtPayload } from "./customerJwt.js";

/** How the check of a request ended. */
export const ADMISSION = {
  /** The session is live and the request carries its principal. */
  ADMITTED: "admitted",
  /** The session or its subject no longer backs the token: the guard answers 401. */
  REFUSED: "refused",
  /** The store did not answer: the guard answers with the error, a 503. */
  UNANSWERED: "unanswered",
} as const;

/** The outcome of an administrator's check, for its guard to answer. */
export type AdministratorAdmission =
  | { readonly outcome: typeof ADMISSION.ADMITTED }
  | { readonly outcome: typeof ADMISSION.REFUSED; readonly code: AuthErrorCode }
  | { readonly outcome: typeof ADMISSION.UNANSWERED; readonly error: RegisteredError };

/** The outcome of a Member's check, for its guard to answer. */
export type MemberAdmission =
  | { readonly outcome: typeof ADMISSION.ADMITTED }
  | { readonly outcome: typeof ADMISSION.REFUSED; readonly state: RefusingState }
  | { readonly outcome: typeof ADMISSION.UNANSWERED; readonly error: RegisteredError };

/** A state that refuses the request: every one but `LIVE`. */
type RefusingState = Exclude<SessionState, typeof SESSION_STATE.LIVE>;

/**
 * The code an administrator is refused with, per state. A changed role answers as an expired token
 * does, which is what makes the portal renew: the renewal reads the role again.
 */
const ADMINISTRATOR_REFUSALS: Readonly<Record<RefusingState, AuthErrorCode>> = {
  [SESSION_STATE.SESSION_CLOSED]: "SESSION_REVOKED",
  [SESSION_STATE.SUBJECT_INACTIVE]: "ACCOUNT_INACTIVE",
  [SESSION_STATE.SUBJECT_GONE]: "INVALID_TOKEN",
  [SESSION_STATE.ROLE_CHANGED]: "TOKEN_EXPIRED",
};

/**
 * Reads a session's state through the port registered under the token. A port that is not
 * registered or that raises is a store that did not answer, so nothing here can end as `LIVE`
 * without the store having said so.
 */
async function readSessionState(
  request: FastifyRequest,
  portToken: symbol,
  query: SessionStateQuery
): Promise<Result<SessionState, RegisteredError>> {
  try {
    const port = request.server.container?.resolve<SessionStatePort>(portToken);
    if (port !== undefined) {
      return await port.read(query);
    }
    return err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE));
  } catch (error: unknown) {
    const cause = error instanceof Error ? error : undefined;
    return err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE, { cause }));
  }
}

/**
 * @function admitAdministrator
 * @description Checks the session of a verified administrator's access token and, only when it is
 *   live, sets the request's principal.
 * @param request - The request the token came with
 * @param payload - The claims of the verified access token
 * @returns How the check ended; for any outcome but `ADMITTED` the request carries no principal
 *   and the guard answers it
 */
export async function admitAdministrator(
  request: FastifyRequest,
  payload: AccessTokenPayload
): Promise<AdministratorAdmission> {
  const state = await readSessionState(request, TOKENS.AdminSessionState, {
    sessionId: payload.sid,
    subjectId: payload.sub,
    role: payload.role,
  });
  if (!state.ok) {
    return { outcome: ADMISSION.UNANSWERED, error: state.error };
  }
  if (state.value !== SESSION_STATE.LIVE) {
    return { outcome: ADMISSION.REFUSED, code: ADMINISTRATOR_REFUSALS[state.value] };
  }
  request.auth = adminAuthContextOf(payload, request);
  return { outcome: ADMISSION.ADMITTED };
}

/**
 * @function admitMember
 * @description Checks the session of a verified Member's access token and, only when it is live,
 *   sets the request's principal. It binds the tenant context of the token's Organization first,
 *   for the read of the Member's row and for the handler: a context entered after an `await` does
 *   not reach the handler, so nothing here may be awaited before it.
 * @param request - The request the token came with
 * @param payload - The claims of the verified access token
 * @returns How the check ended; for any outcome but `ADMITTED` the request carries no principal
 *   and the guard answers it, without telling the Member which state refused it
 */
export async function admitMember(
  request: FastifyRequest,
  payload: CustomerJwtPayload
): Promise<MemberAdmission> {
  enterTenantContext({ accountId: payload.accountId });
  const state = await readSessionState(request, TOKENS.CustomerSessionState, {
    sessionId: payload.sid,
    subjectId: payload.sub,
    role: payload.roleId,
    accountId: payload.accountId,
  });
  if (!state.ok) {
    return { outcome: ADMISSION.UNANSWERED, error: state.error };
  }
  if (state.value !== SESSION_STATE.LIVE) {
    return { outcome: ADMISSION.REFUSED, state: state.value };
  }
  request.customerUser = {
    id: payload.sub,
    accountId: payload.accountId,
    roleId: payload.roleId,
    roleName: payload.roleName,
    permissions: payload.permissions,
  };
  return { outcome: ADMISSION.ADMITTED };
}
