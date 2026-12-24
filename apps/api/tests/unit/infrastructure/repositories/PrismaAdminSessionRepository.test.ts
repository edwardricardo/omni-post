/**
 * @file PrismaAdminSessionRepository.test.ts
 * @description Unit tests for the Prisma adapter of the AdminSessionRepository
 *              port. The Prisma client is stubbed with vi-mocked adminSession
 *              methods to assert the write of the refresh-token hash and the bulk revoke,
 *              that the bulk revoke stores its reason on every session it ends,
 *              and that it writes through the Unit of Work's transaction client
 *              when one is open.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PrismaUnitOfWork } from "@adapters/db-prisma";

vi.mock("@infra/prisma", () => ({ Prisma: {} }));

/** A tenant provider that reports no context, so the Unit of Work binds no GUC. */
const NO_TENANT: ConstructorParameters<typeof PrismaUnitOfWork>[1] = {
  getTenantContext: () => undefined,
  getSystemContext: () => undefined,
};

const { PrismaAdminSessionRepository } =
  await import("../../../../src/infrastructure/repositories/PrismaAdminSessionRepository.js");

interface MockPrisma {
  adminSession: {
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
}

function makePrisma(): MockPrisma {
  return {
    adminSession: {
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
}

describe("PrismaAdminSessionRepository", () => {
  let prisma: MockPrisma;
  let repo: InstanceType<typeof PrismaAdminSessionRepository>;

  beforeEach(() => {
    prisma = makePrisma();
    repo = new PrismaAdminSessionRepository(prisma as never);
  });

  it("updateRefreshTokenHash rotates the hash by session id", async () => {
    await repo.updateRefreshTokenHash("sess-1", "h2");
    expect(prisma.adminSession.update).toHaveBeenCalledWith({
      where: { id: "sess-1" },
      data: { refreshTokenHash: "h2" },
    });
  });

  it("revokeAllForUser deactivates active sessions, stores the reason on each, and returns the count", async () => {
    prisma.adminSession.updateMany.mockResolvedValue({ count: 3 });
    const count = await repo.revokeAllForUser("u-1", "PASSWORD_REISSUED");
    expect(prisma.adminSession.updateMany).toHaveBeenCalledWith({
      where: { userId: "u-1", isActive: true },
      data: { isActive: false, revokedAt: expect.any(Date), revokeReason: "PASSWORD_REISSUED" },
    });
    expect(count).toBe(3);
  });
});

describe("PrismaAdminSessionRepository inside a unit of work", () => {
  let base: MockPrisma & { $transaction: ReturnType<typeof vi.fn> };
  let tx: MockPrisma;
  let repo: InstanceType<typeof PrismaAdminSessionRepository>;

  beforeEach(() => {
    tx = makePrisma();
    // Prisma hands an interactive transaction its own client: a call on `tx` ran inside it.
    base = {
      ...makePrisma(),
      $transaction: vi.fn(async (work: (client: MockPrisma) => Promise<unknown>) => work(tx)),
    };
    repo = new PrismaAdminSessionRepository(base as never);
  });

  it("returns the count of the transaction's client, and writes nothing through the base client, when revokeAllForUser runs inside an open unit of work", async () => {
    tx.adminSession.updateMany.mockResolvedValue({ count: 2 });
    const uow = new PrismaUnitOfWork(base as never, NO_TENANT);

    const count = await uow.executeInTransaction(() =>
      repo.revokeAllForUser("u-1", "PASSWORD_REISSUED")
    );

    expect(count).toBe(2);
    expect(base.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.adminSession.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.adminSession.updateMany).toHaveBeenCalledWith({
      where: { userId: "u-1", isActive: true },
      data: { isActive: false, revokedAt: expect.any(Date), revokeReason: "PASSWORD_REISSUED" },
    });
    expect(base.adminSession.updateMany).not.toHaveBeenCalled();
  });
});
