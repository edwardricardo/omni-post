/**
 * @file AdministratorAddressPolicy.ts
 * @description Whether the administration accepts a request from an address: the allowlist of the
 *   security settings. Each decision reads the stored list and nothing is kept between two of them,
 *   as the state of a session is read, so a change applies in every process of the API on its next
 *   request.
 * @layer application
 */

import { COMMON_ERRORS, RegisteredError, err, ok, type Result } from "@shared/types";
import type { SecuritySettingsRepository } from "@core/domain/repositories/SecuritySettingsRepository.js";
import { allowlistCovers, type AddressRanges } from "./addressAllowlist.js";

/**
 * @class AdministratorAddressPolicy
 * @description Decides whether an administrator's request may come from an address.
 */
export class AdministratorAddressPolicy {
  constructor(
    private readonly settings: Pick<SecuritySettingsRepository, "readAllowlist">,
    private readonly ranges: AddressRanges
  ) {}

  /**
   * @method admits
   * @description Whether the administration accepts a request from the address: any address while
   *   the list is off or was never saved, and only one the list covers while it is on, so a list
   *   that is on with no entry accepts none.
   * @param address - The client's address, as the API resolved it
   * @returns The decision; TRANSIENT_FAILURE when the settings could not be read, which says
   *   nothing of the address, so a caller refuses the request and never takes it for accepted
   */
  async admits(address: string): Promise<Result<boolean, RegisteredError>> {
    const stored = await this.settings.readAllowlist();
    if (!stored.ok) return err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE));
    if (stored.value === null || !stored.value.ipAllowlistEnabled) return ok(true);
    return ok(allowlistCovers(this.ranges, stored.value.ipAllowlist, address));
  }
}
