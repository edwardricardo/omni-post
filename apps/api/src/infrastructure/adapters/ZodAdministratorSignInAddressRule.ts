/**
 * @file ZodAdministratorSignInAddressRule.ts
 * @description Infrastructure adapter implementing `AdministratorSignInAddressRule` with two
 *              address schemas: the `email` field of `loginSchema`, which
 *              `POST /admin/auth/login` validates, and `SecureSchemas.userEmail`, the screened
 *              address of the input validation layer. Each schema is called, not copied, so the
 *              rule follows any change to either. An address is accepted only when both accept it.
 * @layer infrastructure
 */

import type { AdministratorSignInAddressRule } from "@ports/core";
import { loginSchema } from "../../admin/auth/adminAuthSchemas.js";
import { SecureSchemas } from "../../security/inputValidation.js";

/** The schemas an administrator's address must satisfy. */
const SIGN_IN_ADDRESS_SCHEMAS = [loginSchema.shape.email, SecureSchemas.userEmail] as const;

/**
 * @class ZodAdministratorSignInAddressRule
 * @description Answers with the administrators' sign-in schemas.
 */
export class ZodAdministratorSignInAddressRule implements AdministratorSignInAddressRule {
  /**
   * @method accepts
   * @description Asks every sign-in path's address schema about the address as it is given.
   * @param address - The address, in the form it is stored and signed in with
   * @returns True when every path's schema accepts the address, false when any refuses it
   */
  accepts(address: string): boolean {
    return SIGN_IN_ADDRESS_SCHEMAS.every((schema) => schema.safeParse(address).success);
  }
}
