/**
 * @file addressPolicyDouble.ts
 * @description The administrators' address policy of a suite whose cases are not about addresses:
 *              the real policy over settings that were never saved, so its list is off and every
 *              address is accepted. Without it the guards and the routes that check an address
 *              answer 503.
 * @layer infrastructure
 */
import { ok } from "@shared/types";
import { AdministratorAddressPolicy } from "@core/compliance/AdministratorAddressPolicy.js";
import type { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { IpaddrAddressRanges } from "../../../src/security/IpaddrAddressRanges.js";

/**
 * @function makeOpenAddressPolicy
 * @description Builds the policy of an installation whose allowlist is off.
 * @returns The policy, which accepts every address
 */
export function makeOpenAddressPolicy(): AdministratorAddressPolicy {
  return new AdministratorAddressPolicy(
    { readAllowlist: async () => ok(null) },
    new IpaddrAddressRanges()
  );
}

/**
 * @function registerOpenAddressPolicy
 * @description Registers that policy in one test container.
 * @param container - The suite's own container
 */
export function registerOpenAddressPolicy(container: Pick<Container, "registerInstance">): void {
  container.registerInstance(TOKENS.AdministratorAddressPolicy, makeOpenAddressPolicy());
}
