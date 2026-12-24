/**
 * @file index.ts
 * @description Per-context barrel for billing/subscription. Exposes the 6
 *   subscription services (facade + plan + management + stats + billing +
 *   trial), the use case that updates the pricing configuration and the shared
 *   types module.
 * @layer application
 */

export { SubscriptionService } from "./SubscriptionService.js";
export { SubscriptionPlanService, type TrialAccountView } from "./SubscriptionPlanService.js";
export { SubscriptionManagementService } from "./SubscriptionManagementService.js";
export { SubscriptionStatsService } from "./SubscriptionStatsService.js";
export { BillingService } from "./BillingService.js";
export { TrialManagementService } from "./TrialManagementService.js";
export {
  GatewayBillingService,
  type SwitchError,
  type SwitchInitiatedResult,
  type ExtendResult,
} from "./GatewayBillingService.js";
export * from "./types.js";

export { UpdatePricingConfigUseCase } from "./UpdatePricingConfigUseCase.js";
