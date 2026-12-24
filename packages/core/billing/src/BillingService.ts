/**
 * @file BillingService.ts
 * @description Service for billing events and billing calculations.
 * @layer application
 */

import type { AuditEmitterPort } from "@core/domain/repositories/AuditEmitterPort.js";
import type { BillingEvent } from "./types.js";

export class BillingService {
  constructor(private readonly auditEmitter: AuditEmitterPort) {}

  /**
   * @method logBillingEvent
   * @description Persists a billing event with a generated ID and timestamp, and records an audit trail entry.
   * @param event - Billing event data excluding auto-generated id and timestamp
   * @returns void
   */
  async logBillingEvent(event: Omit<BillingEvent, "id" | "timestamp">): Promise<void> {
    const billingEvent: BillingEvent = {
      id: crypto.randomUUID(),
      timestamp: new Date(),
      ...event,
      currency: event.currency || "USD",
    };

    if (event.processedBy) {
      const eventDetails: Record<string, unknown> = {
        type: billingEvent.type,
        fromTier: billingEvent.fromTier,
        toTier: billingEvent.toTier,
        amount: billingEvent.amount,
        currency: billingEvent.currency,
        reason: billingEvent.reason,
        metadata: billingEvent.metadata,
      };

      await this.auditEmitter.emit({
        action: `BILLING_${event.type}`,
        category: "ACCOUNT",
        severity: "MEDIUM",
        userId: event.processedBy,
        accountId: event.accountId,
        details: eventDetails,
      });
    }
  }

  /**
   * @method calculateNextBillingDate
   * @description Calculates the next billing date by advancing one month or one year from the given date.
   * @param billingCycle - Whether billing is monthly or yearly
   * @param fromDate - Starting date for the calculation (defaults to now)
   * @returns The next billing date
   */
  calculateNextBillingDate(billingCycle: "monthly" | "yearly", fromDate: Date = new Date()): Date {
    const nextBilling = new Date(fromDate);

    if (billingCycle === "yearly") {
      nextBilling.setFullYear(nextBilling.getFullYear() + 1);
    } else {
      nextBilling.setMonth(nextBilling.getMonth() + 1);
    }

    return nextBilling;
  }

  /**
   * @method calculateBillingAmount
   * @description Returns the applicable billing amount based on the selected billing cycle.
   * @param monthlyPrice - The plan's monthly price
   * @param yearlyPrice - The plan's yearly price
   * @param billingCycle - Whether billing is monthly or yearly
   * @returns The billing amount for the selected cycle
   */
  calculateBillingAmount(
    monthlyPrice: number,
    yearlyPrice: number,
    billingCycle: "monthly" | "yearly"
  ): number {
    return billingCycle === "yearly" ? yearlyPrice : monthlyPrice;
  }
}
