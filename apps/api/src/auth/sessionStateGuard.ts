/**
 * @file sessionStateGuard.ts
 * @description The checks every authentication guard makes once an access token's signature is
 *   verified and before it sets the request's principal: whether the session the token names is
 *   still open and its subject still the one the token describes and, for an administrator, whether
 *   the request comes from an address the administration accepts and, when it changes state, from
 *   the portal that opened the session. The guards that accept one kind of token call the same
 *   function here, so none of them can check less than another, and no route takes part in the
 *   checks or leaves them by its path.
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
import { COMMON_ERRORS, RegisteredError, changesState, err, type Result } from "@shared/types";
import {
  SESSION_STATE,
  type SessionState,
  type SessionStatePort,
  type SessionStateQuery,
} from "@ports/core";
import type { AdminAuthService } from "../admin/auth/AdminAuthService.js";
import { adminAuthContextOf } from "../admin/auth/adminAuthContext.js";
import type { AccessTokenPayload, AuthErrorCode } from "../admin/auth/adminAuthTypes.js";
import type { AdministratorAddressPolicy } from "@core/compliance/AdministratorAddressPolicy.js";
import { TOKENS } from "../infrastructure/container/types.js";
import { authLogger } from "../lib/logger.js";
import { resolveClientIp } from "../security/resolveClientIp.js";
import { enterTenantContext } from "../security/tenantContext.js";
import type { CustomerJwtPayload } from "./customerJwt.js";

/** How the check of a request ended. */
export const ADMISSION = {
  /** The session is live and the request carries its principal. */
  ADMITTED: "admitted",
  /** The session or its subject no longer backs the token: the guard answers 401. */
  REFUSED: "refused",
  /** The caller is who the token says and may not send this request: the guard answers 403. */
  FORBIDDEN: "forbidden",
  /** The store did not answer: the guard answers with the error, a 503. */
  UNANSWERED: "unanswered",
} as const;

/** Why an administrator's request is refused whoever sends it, as its answer states it. */
interface AccessRefusal {
  readonly code: "IP_NOT_ALLOWED" | "CSRF_MISSING" | "CSRF_INVALID";
  readonly message: string;
}

/** An outcome that refuses the request itself and not the token it came with. */
export type RefusedAccess =
  | { readonly outcome: typeof ADMISSION.FORBIDDEN; readonly refusal: AccessRefusal }
  | { readonly outcome: typeof ADMISSION.UNANSWERED; readonly error: RegisteredError };

/** The outcome of a check of the request itself, for its caller to answer. */
export type AccessAdmission = { readonly outcome: typeof ADMISSION.ADMITTED } | RefusedAccess;

/** The outcome of an administrator's checks, for its guard to answer. */
export type AdministratorAdmission =
  AccessAdmission | { readonly outcome: typeof ADMISSION.REFUSED; readonly code: AuthErrorCode };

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

const IP_NOT_ALLOWED: AccessRefusal = {
  code: "IP_NOT_ALLOWED",
  message: "Access denied: IP not in allowlist",
};

const CSRF_MISSING: AccessRefusal = { code: "CSRF_MISSING", message: "CSRF token required" };

const CSRF_INVALID: AccessRefusal = { code: "CSRF_INVALID", message: "Invalid CSRF token" };

/** The error of a store that did not answer, with what was raised as its cause. */
function unanswered(raised?: unknown): RegisteredError {
  const cause = raised instanceof Error ? raised : undefined;
  return RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE, { cause });
}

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
    return err(unanswered());
  } catch (error: unknown) {
    return err(unanswered(error));
  }
}

/**
 * @function admitAdministratorAddress
 * @description Checks that the administration accepts requests from the client's address. The
 *   admission of every administrator's request makes it, and so does each route that opens, renews
 *   or changes an administrator's credential for a caller who holds no session yet. A policy that
 *   is not registered or that raises did not answer, so it admits nothing.
 * @param request - The request whose client address is checked
 * @returns `ADMITTED`; `FORBIDDEN` for an address outside the list; `UNANSWERED` when the settings
 *   could not be read
 */
export async function admitAdministratorAddress(request: FastifyRequest): Promise<AccessAdmission> {
  const clientIp = resolveClientIp(request);
  try {
    const policy = request.server.container?.resolve<AdministratorAddressPolicy>(
      TOKENS.AdministratorAddressPolicy
    );
    const accepted = (await policy?.admits(clientIp)) ?? err(unanswered());
    if (!accepted.ok) {
      return { outcome: ADMISSION.UNANSWERED, error: accepted.error };
    }
    if (accepted.value) {
      return { outcome: ADMISSION.ADMITTED };
    }
  } catch (error: unknown) {
    return { outcome: ADMISSION.UNANSWERED, error: unanswered(error) };
  }
  authLogger.warn(
    { code: IP_NOT_ALLOWED.code, clientIp },
    "Administrator's request refused: its address is not in the allowlist"
  );
  return { outcome: ADMISSION.FORBIDDEN, refusal: IP_NOT_ALLOWED };
}

/**
 * Checks that a request that changes state carries the CSRF token of the session its access token
 * names (OWASP Cross-Site Request Forgery Prevention Cheat Sheet, §Synchronizer Token Pattern,
 * https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
 * Another session's token proves nothing of this one, though it be the same administrator's.
 */
async function admitCsrfToken(
  request: FastifyRequest,
  sessionId: string
): Promise<AccessAdmission> {
  if (!changesState(request.method)) {
    return { outcome: ADMISSION.ADMITTED };
  }
  const presented = request.headers["x-csrf-token"];
  let refusal = CSRF_MISSING;
  if (typeof presented === "string" && presented.length > 0) {
    refusal = CSRF_INVALID;
    try {
      const service = request.server.container?.resolve<AdminAuthService>(TOKENS.AdminAuthService);
      if (await service?.holdsCsrfToken(sessionId, presented)) {
        return { outcome: ADMISSION.ADMITTED };
      }
    } catch (error: unknown) {
      return { outcome: ADMISSION.UNANSWERED, error: unanswered(error) };
    }
  }
  authLogger.warn(
    { code: refusal.code, route: request.routeOptions.url },
    "Administrator's request refused: it does not carry its session's CSRF token"
  );
  return { outcome: ADMISSION.FORBIDDEN, refusal };
}

/**
 * @function admitAdministrator
 * @description Checks a request that carries a verified administrator's access token, in this
 *   order: the session the token names is live, the administration accepts the client's address
 *   and, on a method that changes state, the request carries that session's CSRF token. Only then
 *   does it set the request's principal.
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
  const address = await admitAdministratorAddress(request);
  if (address.outcome !== ADMISSION.ADMITTED) {
    return address;
  }
  const csrf = await admitCsrfToken(request, payload.sid);
  if (csrf.outcome !== ADMISSION.ADMITTED) {
    return csrf;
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
