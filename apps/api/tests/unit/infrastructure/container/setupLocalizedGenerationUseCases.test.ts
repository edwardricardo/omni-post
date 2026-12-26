/**
 * @file setupLocalizedGenerationUseCases.test.ts
 * @description Unit tests for the DI registration of the locale-native
 *              AI generation surface. Builds a real `Container`,
 *              pre-registers the two upstream collaborators
 *              (`AIServicePort`, `BrandVoiceRepository`) as stubs, runs
 *              the setup function, and asserts each of the 11 tokens
 *              resolves to an instance of the expected concrete class.
 *
 *              What this suite's Prisma client IS, stated so no green here is read for more
 *              than it proves: a bare object registered under `TOKENS.PrismaClient`. It is not
 *              the guarded, GUC-binding client the composition root builds, and under vitest the
 *              `@infra/prisma` singleton is a no-op Proxy answering every `$`-prefixed property
 *              with `async () => undefined`, so neither one would execute a query here. These
 *              tests therefore pin WIRING — which client instance each adapter receives — and
 *              never binding. The binding proof is
 *              `tests/integration/compositionRootTenantBinding.integration.test.ts`, on a real connection as
 *              the non-bypassing application role.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Container } from "../../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../../src/infrastructure/container/types.js";
import { setupLocalizedGenerationUseCases } from "../../../../src/infrastructure/container/setupLocalizedGenerationUseCases.js";
import { PrismaGlossaryRepository } from "../../../../src/infrastructure/repositories/PrismaGlossaryRepository.js";
import { PrismaStyleGuideRuleRepository } from "../../../../src/infrastructure/repositories/PrismaStyleGuideRuleRepository.js";
import { PrismaSemanticRetrievalAdapter } from "../../../../src/infrastructure/repositories/PrismaSemanticRetrievalAdapter.js";
import { EmbeddingService } from "@core/embeddings/EmbeddingService.js";
import { UpsertGlossaryTermUseCase } from "@core/glossary/UpsertGlossaryTermUseCase.js";
import { DeleteGlossaryTermUseCase } from "@core/glossary/DeleteGlossaryTermUseCase.js";
import { ListGlossaryByLocaleQuery } from "@core/glossary/ListGlossaryByLocaleQuery.js";
import { UpsertStyleGuideRuleUseCase } from "@core/style-guide/UpsertStyleGuideRuleUseCase.js";
import { DeleteStyleGuideRuleUseCase } from "@core/style-guide/DeleteStyleGuideRuleUseCase.js";
import { ListStyleGuideRulesByLocaleQuery } from "@core/style-guide/ListStyleGuideRulesByLocaleQuery.js";
import { GenerateLocalizedContentUseCase } from "@core/ai/GenerateLocalizedContentUseCase.js";

describe("setupLocalizedGenerationUseCases", () => {
  let container: Container;
  /** Stands in for the container's guarded client; identity is all this suite reads from it. */
  let prismaStub: object;

  beforeEach(() => {
    container = new Container();
    prismaStub = { marker: "container-prisma-client" };
    container.registerInstance(TOKENS.PrismaClient, prismaStub as never);
    container.registerInstance(TOKENS.AIServicePort, {} as never);
    container.registerInstance(TOKENS.BrandVoiceRepository, {} as never);
  });

  it("registers all 11 localized-generation tokens", () => {
    const register = vi.spyOn(container, "register");
    const registerInstance = vi.spyOn(container, "registerInstance");

    setupLocalizedGenerationUseCases(container);
    const registered = [...register.mock.calls, ...registerInstance.mock.calls].map(
      ([token]) => token
    );

    expect(registered).toContain(TOKENS.GlossaryRepository);
    expect(registered).toContain(TOKENS.StyleGuideRuleRepository);
    expect(registered).toContain(TOKENS.SemanticRetrievalPort);
    expect(registered).toContain(TOKENS.EmbeddingService);
    expect(registered).toContain(TOKENS.UpsertGlossaryTermUseCase);
    expect(registered).toContain(TOKENS.DeleteGlossaryTermUseCase);
    expect(registered).toContain(TOKENS.ListGlossaryByLocaleQuery);
    expect(registered).toContain(TOKENS.UpsertStyleGuideRuleUseCase);
    expect(registered).toContain(TOKENS.DeleteStyleGuideRuleUseCase);
    expect(registered).toContain(TOKENS.ListStyleGuideRulesByLocaleQuery);
    expect(registered).toContain(TOKENS.GenerateLocalizedContentUseCase);
  });

  it("resolves the repositories to their Prisma adapters", () => {
    setupLocalizedGenerationUseCases(container);

    expect(container.resolve(TOKENS.GlossaryRepository)).toBeInstanceOf(PrismaGlossaryRepository);
    expect(container.resolve(TOKENS.StyleGuideRuleRepository)).toBeInstanceOf(
      PrismaStyleGuideRuleRepository
    );
    expect(container.resolve(TOKENS.SemanticRetrievalPort)).toBeInstanceOf(
      PrismaSemanticRetrievalAdapter
    );
  });

  it("resolves the application services to their canonical classes", () => {
    setupLocalizedGenerationUseCases(container);

    expect(container.resolve(TOKENS.EmbeddingService)).toBeInstanceOf(EmbeddingService);
    expect(container.resolve(TOKENS.UpsertGlossaryTermUseCase)).toBeInstanceOf(
      UpsertGlossaryTermUseCase
    );
    expect(container.resolve(TOKENS.DeleteGlossaryTermUseCase)).toBeInstanceOf(
      DeleteGlossaryTermUseCase
    );
    expect(container.resolve(TOKENS.ListGlossaryByLocaleQuery)).toBeInstanceOf(
      ListGlossaryByLocaleQuery
    );
    expect(container.resolve(TOKENS.UpsertStyleGuideRuleUseCase)).toBeInstanceOf(
      UpsertStyleGuideRuleUseCase
    );
    expect(container.resolve(TOKENS.DeleteStyleGuideRuleUseCase)).toBeInstanceOf(
      DeleteStyleGuideRuleUseCase
    );
    expect(container.resolve(TOKENS.ListStyleGuideRulesByLocaleQuery)).toBeInstanceOf(
      ListStyleGuideRulesByLocaleQuery
    );
    expect(container.resolve(TOKENS.GenerateLocalizedContentUseCase)).toBeInstanceOf(
      GenerateLocalizedContentUseCase
    );
  });

  it("builds every adapter from the container's Prisma client, not the module singleton", () => {
    setupLocalizedGenerationUseCases(container);

    // Reading the private field is deliberate: the claim is about which INSTANCE the adapter
    // holds, and no public surface exposes that. Behaviourally the difference is invisible until
    // a real connection is involved, which is exactly how the raw-singleton wiring stayed
    // unnoticed — a repository that is DI-resolved and yet built from an unguarded client.
    const clientOf = (adapter: unknown): unknown =>
      (adapter as { prisma?: unknown }).prisma ?? undefined;

    expect(clientOf(container.resolve(TOKENS.GlossaryRepository))).toBe(prismaStub);
    expect(clientOf(container.resolve(TOKENS.StyleGuideRuleRepository))).toBe(prismaStub);
    expect(clientOf(container.resolve(TOKENS.SemanticRetrievalPort))).toBe(prismaStub);
  });

  it("treats use-case registrations as singletons (same instance on repeated resolve)", () => {
    setupLocalizedGenerationUseCases(container);

    const first = container.resolve(TOKENS.GenerateLocalizedContentUseCase);
    const second = container.resolve(TOKENS.GenerateLocalizedContentUseCase);
    expect(first).toBe(second);
  });
});
