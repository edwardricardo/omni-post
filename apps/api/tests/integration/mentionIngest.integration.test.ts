/**
 * @file mentionIngest.integration.test.ts
 * @description Ingests brand mentions through the real repository and use case, on the
 *   application's own role, so row security decides what each write and each probe sees. A
 *   mention lands in its own account, a repeated one adds no row, and the attribution and the
 *   optional fields survive the round trip. Fixtures and read-backs go through the owner channel.
 * @layer infrastructure
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@infra/prisma";
import { PrismaMentionRepository } from "@adapters/db-prisma";
import {
  MentionAggregate,
  type CreateMentionInput,
} from "@core/domain/aggregates/MentionAggregate.js";
import { AccountId, ProjectId } from "@core/domain/value-objects/EntityId.js";
import { IngestMentionUseCase } from "@core/listening/IngestMentionUseCase.js";
import { assertAppRoleSession, createAppRoleClient } from "./helpers/appRoleClient.js";
import { createSeedPrismaClient } from "./helpers/seedPrismaClient.js";

describe("Mention listening corpus integration (idempotency)", () => {
  let prisma: PrismaClient;
  let appPrisma: PrismaClient;
  let repository: PrismaMentionRepository;
  let accountId: string;
  let projectId: string;
  const tag = `mention-int-${Date.now()}`;

  before(async () => {
    prisma = createSeedPrismaClient();
    const account = await prisma.account.create({
      data: { email: `${tag}@test.com`, name: "Mention Integration Account" },
    });
    accountId = account.id;
    const project = await prisma.project.create({
      data: { accountId, name: `Mention Project ${tag}` },
    });
    projectId = project.id;
    appPrisma = createAppRoleClient();
    await assertAppRoleSession(appPrisma);
    repository = new PrismaMentionRepository(appPrisma);
  });

  after(async () => {
    await prisma.mention.deleteMany({ where: { accountId } });
    await prisma.trackedTerm.deleteMany({ where: { accountId } });
    await prisma.project.deleteMany({ where: { accountId } });
    await prisma.account.deleteMany({ where: { id: accountId } });
    await prisma.$disconnect();
    await appPrisma?.$disconnect();
  });

  const makeInput = (
    externalId: string,
    overrides: Partial<CreateMentionInput> = {}
  ): CreateMentionInput => ({
    accountId: AccountId.fromStringUnsafe(accountId),
    projectId: ProjectId.fromStringUnsafe(projectId),
    provider: "X",
    externalId,
    authorName: "Fan",
    authorProviderId: "u-1",
    body: "loving acme",
    providerCreatedAt: new Date("2026-03-01T10:20:30.000Z"),
    ...overrides,
  });

  const makeMention = (
    externalId: string,
    overrides: Partial<CreateMentionInput> = {}
  ): MentionAggregate => {
    const created = MentionAggregate.create(makeInput(externalId, overrides));
    assert.ok(created.ok, "the fixture must be a valid mention");
    return created.value;
  };

  /** What the table holds of one provider item, read past row security. */
  const storedRows = (externalId: string) =>
    prisma.mention.findMany({ where: { provider: "X", externalId } });

  it("persists a normalized mention with nullable enrichment fields", async () => {
    const mention = makeMention(`${tag}-e1`);

    const saved = await repository.save(mention);

    assert.deepStrictEqual(saved, { ok: true, value: undefined });
    const [row, ...others] = await storedRows(`${tag}-e1`);
    assert.strictEqual(others.length, 0);
    assert.partialDeepStrictEqual(row, {
      id: mention.id.value,
      accountId,
      projectId,
      body: "loving acme",
      authorProviderId: "u-1",
      providerCreatedAt: new Date("2026-03-01T10:20:30.000Z"),
      trackedTermId: null,
      sentimentScore: null,
      sentimentLabel: null,
    });
  });

  it("rejects a duplicate (provider, externalId) — the idempotency backstop", async () => {
    const first = makeMention(`${tag}-e2`);
    const second = makeMention(`${tag}-e2`);

    const answers = [await repository.save(first), await repository.save(second)];

    // The second row is refused and the caller is not: a provider item delivered again is no
    // failure of the ingest.
    assert.deepStrictEqual(
      answers.map((answer) => answer.ok),
      [true, true]
    );
    assert.deepStrictEqual(
      (await storedRows(`${tag}-e2`)).map((row) => row.id),
      [first.id.value]
    );
  });

  it("findFirst-then-create dedup (worker pattern) yields a single row", async () => {
    const useCase = new IngestMentionUseCase(repository);
    const input = { ...makeInput(`${tag}-e3`), accountId, projectId };

    const first = await useCase.execute(input);
    const second = await useCase.execute(input);

    const [row, ...others] = await storedRows(`${tag}-e3`);
    assert.strictEqual(others.length, 0);
    assert.deepStrictEqual(first, { ok: true, value: { id: row?.id, isNew: true } });
    assert.deepStrictEqual(second, { ok: true, value: { id: row?.id, isNew: false } });
  });

  it("stores tracked-term attribution + sentiment when later enriched", async () => {
    const term = await prisma.trackedTerm.create({
      data: { accountId, projectId, term: "acme", kind: "BRAND" },
    });
    const optional = {
      trackedTermId: term.id,
      authorHandle: "@fan",
      authorAvatarUrl: "https://cdn.example.test/fan.png",
      url: "https://x.example.test/fan/1",
      lang: "en",
      mediaUrls: ["https://cdn.example.test/1.png", "https://cdn.example.test/2.png"],
    };
    const mention = makeMention(`${tag}-e4`, optional);

    await repository.save(mention);

    // The repository writes no sentiment, so the enriched row is a fixture; it does read it back.
    await prisma.mention.update({
      where: { id: mention.id.value },
      data: { sentimentScore: 0.8, sentimentLabel: "POSITIVE" },
    });
    const read = await repository.findByProviderExternalId("X", `${tag}-e4`);
    assert.deepStrictEqual(read?.toJSON(), {
      ...mention.toJSON(),
      ...optional,
      sentimentScore: 0.8,
      sentimentLabel: "POSITIVE",
    });
  });
});
