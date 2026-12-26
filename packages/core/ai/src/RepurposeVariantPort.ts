/**
 * @file RepurposeVariantPort.ts
 * @description Port for the data that generating repurpose variants needs: the proposal, the source
 *              post's content, the account's connected platforms and the variants themselves.
 * @layer application
 */

export interface RepurposeVariantPort {
  loadProposal(proposalId: string): Promise<{
    id: string;
    accountId: string;
    sourcePostId: string;
    sourcePlatform: string;
  } | null>;
  getPostContent(postId: string): Promise<string | null>;
  getConnectedPlatforms(accountId: string): Promise<string[]>;
  createVariant(params: {
    proposalId: string;
    platform: string;
    content: string;
    hashtags: string[];
  }): Promise<void>;
  /**
   * Platforms that already have a persisted variant for this proposal.
   * Enables idempotent (re)processing — only missing platforms regenerate.
   */
  existingVariantPlatforms(proposalId: string): Promise<string[]>;
}
