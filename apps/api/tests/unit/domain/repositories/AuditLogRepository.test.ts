/**
 * @file AuditLogRepository.test.ts
 * @description Contract tests for the audit-log port. Exercises an in-memory
 *              reference implementation against the semantics every adapter must
 *              honour: create, actor attribution, and compliance-preserving user
 *              anonymization.
 * @layer infrastructure
 */
import { describe, it, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { InMemoryAuditLogRepository } from "../../helpers/InMemoryAuditLogRepository.js";
import {
  AUDIT_ACTOR_TYPE,
  deriveActorType,
  normalizeAuditActorInput,
} from "@core/domain/repositories/AuditLogRepository.js";
import type { AuditLogCreateInput } from "@core/domain/repositories/AuditLogRepository.js";

const entry = (overrides?: Partial<AuditLogCreateInput>): AuditLogCreateInput => ({
  action: "USER_LOGIN",
  actorType: AUDIT_ACTOR_TYPE.SYSTEM,
  details: { category: "AUTHENTICATION" },
  success: true,
  ...overrides,
});

describe("AuditLogRepository contract", () => {
  let repo: InMemoryAuditLogRepository;
  beforeEach(() => {
    repo = new InMemoryAuditLogRepository();
  });

  it("omits userId/resource when not provided (stored as null)", async () => {
    await repo.create(entry());
    const all = repo.rows;
    assert.strictEqual(all[0]?.userId, null);
    assert.strictEqual(all[0]?.resource, null);
  });

  it("anonymizeUser nulls userId, preserves the rows, and returns the count", async () => {
    await repo.create(entry({ userId: "u-1" }));
    await repo.create(entry({ userId: "u-1" }));
    await repo.create(entry({ userId: "u-2" }));
    const count = await repo.anonymizeUser("u-1");
    assert.strictEqual(count, 2);
    assert.strictEqual(repo.rows.filter((row) => row.userId === "u-1").length, 0);
    assert.strictEqual(repo.rows.length, 3);
    assert.strictEqual(repo.rows.filter((row) => row.userId === "u-2").length, 1);
  });

  describe("polymorphic actor", () => {
    it("exposes exactly the SYSTEM/ADMIN/CUSTOMER discriminator values", () => {
      assert.deepStrictEqual(Object.values(AUDIT_ACTOR_TYPE).sort(), [
        "ADMIN",
        "CUSTOMER",
        "SYSTEM",
      ]);
    });

    it("stores a customer actor with customerUserId and actorType CUSTOMER, null userId", async () => {
      await repo.create(
        entry({
          actorType: AUDIT_ACTOR_TYPE.CUSTOMER,
          customerUserId: "cust-1",
          accountId: "acc-A",
          action: "CUSTOMER_MFA_ENABLED",
        })
      );
      const row = repo.rows[0];
      assert.strictEqual(row?.actorType, "CUSTOMER");
      assert.strictEqual(row?.customerUserId, "cust-1");
      assert.strictEqual(row?.userId, null);
    });

    it("stores an admin actor with actorType ADMIN and null customerUserId", async () => {
      await repo.create(
        entry({ actorType: AUDIT_ACTOR_TYPE.ADMIN, userId: "admin-1", action: "ADMIN_LOGIN" })
      );
      const row = repo.rows[0];
      assert.strictEqual(row?.actorType, "ADMIN");
      assert.strictEqual(row?.userId, "admin-1");
      assert.strictEqual(row?.customerUserId, null);
    });

    it("anonymizeUser nulls userId but keeps actorType ADMIN (attribution survives DSAR)", async () => {
      await repo.create(entry({ actorType: AUDIT_ACTOR_TYPE.ADMIN, userId: "admin-1" }));
      const count = await repo.anonymizeUser("admin-1");
      assert.strictEqual(count, 1);
      assert.strictEqual(repo.rows[0]?.userId, null);
      assert.strictEqual(repo.rows[0]?.actorType, "ADMIN");
    });

    it("create rejects a dual-FK row, mimicking the DB exclusive-arc CHECK", async () => {
      // The in-memory helper stands in for the DB CHECK so a dual-FK escape
      // that bypasses normalization fails loudly in unit tests instead of
      // silently persisting an invalid row.
      await assert.rejects(
        repo.create(entry({ userId: "admin-1", customerUserId: "cust-1" })),
        /AuditLog_actor_exclusive_arc_check/
      );
    });
  });

  describe("deriveActorType — canonical FK-wins derivation (single-sourced for direct writers)", () => {
    it("derives ADMIN when userId is present and actorType is absent", () => {
      assert.strictEqual(deriveActorType({ userId: "admin-1" }), "ADMIN");
    });

    it("derives CUSTOMER when customerUserId is present and actorType is absent", () => {
      assert.strictEqual(deriveActorType({ customerUserId: "cust-1" }), "CUSTOMER");
    });

    it("derives SYSTEM when neither FK nor actorType is present", () => {
      assert.strictEqual(deriveActorType({}), "SYSTEM");
    });

    it("derivation-wins: userId overrides a conflicting explicit actorType", () => {
      assert.strictEqual(
        deriveActorType({ userId: "admin-1", actorType: AUDIT_ACTOR_TYPE.SYSTEM }),
        "ADMIN"
      );
    });

    it("derivation-wins: customerUserId overrides a conflicting explicit actorType", () => {
      assert.strictEqual(
        deriveActorType({ customerUserId: "cust-1", actorType: AUDIT_ACTOR_TYPE.SYSTEM }),
        "CUSTOMER"
      );
    });

    it("honors an explicit actorType only when neither FK is present", () => {
      assert.strictEqual(deriveActorType({ actorType: AUDIT_ACTOR_TYPE.SYSTEM }), "SYSTEM");
    });
  });

  describe("normalizeAuditActorInput — single-source dual-FK normalization for direct writers", () => {
    it("drops customerUserId and flags droppedFk when both FKs are set (userId wins → ADMIN)", () => {
      const result = normalizeAuditActorInput({ userId: "admin-1", customerUserId: "cust-1" });
      assert.strictEqual(result.actorType, "ADMIN");
      assert.strictEqual(result.userId, "admin-1");
      assert.strictEqual(result.customerUserId, undefined);
      assert.strictEqual(result.droppedFk, "customerUserId");
    });

    it("passes a lone userId through as ADMIN with no droppedFk", () => {
      const result = normalizeAuditActorInput({ userId: "admin-1" });
      assert.strictEqual(result.actorType, "ADMIN");
      assert.strictEqual(result.userId, "admin-1");
      assert.strictEqual(result.customerUserId, undefined);
      assert.strictEqual(result.droppedFk, undefined);
    });

    it("passes a lone customerUserId through as CUSTOMER with no droppedFk", () => {
      const result = normalizeAuditActorInput({ customerUserId: "cust-1" });
      assert.strictEqual(result.actorType, "CUSTOMER");
      assert.strictEqual(result.customerUserId, "cust-1");
      assert.strictEqual(result.userId, undefined);
      assert.strictEqual(result.droppedFk, undefined);
    });

    it("returns SYSTEM with no FKs when neither FK nor actorType is present", () => {
      const result = normalizeAuditActorInput({});
      assert.strictEqual(result.actorType, "SYSTEM");
      assert.strictEqual(result.userId, undefined);
      assert.strictEqual(result.customerUserId, undefined);
      assert.strictEqual(result.droppedFk, undefined);
    });

    it("honors an explicit actorType when no FK contradicts it", () => {
      const result = normalizeAuditActorInput({ actorType: AUDIT_ACTOR_TYPE.SYSTEM });
      assert.strictEqual(result.actorType, "SYSTEM");
      assert.strictEqual(result.userId, undefined);
      assert.strictEqual(result.customerUserId, undefined);
      assert.strictEqual(result.droppedFk, undefined);
    });
  });
});
