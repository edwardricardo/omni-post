/**
 * @file CostCalculator.ts
 * @description Calculates cost breakdowns by category, cost attribution analysis,
 *              and platform and personnel cost calculations.
 * @layer infrastructure
 */

import type { CostBreakdown, CostModel, ProviderType, PostDataPoint } from "./types.js";

export class CostCalculator {
  /**
   * @method calculateCosts
   * @description Breaks down the costs of a date range. Platform and tooling fees are monthly and
   * prorated over 30-day months, content and personnel costs scale with the number of posts, and
   * the advertising budget is taken whole.
   * @param postsData - Posts published in the range
   * @param costModel - Unit costs to apply
   * @param startDate - Start of the range
   * @param endDate - End of the range
   * @returns The cost per category
   */
  calculateCosts(
    postsData: PostDataPoint[],
    costModel: CostModel,
    startDate: Date,
    endDate: Date
  ): CostBreakdown {
    const totalPosts = postsData.length;
    const timePeriodDays = (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
    const monthlyMultiplier = timePeriodDays / 30;

    // Calculate platform costs
    const platformCosts = Object.entries(costModel.platformCosts).reduce(
      (acc, [provider, cost]) => {
        acc[provider as ProviderType] = cost * monthlyMultiplier;
        return acc;
      },
      {} as Record<ProviderType, number>
    );

    return {
      platformCosts,
      contentCreationCosts: totalPosts * costModel.contentCreationCostPerPost,
      toolingCosts: costModel.toolingCostPerMonth * monthlyMultiplier,
      personnelCosts: totalPosts * costModel.avgTimePerPost * costModel.personnelCostPerHour,
      advertisingCosts: costModel.advertisingBudget || 0,
      otherCosts: 0,
    };
  }

  /**
   * @method calculateProviderCosts
   * @description Adds the monthly platform fee of one provider, not prorated, to the content and
   * personnel costs of its posts.
   * @param providerPosts - Posts published on the provider
   * @param provider - Provider whose platform fee applies
   * @param costModel - Unit costs to apply
   * @returns The total cost of the provider
   */
  calculateProviderCosts(
    providerPosts: PostDataPoint[],
    provider: ProviderType,
    costModel: CostModel
  ): number {
    const platformCost = costModel.platformCosts[provider] || 0;
    const contentCost = providerPosts.length * costModel.contentCreationCostPerPost;
    const personnelCost =
      providerPosts.length * costModel.avgTimePerPost * costModel.personnelCostPerHour;

    return platformCost + contentCost + personnelCost;
  }

  /**
   * @method getDefaultCostModel
   * @description Supplies the built-in unit costs.
   * @returns The default cost model
   */
  getDefaultCostModel(): CostModel {
    return {
      platformCosts: {
        X: 0, // Free organic
        INSTAGRAM: 0,
        FACEBOOK: 0,
        LINKEDIN: 29, // LinkedIn Premium
        YOUTUBE: 0,
        TIKTOK: 0,
        PINTEREST: 0,
        SNAPCHAT: 0,
        TELEGRAM: 0,
        BLUESKY: 0,
        THREADS: 0,
      },
      contentCreationCostPerPost: 25, // Average cost to create content
      personnelCostPerHour: 50, // Social media manager rate
      avgTimePerPost: 0.5, // 30 minutes per post
      toolingCostPerMonth: 199, // Social media tools
      advertisingBudget: 0,
    };
  }
}
