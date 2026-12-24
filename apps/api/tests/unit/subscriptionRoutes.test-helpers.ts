/**
 * @file subscriptionRoutes.test-helpers.ts
 * @description The app, the administrators and the account the subscription route suites share.
 * @layer infrastructure
 */
import Fastify, { FastifyInstance } from "fastify";
import { ZodTypeProvider, serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { subscriptionRoutes } from "../../src/billing/subscriptionRoutes.js";
import { prisma } from "@infra/prisma";
import { createTestAdminUser } from "./admin/adminTestHelper.js";
import { createRouteTestContainer } from "./helpers/testContainer.js";

/**
 * @description Builds an app with the subscription routes over the route-test container.
 * @returns The app, not yet ready
 */
export async function createTestApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  const typedApp = app.withTypeProvider<ZodTypeProvider>();
  typedApp.setValidatorCompiler(validatorCompiler);
  typedApp.setSerializerCompiler(serializerCompiler);

  const container = createRouteTestContainer({ prisma });

  typedApp.decorate("container", container);

  await typedApp.register(subscriptionRoutes);

  return typedApp;
}

/**
 * @description Stores an administrator of each role and an account.
 * @param timestamp - What keeps the e-mails of one run apart
 * @returns The access token of each administrator and the account's id
 */
export async function createTestUsers(timestamp: number): Promise<{
  adminToken: string;
  superAdminToken: string;
  supportToken: string;
  testAccountId: string;
}> {
  const adminEmail = `admin-sub-${timestamp}@example.com`;
  const superAdminEmail = `superadmin-sub-${timestamp}@example.com`;
  const supportEmail = `support-sub-${timestamp}@example.com`;
  const testPassword = "TestPassword123!";

  const { token: adminToken } = await createTestAdminUser({
    email: adminEmail,
    name: "Admin User",
    password: testPassword,
    role: "ADMIN",
  });
  const { token: superAdminToken } = await createTestAdminUser({
    email: superAdminEmail,
    name: "Super Admin User",
    password: testPassword,
    role: "SUPER_ADMIN",
  });
  const { token: supportToken } = await createTestAdminUser({
    email: supportEmail,
    name: "Support User",
    password: testPassword,
    role: "SUPPORT",
  });

  const account = await prisma.account.create({
    data: {
      email: `account-${timestamp}@example.com`,
      name: "Test Account",
    },
  });

  return { adminToken, superAdminToken, supportToken, testAccountId: account.id };
}

/**
 * @description Deletes the account and the administrators `createTestUsers` stored.
 * @param timestamp - The one they were created with
 * @param testAccountId - The account's id
 */
export async function cleanupTestUsers(timestamp: number, testAccountId: string): Promise<void> {
  try {
    if (testAccountId) {
      await prisma.project.deleteMany({ where: { accountId: testAccountId } });
      await prisma.account.delete({ where: { id: testAccountId } }).catch(() => {
        /* may already be deleted */
      });
    }

    const testUsers = await prisma.adminUser.findMany({
      where: { email: { contains: `-sub-${timestamp}` } },
    });

    for (const user of testUsers) {
      await prisma.auditLog.deleteMany({ where: { userId: user.id } });
      await prisma.adminSession.deleteMany({ where: { userId: user.id } });
      await prisma.adminUser.delete({ where: { id: user.id } });
    }
  } catch (err) {
    console.warn("Cleanup warning:", err);
  }
}

export { prisma };
