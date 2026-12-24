/**
 * Admin Test Helper
 *
 * Generates valid admin JWT access tokens for testing admin routes
 * that use requireAdminAuth middleware.
 *
 * The tokens are signed with the same secret and parameters that
 * AdminAuthService.TokenService uses, so they pass verification
 * in requireAdminAuth middleware.
 *
 * @file adminTestHelper.ts
 * @description Test helpers for admin test helper
 * @layer infrastructure
 */

import jwt from "jsonwebtoken";
import argon2 from "argon2";
import { prisma } from "@infra/prisma";
import { adminAuthConfig } from "../../../src/admin/auth/adminAuthConfig.js";
import { FIXTURE_SESSION_ID } from "../helpers/sessionStateDouble.js";

/**
 * @function generateAdminToken
 * @description Generates a valid admin access token for testing. It matches the payload of
 *   TokenService.generateAccessToken():
 *   - sub, sid, email, name, role, type="access", iat, exp
 *   - Signed with adminAuthConfig.jwt.accessTokenSecret
 *   - issuer: "omnipost-admin", audience: "omnipost-admin-api"
 *   The guard reads the state of the session the token names, so the app under test needs a
 *   store that answers for it: `registerLiveSessions` in a unit suite, a stored session of the
 *   administrator over a database.
 * @param user - The administrator the token names: id, e-mail, name and role name
 * @param sessionId - The session the token names
 * @returns A signed access token that expires 15 minutes after it is issued
 */
export function generateAdminToken(
  user: {
    id: string;
    email: string;
    name: string;
    role: string;
  },
  sessionId: string = FIXTURE_SESSION_ID
): string {
  const payload = {
    sub: user.id,
    sid: sessionId,
    email: user.email,
    name: user.name,
    role: user.role,
    type: "access",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 15 * 60, // 15 minutes
  };

  return jwt.sign(payload, adminAuthConfig.jwt.accessTokenSecret, {
    issuer: adminAuthConfig.jwt.issuer,
    audience: adminAuthConfig.jwt.audience,
  });
}

/**
 * @function createTestAdminUser
 * @description Creates a test admin user in the database with prisma.adminUser.create() and an
 *   argon2id password hash. The returned token is immediately usable with the requireAdminAuth
 *   middleware.
 * @param options - The user's e-mail, name and password, and its role name (ADMIN by default)
 * @returns The created user and a valid access token for it
 */
export async function createTestAdminUser(options: {
  email: string;
  name: string;
  password: string;
  role?: string;
}): Promise<{
  user: { id: string; email: string; name: string; role: string };
  token: string;
}> {
  const passwordHash = await argon2.hash(options.password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });

  // Resolve role name to roleId for the Role table relation
  const roleName = options.role || "ADMIN";
  const roleRecord = await prisma.role.findUnique({ where: { name: roleName } });
  const roleId = roleRecord?.id ?? `role-${roleName.toLowerCase().replace(/_/g, "-")}`;

  const user = await prisma.adminUser.create({
    data: {
      email: options.email.toLowerCase(),
      name: options.name,
      passwordHash,
      passwordHashAlgo: "argon2id",
      roleId,
      isActive: true,
      emailVerified: true,
    },
  });

  const token = generateAdminToken({
    id: user.id,
    email: user.email,
    name: user.name,
    role: roleName,
  });

  return {
    user: { id: user.id, email: user.email, name: user.name, role: roleName },
    token,
  };
}

/**
 * @function cleanupTestAdminUser
 * @description Cleans up a test admin user and all related data, deleting in foreign key order:
 *   audit logs -> admin sessions -> admin user
 * @param userId - The id of the admin user to delete
 */
export async function cleanupTestAdminUser(userId: string): Promise<void> {
  await prisma.auditLog.deleteMany({ where: { userId } });
  await prisma.adminSession.deleteMany({ where: { userId } });
  await prisma.adminUser.delete({ where: { id: userId } }).catch(() => {
    // User may already be deleted by the test
  });
}

/**
 * @function cleanupTestAdminUsersByEmail
 * @description Finds and cleans up all test admin users whose e-mail contains a pattern.
 * @param emailPattern - The text the e-mail addresses to clean up contain
 */
export async function cleanupTestAdminUsersByEmail(emailPattern: string): Promise<void> {
  const users = await prisma.adminUser.findMany({
    where: { email: { contains: emailPattern } },
  });

  for (const user of users) {
    await cleanupTestAdminUser(user.id);
  }
}
