/**
 * @file actorOfTheOtherRoutes.test.ts
 * @description Pins, through the real plugins, authentication guard and token signer, that the
 *              brand, AI, team, trend, inbox, thread and template routes act as the signed-in
 *              Member and for that Member's Organization, whatever identity the request names.
 * @layer infrastructure
 */

import Fastify, { type FastifyInstance, type FastifyPluginAsync } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@infra/prisma";
import { tenantGuardCheck } from "@infra/prisma/extensions/tenantGuard.js";
import { InMemoryCacheAdapter } from "@adapters/cache-redis";
import { ok } from "@shared/types";
import aiRoutes from "../../../src/ai/routes.js";
import { promptTemplateRoutes } from "../../../src/ai/promptTemplateRoutes.js";
import { analyticsRoutes } from "../../../src/analytics/analyticsRoutes.js";
import { signCustomerAccessToken } from "../../../src/auth/customerJwt.js";
import { brandKitRoutes } from "../../../src/brand-kit/brandKitRoutes.js";
import { brandVoiceRoutes } from "../../../src/brand-voice/brandVoiceRoutes.js";
import { conversationNoteRoutes } from "../../../src/inbox/conversationNoteRoutes.js";
import { inboxRoutes } from "../../../src/inbox/inboxRoutes.js";
import type { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { getSystemContext, getTenantContext } from "../../../src/security/tenantContext.js";
import { teamRoutes } from "../../../src/team/teamRoutes.js";
import { templateRoutes } from "../../../src/templates/templateRoutes.js";
import { trendRadarRoutes } from "../../../src/trends/trendRadarRoutes.js";
import { FIXTURE_SESSION_ID } from "../helpers/sessionStateDouble.js";
import { createRouteTestContainer } from "../helpers/testContainer.js";

const OWN_ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const SIGNER = "33333333-3333-4333-8333-333333333333";
const COLLEAGUE = "44444444-4444-4444-8444-444444444444";
const THING = "55555555-5555-4555-8555-555555555555";
const PROJECT = "66666666-6666-4666-8666-666666666666";

const TOKEN = signCustomerAccessToken({
  sub: SIGNER,
  sid: FIXTURE_SESSION_ID,
  accountId: OWN_ORG,
  roleId: "role-member",
  roleName: "MEMBER",
  permissions: [],
});

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

let app: FastifyInstance;
let container: Container;

beforeEach(() => {
  container = createRouteTestContainer({ prisma });
  app = Fastify({ logger: false });
  app.decorate("container", container);
});

afterEach(async () => {
  await app.close();
});

/** Registers one plugin and sends it one request signed by the Member. */
async function send(
  plugin: FastifyPluginAsync,
  method: Method,
  url: string,
  payload?: Record<string, unknown>
) {
  await app.register(plugin);
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${TOKEN}` },
    ...(payload !== undefined && { payload }),
  });
}

/** Puts a recording use case in the container. */
function recordUseCase(token: symbol, value: unknown = null) {
  const execute = vi.fn(async (_input: unknown) => ok(value));
  container.registerInstance(token, { execute });
  return execute;
}

const VOICE = { name: "House voice", systemPrompt: "Speak plainly" };
const PROMPT = { name: "Launch", category: "Sales", platforms: ["X"], prompt: "Write {{x}}" };
const INVITATION = { email: "new@example.com", name: "New Member" };

interface OrganizationCase {
  readonly route: string;
  readonly plugin: FastifyPluginAsync;
  readonly token: symbol;
  readonly method: Method;
  readonly bare: string;
  readonly naming: string;
  readonly body?: Record<string, unknown>;
}

const ORGANIZATION_CASES: readonly OrganizationCase[] = [
  {
    route: "GET /ai/brand-voice",
    plugin: brandVoiceRoutes,
    token: TOKENS.GetBrandVoiceQuery,
    method: "GET",
    bare: "/ai/brand-voice",
    naming: `/ai/brand-voice?accountId=${OTHER_ORG}`,
  },
  {
    route: "POST /ai/brand-voice",
    plugin: brandVoiceRoutes,
    token: TOKENS.UpsertBrandVoiceUseCase,
    method: "POST",
    bare: "/ai/brand-voice",
    naming: "/ai/brand-voice",
    body: VOICE,
  },
  {
    route: "GET /ai-templates",
    plugin: promptTemplateRoutes,
    token: TOKENS.ListAIPromptTemplatesQuery,
    method: "GET",
    bare: "/ai-templates",
    naming: `/ai-templates?accountId=${OTHER_ORG}`,
  },
  {
    route: "POST /ai-templates",
    plugin: promptTemplateRoutes,
    token: TOKENS.CreateAIPromptTemplateUseCase,
    method: "POST",
    bare: "/ai-templates",
    naming: "/ai-templates",
    body: PROMPT,
  },
  {
    route: "DELETE /ai-templates/:id",
    plugin: promptTemplateRoutes,
    token: TOKENS.DeleteAIPromptTemplateUseCase,
    method: "DELETE",
    bare: `/ai-templates/${THING}`,
    naming: `/ai-templates/${THING}?accountId=${OTHER_ORG}`,
  },
  {
    route: "GET /team",
    plugin: teamRoutes,
    token: TOKENS.GetTeamMembersQuery,
    method: "GET",
    bare: "/team",
    naming: `/team?accountId=${OTHER_ORG}`,
  },
  {
    route: "POST /team/invite",
    plugin: teamRoutes,
    token: TOKENS.InviteTeamMemberUseCase,
    method: "POST",
    bare: "/team/invite",
    naming: "/team/invite",
    body: INVITATION,
  },
  {
    route: "GET /trends/radar",
    plugin: trendRadarRoutes,
    token: TOKENS.GetTrendRadarQuery,
    method: "GET",
    bare: "/trends/radar",
    naming: `/trends/radar?accountId=${OTHER_ORG}`,
  },
];

describe("the Organization of a request", () => {
  it.each(ORGANIZATION_CASES)(
    "is the session's on $route, whether the request names another or none",
    async ({ plugin, token, method, bare, naming, body }) => {
      const execute = recordUseCase(token);

      const named = await send(plugin, method, naming, body && { ...body, accountId: OTHER_ORG });
      const silent = await app.inject({
        method,
        url: bare,
        headers: { authorization: `Bearer ${TOKEN}` },
        ...(body !== undefined && { payload: body }),
      });

      expect(named.statusCode).toBeLessThan(300);
      expect(named.statusCode).toBe(silent.statusCode);
      expect(execute.mock.calls).toHaveLength(2);
      expect(execute.mock.calls[0]).toEqual([expect.objectContaining({ accountId: OWN_ORG })]);
      expect(execute.mock.calls[1]).toEqual(execute.mock.calls[0]);
    }
  );

  it("gives an AI generation the session's Organization and its brand voice", async () => {
    const voice = recordUseCase(TOKENS.GetBrandVoiceQuery, {
      isActive: true,
      systemPrompt: "Speak plainly",
    });
    const generateContent = vi.fn(async () => ({ content: "text" }));
    container.registerInstance(TOKENS.AIService, { generateContent });
    const messages = [{ role: "user", content: "Write" }];

    await send(aiRoutes, "POST", "/generate", { messages, accountId: OTHER_ORG });

    expect(voice.mock.calls).toEqual([[{ accountId: OWN_ORG }]]);
    expect(generateContent.mock.calls).toEqual([
      [[{ role: "system", content: "Speak plainly" }, ...messages], undefined, OWN_ORG],
    ]);
  });

  it.each([
    ["DELETE", "/ai/brand-voice", brandVoiceRoutes, TOKENS.DeleteBrandVoiceUseCase],
    ["GET", "/brand-kit", brandKitRoutes, TOKENS.GetBrandKitQuery],
    ["PUT", "/brand-kit", brandKitRoutes, TOKENS.UpsertBrandKitUseCase],
    ["DELETE", "/brand-kit", brandKitRoutes, TOKENS.DeleteBrandKitUseCase],
  ] as const)(
    "answers 404 to %s %s/:accountId when the path names another",
    async (method, path, plugin, token) => {
      const execute = recordUseCase(token);
      const body = method === "PUT" ? { primaryColor: "#112233" } : undefined;

      const foreign = await send(plugin, method, `${path}/${OTHER_ORG}`, body);
      const own = await app.inject({
        method,
        url: `${path}/${OWN_ORG}`,
        headers: { authorization: `Bearer ${TOKEN}` },
        ...(body !== undefined && { payload: body }),
      });

      expect(foreign.statusCode).toBe(404);
      expect(own.statusCode).toBe(200);
      expect(execute.mock.calls).toEqual([[expect.objectContaining({ accountId: OWN_ORG })]]);
    }
  );
});

describe("the Member who resolves a conversation", () => {
  it("is the signer, whether the body names a colleague or is absent", async () => {
    const execute = recordUseCase(TOKENS.ResolveConversationUseCase);
    const url = `/inbox/conversations/${THING}/resolve`;

    const named = await send(inboxRoutes, "PATCH", url, { resolvedById: COLLEAGUE });
    const silent = await app.inject({
      method: "PATCH",
      url,
      headers: { authorization: `Bearer ${TOKEN}` },
    });

    expect([named.statusCode, silent.statusCode]).toEqual([200, 200]);
    const input = { conversationId: THING, resolvedById: SIGNER };
    expect(execute.mock.calls).toEqual([[input], [input]]);
  });
});

describe("conversation notes", () => {
  /** Real use cases over one conversation of the given Organization and its notes. */
  function conversationOf(accountId: string) {
    const save = vi.fn(async () => ok(undefined));
    const findByConversation = vi.fn(async () => []);
    container.registerInstance(TOKENS.SocialConversationRepository, {
      findById: async () => ok({ accountId: { value: accountId } }),
    });
    container.registerInstance(TOKENS.ConversationNoteRepository, { save, findByConversation });
    container.registerInstance(TOKENS.UnitOfWork, {
      executeInTransaction: async (work: () => Promise<unknown>) => work(),
    });
    return { save, findByConversation };
  }

  it("answers 404 to a note on a conversation of another Organization and writes nothing", async () => {
    const { save } = conversationOf(OTHER_ORG);

    const response = await send(
      conversationNoteRoutes,
      "POST",
      `/inbox/conversations/${THING}/notes`,
      { body: "A note" }
    );

    expect(response.statusCode).toBe(404);
    expect(save).not.toHaveBeenCalled();
  });

  it("answers 404 to the notes of a conversation of another Organization and reads none", async () => {
    const { findByConversation } = conversationOf(OTHER_ORG);

    const response = await send(
      conversationNoteRoutes,
      "GET",
      `/inbox/conversations/${THING}/notes`
    );

    expect(response.statusCode).toBe(404);
    expect(findByConversation).not.toHaveBeenCalled();
  });

  it("writes the note of the signer on a conversation of its own Organization", async () => {
    const { save } = conversationOf(OWN_ORG);

    const response = await send(
      conversationNoteRoutes,
      "POST",
      `/inbox/conversations/${THING}/notes`,
      { body: "A note", authorId: COLLEAGUE }
    );

    expect(response.statusCode).toBe(201);
    expect(save.mock.calls).toEqual([[expect.objectContaining({ authorId: SIGNER })]]);
  });
});

describe("thread analytics", () => {
  /** The real service over one thread of the given Organization. */
  function threadOf(accountId: string) {
    const cache = new InMemoryCacheAdapter();
    const getByProjectId = vi.fn(async () => []);
    container.registerInstance(TOKENS.CachePort, cache);
    container.registerInstance(TOKENS.RealtimeAnalyticsService, {});
    container.registerInstance(TOKENS.AnalyticsReadRepository, { getByPostIds: async () => [] });
    container.registerInstance(TOKENS.ThreadReadRepository, {
      getById: async () => ({
        id: THING,
        postId: "post-1",
        strategy: "MANUAL",
        createdAt: new Date(0),
        updatedAt: new Date(0),
        tweets: [],
        post: { project: { accountId } },
      }),
      getByIds: async () => [],
      getByProjectId,
    });
    container.registerInstance(TOKENS.ProjectQueryRepository, {
      getProjectAccess: async (caller: string) => caller === accountId,
    });
    return { getByProjectId };
  }

  it("answers 404 to a thread of another Organization, also once its owner has read it", async () => {
    threadOf(OTHER_ORG);
    const ownerToken = signCustomerAccessToken({
      sub: COLLEAGUE,
      sid: FIXTURE_SESSION_ID,
      accountId: OTHER_ORG,
      roleId: "role-member",
      roleName: "MEMBER",
      permissions: [],
    });
    const url = `/threads/${THING}/performance`;

    const before = await send(analyticsRoutes, "GET", url);
    const owner = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    const after = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${TOKEN}` },
    });

    expect([before.statusCode, owner.statusCode, after.statusCode]).toEqual([404, 200, 404]);
  });

  it("answers 403 to a comparison over a project of another Organization and reads no thread", async () => {
    const { getByProjectId } = threadOf(OTHER_ORG);

    const response = await send(analyticsRoutes, "GET", `/threads/compare?postId=${PROJECT}`);

    expect(response.statusCode).toBe(403);
    expect(getByProjectId).not.toHaveBeenCalled();
  });

  it("compares the threads of a project of the signer's Organization", async () => {
    const { getByProjectId } = threadOf(OWN_ORG);

    const response = await send(analyticsRoutes, "GET", `/threads/compare?postId=${PROJECT}`);

    expect(response.statusCode).toBe(200);
    expect(getByProjectId.mock.calls).toEqual([[PROJECT]]);
  });
});

describe("template versions and A/B tests", () => {
  const guard = { getTenantContext, getSystemContext };

  /** A guarded `findFirst` that answers the row only to its own Organization. */
  function guardedRow(model: string, row: { accountId: string }) {
    return (args: { where: Record<string, unknown> }) =>
      tenantGuardCheck(
        {
          model,
          operation: "findFirst",
          args,
          query: async () => (args.where.accountId === row.accountId ? row : null),
        },
        guard
      );
  }

  /** The real service over one template of the given Organization, its version and its test. */
  function templateOf(accountId: string) {
    const version = { id: THING, templateId: THING, version: 1, content: "Hi", platforms: [] };
    const abTest = { id: THING, templateId: THING, name: "Test", status: "DRAFT" };
    const createVersion = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      ...version,
      ...data,
    }));
    const updateTest = vi.fn(async () => abTest);
    const signer = { accountId: OWN_ORG, firstName: "Ana", lastName: "Paz" };
    container.registerInstance(TOKENS.PrismaClient, {
      template: { findFirst: guardedRow("Template", { accountId }) },
      project: { findFirst: guardedRow("Project", { accountId }) },
      customerUser: { findFirst: guardedRow("CustomerUser", signer) },
      templateVersion: {
        findMany: async () => [version],
        updateMany: async () => ({ count: 1 }),
        create: createVersion,
      },
      aBTest: {
        findMany: async () => [abTest],
        findFirst: async () => abTest,
        update: updateTest,
      },
    });
    return { createVersion, updateTest };
  }

  const TEMPLATES = `/projects/${PROJECT}/templates`;
  const VERSIONS = `${TEMPLATES}/${THING}/versions`;

  it("signs a new version with the signer's id and name, whatever author the body names", async () => {
    const { createVersion } = templateOf(OWN_ORG);

    const response = await send(templateRoutes, "POST", VERSIONS, {
      content: "Hello",
      author: { id: COLLEAGUE, name: "Colleague" },
    });

    expect(response.statusCode).toBe(201);
    expect(createVersion.mock.calls[0]?.[0].data.author).toEqual({ id: SIGNER, name: "Ana Paz" });
  });

  it("answers 404 to a version of a template of another Organization and writes nothing", async () => {
    const { createVersion } = templateOf(OTHER_ORG);

    const response = await send(templateRoutes, "POST", VERSIONS, { content: "Hello" });

    expect(response.statusCode).toBe(404);
    expect(createVersion).not.toHaveBeenCalled();
  });

  it.each([
    ["versions", VERSIONS],
    ["A/B tests", `${TEMPLATES}/ab-tests`],
  ])("lists the %s of the signer's Organization and none of another", async (_name, url) => {
    templateOf(OTHER_ORG);
    const foreign = await send(templateRoutes, "GET", url);

    expect(foreign.json().data).toEqual([]);
  });

  it.each(["start", "stop"])(
    "answers 404 to the %s of an A/B test of another Organization and changes nothing",
    async (action) => {
      const { updateTest } = templateOf(OTHER_ORG);

      const response = await send(
        templateRoutes,
        "POST",
        `${TEMPLATES}/ab-tests/${THING}/${action}`
      );

      expect(response.statusCode).toBe(404);
      expect(updateTest).not.toHaveBeenCalled();
    }
  );

  it("starts an A/B test of the signer's Organization", async () => {
    const { updateTest } = templateOf(OWN_ORG);

    const response = await send(templateRoutes, "POST", `${TEMPLATES}/ab-tests/${THING}/start`);

    expect(response.statusCode).toBe(200);
    expect(updateTest).toHaveBeenCalledTimes(1);
  });
});
