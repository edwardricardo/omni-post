/**
 * @file PrismaAccountSubscriptionAdapter.ts
 * @description Prisma adapter for AccountSubscriptionPort.
 * @layer infrastructure
 */

import type { PrismaClient, Prisma } from "@infra/prisma";
import { PrismaUnitOfWork } from "@adapters/db-prisma";
import type {
  AccountSubscriptionPort,
  CreateAccountSubscriptionParams,
} from "@core/domain/repositories/AccountSubscriptionPort.js";

export class PrismaAccountSubscriptionAdapter implements AccountSubscriptionPort {
  constructor(private readonly prisma: PrismaClient) {}

  /** Resolve the active UoW transaction client, or the base client. */
  private getClient(): PrismaClient | Prisma.TransactionClient {
    return PrismaUnitOfWork.getTransactionClient() ?? this.prisma;
  }

  /**
   * @method createForNewAccount
   * @description Creates the subscription row of an account, inside the active unit of work
   * transaction when there is one.
   * @param params - Account, plan limits, price, trial end and billing cycle
   */
  async createForNewAccount(params: CreateAccountSubscriptionParams): Promise<void> {
    await this.getClient().accountSubscription.create({
      data: {
        accountId: params.accountId,
        status: params.status as never,
        pricePerMonth: params.pricePerMonth,
        maxProjects: params.maxProjects,
        trialEndsAt: params.trialEndsAt,
        billingCycle: params.billingCycle as never,
      },
    });
  }
}
