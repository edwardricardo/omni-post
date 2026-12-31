/**
 * @file security.ts
 * @description The `security` domain: the failures of the platform's security settings and of the
 *   list of addresses the administration accepts, saved from the portal or turned off by the
 *   operator's command.
 * @layer domain
 */
import { ERROR_CATEGORY, ERROR_FRONT, PARAM_KIND, defineErrors } from "../definition.js";

export const SECURITY_ERRORS = defineErrors("security", {
  IP_ALLOWLIST_ENTRY_INVALID: {
    category: ERROR_CATEGORY.VALIDATION,
    status: 422,
    message:
      "Entry {position} of the IP allowlist is neither an IP address nor a CIDR range, so nothing was saved",
    params: { position: PARAM_KIND.NUMBER },
    fronts: [ERROR_FRONT.ADMIN],
  },
  IP_ALLOWLIST_EXCLUDES_CALLER: {
    category: ERROR_CATEGORY.VALIDATION,
    status: 422,
    message:
      "The IP allowlist would be on without covering {address}, the address this change comes from, so nothing was saved",
    params: { address: PARAM_KIND.STRING },
    fronts: [ERROR_FRONT.ADMIN],
  },
  SECURITY_SETTINGS_CHANGED_SINCE_READ: {
    category: ERROR_CATEGORY.CONFLICT,
    status: 409,
    message:
      "The security settings were written between the read and the write, so nothing was saved: read them again before repeating the change",
    params: {},
    fronts: [ERROR_FRONT.ADMIN],
  },
  SECURITY_SETTINGS_READ_FAILED: {
    category: ERROR_CATEGORY.INTERNAL,
    status: 500,
    message: "Reading the security settings failed",
    params: {},
    fronts: [ERROR_FRONT.ADMIN],
  },
  SECURITY_SETTINGS_WRITE_FAILED: {
    category: ERROR_CATEGORY.INTERNAL,
    status: 500,
    message: "Writing the security settings failed, and nothing was changed",
    params: {},
    fronts: [ERROR_FRONT.ADMIN],
  },
  SECURITY_SETTINGS_AUDIT_WRITE_FAILED: {
    category: ERROR_CATEGORY.INTERNAL,
    status: 500,
    message:
      "Writing the audit record of the change of the security settings failed, and nothing was changed",
    params: {},
    fronts: [ERROR_FRONT.ADMIN],
  },
  SECURITY_SETTINGS_OUTCOME_UNKNOWN: {
    category: ERROR_CATEGORY.INTERNAL,
    status: 500,
    message:
      "The transaction that changes the security settings failed and its outcome is unknown: read the settings to see whether the change was stored",
    params: {},
    fronts: [ERROR_FRONT.ADMIN],
  },
  IP_ALLOWLIST_ALREADY_OFF: {
    category: ERROR_CATEGORY.CONFLICT,
    status: 409,
    message: "The IP allowlist is already off, so nothing was changed",
    params: {},
    fronts: [],
  },
  IP_ALLOWLIST_COMMAND_ARGUMENT_UNKNOWN: {
    category: ERROR_CATEGORY.VALIDATION,
    status: 400,
    message: "This command takes only --help.",
    params: {},
    fronts: [],
  },
  IP_ALLOWLIST_COMMAND_SETUP_FAILED: {
    category: ERROR_CATEGORY.INTERNAL,
    status: 500,
    message:
      "The command could not be set up in this environment; it must run in the API's environment.",
    params: {},
    fronts: [],
  },
  IP_ALLOWLIST_COMMAND_CLOSE_FAILED: {
    category: ERROR_CATEGORY.INTERNAL,
    status: 500,
    message: "Closing the database connection failed.",
    params: {},
    fronts: [],
  },
  IP_ALLOWLIST_TURN_OFF_NO_ANSWER: {
    category: ERROR_CATEGORY.INTERNAL,
    status: 500,
    message:
      "Turning the IP allowlist off stopped without an answer, so whether it is off is not known: run this command again.",
    params: {},
    fronts: [],
  },
});
