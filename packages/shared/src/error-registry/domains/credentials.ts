/**
 * @file credentials.ts
 * @description The `credentials` domain: the failures of a lookup of stored credentials. Each one
 *   says whether the stored value, the keys or the lookup itself is at fault, so a consumer can
 *   tell an operator's fault from one a retry may pass; none names a credential or a key.
 * @layer domain
 */
import { ERROR_CATEGORY, PARAM_KIND, defineErrors } from "../definition.js";

export const CREDENTIALS_ERRORS = defineErrors("credentials", {
  CREDENTIALS_UNREADABLE: {
    category: ERROR_CATEGORY.CONFIGURATION,
    status: 500,
    message:
      "Stored credentials could not be decrypted with the keys this process holds: the key of version {keyVersion} is missing or is not the key that wrote them, or the stored value or the record it is bound to was changed",
    params: { keyVersion: PARAM_KIND.NUMBER },
    fronts: [],
  },
  CREDENTIALS_LOOKUP_FAILED: {
    category: ERROR_CATEGORY.UNAVAILABLE,
    status: 503,
    message:
      "The lookup of stored credentials failed before any credential was read: the credentials are not known to be at fault, and a retry may pass",
    params: {},
    fronts: [],
  },
  CREDENTIALS_LOOKUP_SCOPE_MISSING: {
    category: ERROR_CATEGORY.INTERNAL,
    status: 500,
    message:
      "A lookup of stored credentials named no tenant and was refused before any row was read",
    params: {},
    fronts: [],
  },
  CREDENTIALS_NOT_FOUND: {
    category: ERROR_CATEGORY.NOT_FOUND,
    status: 404,
    message: "No credentials are stored for that channel in the caller's tenant",
    params: {},
    fronts: [],
  },
});
