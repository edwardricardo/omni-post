/**
 * @file PlatformCredentialAdapter.ts
 * @description Composition-root adapter implementing `PlatformCredentialPort`
 *   by delegating to the `security` bounded context's
 *   `PlatformCredentialService`. Pure passthrough — all methods on the port
 *   have a 1:1 mapping with service methods.
 * @layer infrastructure
 */

import type { PlatformCredentialPort } from "@ports/core";
import type { Result } from "@shared/types";
import type { UseCaseError } from "@core/application/UseCase.js";
import type { CredentialGroup } from "@core/domain/value-objects/CredentialGroup.js";
import type { AccountCredentialGroup } from "@core/domain/value-objects/AccountCredentialGroup.js";
import type { PlatformCredentialService } from "@core/security/PlatformCredentialService.js";

export class PlatformCredentialAdapter implements PlatformCredentialPort {
  constructor(private readonly service: PlatformCredentialService) {}

  /**
   * @method setCredential
   * @description Stores a system-wide credential through the service.
   * @param group - The credential group
   * @param key - The key inside the group
   * @param value - The plaintext the service encrypts
   * @param updatedBy - The administrator the audit trail names
   * @returns ok, or the error of the service
   */
  setCredential(
    group: CredentialGroup,
    key: string,
    value: string,
    updatedBy: string
  ): Promise<Result<void, UseCaseError>> {
    return this.service.setCredential(group, key, value, updatedBy);
  }

  /**
   * @method getCredential
   * @description Reads a system-wide credential.
   * @param group - The credential group
   * @param key - The key inside the group
   * @returns The plaintext, or ok(null) when absent
   */
  getCredential(group: CredentialGroup, key: string): Promise<Result<string | null, UseCaseError>> {
    return this.service.getCredential(group, key);
  }

  /**
   * @method getGroup
   * @description Reads every key of a system-wide group.
   * @param group - The credential group
   * @returns The values by key
   */
  getGroup(group: CredentialGroup): Promise<Result<Record<string, string>, UseCaseError>> {
    return this.service.getGroup(group);
  }

  /**
   * @method listConfiguredGroups
   * @description Lists the groups that hold at least one key.
   * @returns The configured groups
   */
  listConfiguredGroups(): Promise<Result<CredentialGroup[], UseCaseError>> {
    return this.service.listConfiguredGroups();
  }

  /**
   * @method setAccountCredential
   * @description Stores a credential of one account.
   * @param accountId - The account that owns the credential
   * @param group - The credential group
   * @param key - The key inside the group
   * @param value - The plaintext the service encrypts
   * @returns ok, or the error of the service
   */
  setAccountCredential(
    accountId: string,
    group: AccountCredentialGroup,
    key: string,
    value: string
  ): Promise<Result<void, UseCaseError>> {
    return this.service.setAccountCredential(accountId, group, key, value);
  }

  /**
   * @method getAccountCredential
   * @description Reads a credential of one account.
   * @param accountId - The account that owns the credential
   * @param group - The credential group
   * @param key - The key inside the group
   * @returns The plaintext, or ok(null) when the account has none
   */
  getAccountCredential(
    accountId: string,
    group: AccountCredentialGroup,
    key: string
  ): Promise<Result<string | null, UseCaseError>> {
    return this.service.getAccountCredential(accountId, group, key);
  }

  /**
   * @method deleteAccountCredential
   * @description Deletes a credential of one account.
   * @param accountId - The account that owns the credential
   * @param group - The credential group
   * @param key - The key inside the group
   * @returns ok, also when the key was missing
   */
  deleteAccountCredential(
    accountId: string,
    group: AccountCredentialGroup,
    key: string
  ): Promise<Result<void, UseCaseError>> {
    return this.service.deleteAccountCredential(accountId, group, key);
  }
}
