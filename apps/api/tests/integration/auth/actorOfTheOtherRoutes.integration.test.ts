/**
 * @file actorOfTheOtherRoutes.integration.test.ts
 * @description The brand voice, team, inbox, thread and template routes over the real application
 *              and database, with two Members of one Organization and one of another: a request
 *              acts as the Member who signed in and reaches that Member's Organization only.
 * @layer infrastructure
 */

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { hashPassword } from "../../../src/auth/passwordHashing.js";
import { createApp } from "../../../src/index.js";
import { makeMemberFixtures, type MemberFixture } from "../helpers/memberFixtures.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

const TAG = `other-actors-${Date.now()}`;
const PASSWORD = "Fixture-Member-Pw-8r!";

/** One Organization with the things the routes act on. */
interface Workspace {
  readonly accountId: string;
  readonly projectId: string;
  readonly conversationId: string;
  readonly templateId: string;
  readonly threadId: string;
}

describe("Who acts, and for which Organization, on the other Members' routes (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const members = makeMemberFixtures(prisma);
  const accountIds: string[] = [];
  let app: FastifyInstance;
  let requests = 0;
  let own: Workspace;
  let foreign: Workspace;
  let signer: MemberFixture;
  let colleague: MemberFixture;
  let signerToken: string;
  let strangerToken: string;

  before(async () => {
    const passwordHash = await hashPassword(PASSWORD);
    app = await createApp();
    await app.ready();
    own = await seedWorkspace();
    foreign = await seedWorkspace();
    signer = await members.create(own.accountId, { roleName: "MEMBER", passwordHash });
    colleague = await members.create(own.accountId, { roleName: "MEMBER", passwordHash });
    const stranger = await members.create(foreign.accountId, { roleName: "MEMBER", passwordHash });
    signerToken = await signIn(signer);
    strangerToken = await signIn(stranger);
  });

  after(async () => {
    await app?.close();
    await prisma.auditLog.deleteMany({ where: { accountId: { in: accountIds } } });
    await members.remove();
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
    await prisma.$disconnect();
  });

  async function seedWorkspace(): Promise<Workspace> {
    const name = `${TAG}-${randomUUID()}`;
    const { id: accountId } = await prisma.account.create({
      data: { name, email: `${name}@test.invalid` },
    });
    accountIds.push(accountId);
    const { id: projectId } = await prisma.project.create({ data: { name, accountId } });
    const { id: channelId } = await prisma.channel.create({
      data: {
        accountId,
        projectId,
        provider: "FACEBOOK",
        handle: name,
        credentialsCiphertext: "",
        credentialsIv: "",
        credentialsAuthTag: "",
      },
    });
    const conversation = await prisma.socialConversation.create({
      data: { accountId, projectId, channelId, provider: "FACEBOOK", lastMessageAt: new Date() },
    });
    const template = await prisma.template.create({
      data: { accountId, projectId, name, category: "general", content: "Hello" },
    });
    const post = await prisma.post.create({ data: { accountId, projectId } });
    const thread = await prisma.thread.create({ data: { postId: post.id } });
    return {
      accountId,
      projectId,
      conversationId: conversation.id,
      templateId: template.id,
      threadId: thread.id,
    };
  }

  /** Sends one request, each from an address of its own so that no case spends another's rate limit. */
  async function send(
    method: "GET" | "POST" | "PATCH",
    url: string,
    { token, payload }: { token?: string; payload?: Record<string, unknown> } = {}
  ) {
    requests += 1;
    const res = await app.inject({
      method,
      url,
      remoteAddress: `198.51.100.${requests}`,
      ...(payload !== undefined && { payload }),
      ...(token !== undefined && { headers: { authorization: `Bearer ${token}` } }),
    });
    return { status: res.statusCode, body: res.json() as { data?: unknown } };
  }

  async function signIn({ email }: MemberFixture): Promise<string> {
    const res = await send("POST", "/auth/customer/login", {
      payload: { email, password: PASSWORD },
    });
    assert.equal(res.status, 200, "the fixture Member must be able to sign in");
    return (res.body.data as { accessToken: string }).accessToken;
  }

  it("saves the brand voice of the signer's Organization when the body names another", async () => {
    const payload = { accountId: foreign.accountId, name: "House", systemPrompt: "Speak plainly" };

    const saved = await send("POST", "/ai/brand-voice", { token: signerToken, payload });

    assert.equal(saved.status, 200);
    const voices = await prisma.brandVoice.findMany({ where: { accountId: { in: accountIds } } });
    assert.deepEqual(
      voices.map(({ accountId }) => accountId),
      [own.accountId]
    );
  });

  it("lists the signer's own team when the query names another Organization", async () => {
    const team = await send("GET", `/team?accountId=${foreign.accountId}`, { token: signerToken });

    const ids = (team.body.data as { id: string }[]).map(({ id }) => id);
    assert.deepEqual(new Set(ids), new Set([signer.id, colleague.id]));
  });

  it("records the signer as the one who resolved, when the body names a colleague", async () => {
    const resolved = await send("PATCH", `/inbox/conversations/${own.conversationId}/resolve`, {
      token: signerToken,
      payload: { resolvedById: colleague.id },
    });

    assert.equal(resolved.status, 200);
    const row = await prisma.socialConversation.findUniqueOrThrow({
      where: { id: own.conversationId },
    });
    assert.equal(row.resolvedById, signer.id);
  });

  it("refuses to read or write a note on a conversation of another Organization", async () => {
    const url = `/inbox/conversations/${foreign.conversationId}/notes`;

    const written = await send("POST", url, { token: signerToken, payload: { body: "A note" } });
    const read = await send("GET", url, { token: signerToken });

    assert.deepEqual([written.status, read.status], [404, 404]);
    const count = await prisma.conversationNote.count({
      where: { conversationId: foreign.conversationId },
    });
    assert.equal(count, 0);
  });

  it("answers a thread to its own Organization only, before and after it is cached", async () => {
    const url = `/threads/${foreign.threadId}/performance`;

    const before = await send("GET", url, { token: signerToken });
    const owner = await send("GET", url, { token: strangerToken });
    const after = await send("GET", url, { token: signerToken });
    const compared = await send("GET", `/threads/compare?postId=${foreign.projectId}`, {
      token: signerToken,
    });

    assert.deepEqual(
      [before.status, owner.status, after.status, compared.status],
      [404, 200, 404, 403]
    );
  });

  it("signs a template version with the signer and refuses one on a foreign template", async () => {
    const versionsOf = ({ projectId, templateId }: Workspace) =>
      `/projects/${projectId}/templates/${templateId}/versions`;
    const payload = { content: "Hello again", author: { id: colleague.id, name: "Colleague" } };

    const written = await send("POST", versionsOf(own), { token: signerToken, payload });
    const refused = await send("POST", versionsOf(foreign), { token: signerToken, payload });

    assert.deepEqual([written.status, refused.status], [201, 404]);
    const versions = await prisma.templateVersion.findMany({
      where: { templateId: { in: [own.templateId, foreign.templateId] } },
    });
    assert.deepEqual(
      versions.map(({ templateId, author }) => [
        templateId,
        (author as { id: string }).id === signer.id,
      ]),
      [[own.templateId, true]]
    );
  });
});
