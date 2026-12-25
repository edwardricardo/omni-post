/**
 * @file actorOfReviewsCommentsTasks.integration.test.ts
 * @description Who acts, and for which Organization, on the review, workflow, comment, task and
 *              notification routes, against the running application and a real database: two
 *              Members of one Organization and one of another sign the requests, each naming
 *              somebody else in the body or the query, and every row records or refuses the
 *              signer. Requires Postgres and Redis up (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { createApp } from "../../../src/index.js";
import {
  makeMemberFixtures,
  memberBearerOf,
  type MemberFixture,
} from "../helpers/memberFixtures.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

const TAG = `actor-reviews-${Date.now()}`;

/** What a request may carry beside its signer. */
type Payload = Record<string, unknown>;

describe("The actor of reviews, comments, tasks and notifications (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const members = makeMemberFixtures(prisma);
  const accountIds: string[] = [];
  let app: FastifyInstance;
  let requests = 0;
  let author: MemberFixture;
  let colleague: MemberFixture;
  let stranger: MemberFixture;
  let projectId: string;
  let postId: string;

  before(async () => {
    app = await createApp();
    await app.ready();
    const accountId = await seedOrganization();
    author = await members.create(accountId, { roleName: "MEMBER" });
    colleague = await members.create(accountId, { roleName: "MEMBER" });
    stranger = await members.create(await seedOrganization(), { roleName: "MEMBER" });
    ({ id: projectId } = await prisma.project.create({ data: { accountId, name: TAG } }));
  });

  // A post per case: its comments and its approval requests leave with it.
  beforeEach(async () => {
    ({ id: postId } = await prisma.post.create({
      data: { projectId, accountId: author.accountId, status: "DRAFT", version: 0 },
    }));
  });

  after(async () => {
    await app?.close();
    await prisma.task.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.approvalWorkflow.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.post.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.project.deleteMany({ where: { accountId: { in: accountIds } } });
    await prisma.auditLog.deleteMany({ where: { accountId: { in: accountIds } } });
    await members.remove();
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
    await prisma.$disconnect();
  });

  async function seedOrganization(): Promise<string> {
    const name = `${TAG}-${randomUUID()}`;
    const { id } = await prisma.account.create({ data: { name, email: `${name}@test.invalid` } });
    accountIds.push(id);
    return id;
  }

  const seedTask = () =>
    prisma.task.create({
      data: { accountId: author.accountId, title: "Review", createdById: author.id },
    });

  /** Sends one signed request, each from an address of its own so that no case spends another's rate limit. */
  async function send(
    signer: MemberFixture,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: Payload
  ) {
    requests += 1;
    const res = await app.inject({
      method,
      url,
      remoteAddress: `198.51.100.${requests}`,
      headers: { authorization: memberBearerOf(signer) },
      ...(payload !== undefined && { payload }),
    });
    return { status: res.statusCode, data: res.json().data };
  }

  async function submitPost(payload: Payload = {}): Promise<string> {
    const { status, data } = await send(
      author,
      "POST",
      `/posts/${postId}/submit-for-review`,
      payload
    );
    assert.equal(status, 201);
    return data.requestId;
  }

  describe("reviews", () => {
    it("records the signer as the submitter when the body names another Member", async () => {
      const requestId = await submitPost({ submitterId: colleague.id });

      const stored = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: requestId } });
      assert.equal(stored.submitterId, author.id);
    });

    for (const action of ["approve", "reject"] as const) {
      it(`refuses the submitter's own ${action} when the body names another reviewer`, async () => {
        const requestId = await submitPost();

        const { status } = await send(author, "POST", `/approvals/${requestId}/${action}`, {
          reviewerId: colleague.id,
        });

        assert.equal(status, 400);
        assert.equal(await prisma.approvalReview.count({ where: { requestId } }), 0);
      });

      it(`records the signer as the reviewer of a ${action} when the body names another`, async () => {
        const requestId = await submitPost();

        const { status } = await send(colleague, "POST", `/approvals/${requestId}/${action}`, {
          reviewerId: stranger.id,
        });

        assert.equal(status, 200);
        const reviews = await prisma.approvalReview.findMany({ where: { requestId } });
        assert.deepEqual(
          reviews.map((review) => review.reviewerId),
          [colleague.id]
        );
      });
    }

    it("answers the signer's own queue when the query names another reviewer", async () => {
      const requestId = await submitPost();
      const queueOf = async (signer: MemberFixture, reviewer: MemberFixture) => {
        const { data } = await send(signer, "GET", `/approvals/pending?reviewerId=${reviewer.id}`);
        return (data.approvals as { id: string }[]).map((approval) => approval.id);
      };

      assert.equal((await queueOf(colleague, author)).includes(requestId), true);
      assert.equal((await queueOf(author, colleague)).includes(requestId), false);
    });
  });

  describe("review workflows", () => {
    it("creates, lists and deletes in the signer's Organization when the request names another", async () => {
      const elsewhere = { accountId: stranger.accountId };
      const created = await send(author, "POST", "/approval-workflows", {
        ...elsewhere,
        name: `${TAG}-${randomUUID()}`,
        levels: [{ order: 1 }],
      });
      assert.equal(created.status, 201);
      const { workflowId: id } = created.data;

      const stored = await prisma.approvalWorkflow.findUniqueOrThrow({ where: { id } });
      const foreignRead = await send(
        stranger,
        "GET",
        `/approval-workflows/${id}?accountId=${author.accountId}`
      );
      const foreignDelete = await send(stranger, "DELETE", `/approval-workflows/${id}`, {
        accountId: author.accountId,
      });
      const ownRead = await send(colleague, "GET", `/approval-workflows/${id}`);
      const ownDelete = await send(colleague, "DELETE", `/approval-workflows/${id}`, elsewhere);

      assert.equal(stored.accountId, author.accountId);
      assert.deepEqual([foreignRead.status, foreignDelete.status], [404, 404]);
      assert.deepEqual([ownRead.status, ownDelete.status], [200, 200]);
    });
  });

  describe("comments", () => {
    it("records the signer as the author when the body names another Member", async () => {
      const { status, data } = await send(colleague, "POST", `/posts/${postId}/comments`, {
        authorId: author.id,
        body: "Signed by a colleague",
      });

      assert.equal(status, 201);
      const stored = await prisma.postComment.findUniqueOrThrow({ where: { id: data.id } });
      assert.equal(stored.authorId, colleague.id);
    });

    it("refuses an edit whose body names the comment's author as the editor", async () => {
      const comment = await prisma.postComment.create({
        data: { postId, authorId: author.id, body: "Original" },
      });

      const refused = await send(colleague, "PATCH", `/comments/${comment.id}`, {
        editorId: author.id,
        body: "Rewritten",
      });
      const accepted = await send(author, "PATCH", `/comments/${comment.id}`, { body: "Edited" });

      assert.deepEqual([refused.status, accepted.status], [400, 200]);
      const stored = await prisma.postComment.findUniqueOrThrow({ where: { id: comment.id } });
      assert.equal(stored.body, "Edited");
    });
  });

  describe("reviews and comments across two Organizations", () => {
    const UNKNOWN_ID = randomUUID();

    /** The stranger's answer for an id of the author's Organization, and for one that names nothing. */
    async function answersFor(
      method: "GET" | "POST" | "PATCH" | "DELETE",
      urlOf: (id: string) => string,
      id: string,
      payload?: Payload
    ) {
      const answer = async (named: string) => {
        requests += 1;
        const res = await app.inject({
          method,
          url: urlOf(named),
          remoteAddress: `198.51.100.${requests}`,
          headers: { authorization: memberBearerOf(stranger) },
          ...(payload !== undefined && { payload }),
        });
        return { status: res.statusCode, body: res.body.replaceAll(named, "<id>") };
      };
      return { foreign: await answer(id), unknown: await answer(UNKNOWN_ID) };
    }

    const seedComment = () =>
      prisma.postComment.create({ data: { postId, authorId: author.id, body: "Private" } });

    it("holds in the queue no request of another Organization", async () => {
      const requestId = await submitPost();

      const { status, data } = await send(stranger, "GET", "/approvals/pending");

      const ids = (data.approvals as { id: string }[]).map((approval) => approval.id);
      assert.equal(status, 200);
      assert.equal(ids.includes(requestId), false);
    });

    for (const action of ["approve", "reject"] as const) {
      it(`answers a foreign ${action} as one of a request that does not exist`, async () => {
        const requestId = await submitPost();

        const { foreign, unknown } = await answersFor(
          "POST",
          (id) => `/approvals/${id}/${action}`,
          requestId,
          {}
        );

        assert.equal(foreign.status, 404);
        assert.deepEqual(foreign, unknown);
        assert.equal(await prisma.approvalReview.count({ where: { requestId } }), 0);
      });
    }

    it("submits, reads and comments on a foreign post as on one that does not exist", async () => {
      await submitPost();
      await seedComment();

      const submitted = await answersFor(
        "POST",
        (id) => `/posts/${id}/submit-for-review`,
        postId,
        {}
      );
      const history = await answersFor("GET", (id) => `/posts/${id}/approvals`, postId);
      const listed = await answersFor("GET", (id) => `/posts/${id}/comments`, postId);
      const written = await answersFor("POST", (id) => `/posts/${id}/comments`, postId, {
        body: "From elsewhere",
      });

      assert.deepEqual(
        [submitted, history, listed, written].map(({ foreign }) => foreign.status),
        [404, 200, 200, 404]
      );
      for (const { foreign, unknown } of [submitted, history, listed, written]) {
        assert.deepEqual(foreign, unknown);
      }
      assert.equal(await prisma.approvalRequest.count({ where: { postId } }), 1);
      assert.equal(await prisma.postComment.count({ where: { postId } }), 1);
    });

    it("edits and deletes a foreign comment as one that does not exist", async () => {
      const { id } = await seedComment();
      const urlOf = (named: string) => `/comments/${named}`;

      const edited = await answersFor("PATCH", urlOf, id, { body: "Rewritten" });
      const deleted = await answersFor("DELETE", urlOf, id);

      assert.deepEqual([edited.foreign.status, deleted.foreign.status], [404, 404]);
      assert.deepEqual([edited.foreign, deleted.foreign], [edited.unknown, deleted.unknown]);
      const stored = await prisma.postComment.findUniqueOrThrow({ where: { id } });
      assert.deepEqual([stored.body, stored.deletedAt], ["Private", null]);
    });

    it("refuses a reply that names a foreign comment as its parent", async () => {
      const { id: parentId } = await seedComment();
      const { accountId } = stranger;
      const project = await prisma.project.create({ data: { accountId, name: TAG } });
      const ownPost = await prisma.post.create({
        data: { projectId: project.id, accountId, status: "DRAFT", version: 0 },
      });

      const { status } = await send(stranger, "POST", `/posts/${ownPost.id}/comments`, {
        body: "Planted",
        parentId,
      });

      assert.equal(status, 404);
      assert.equal(await prisma.postComment.count({ where: { parentId } }), 0);
    });
  });

  describe("tasks", () => {
    it("records the signer and its Organization when the body names others", async () => {
      const { data } = await send(colleague, "POST", "/tasks", {
        title: "Draft",
        createdById: author.id,
        accountId: stranger.accountId,
      });

      const stored = await prisma.task.findUniqueOrThrow({ where: { id: data.id } });
      assert.deepEqual([stored.createdById, stored.accountId], [colleague.id, colleague.accountId]);
    });

    for (const [action, field] of [
      ["complete", "completedById"],
      ["cancel", "cancelledById"],
    ] as const) {
      it(`refuses to ${action} a task for a Member that names its creator in the body`, async () => {
        const { id } = await seedTask();

        const refused = await send(colleague, "POST", `/tasks/${id}/${action}`, {
          accountId: author.accountId,
          [field]: author.id,
        });
        const untouched = await prisma.task.findUniqueOrThrow({ where: { id } });
        const accepted = await send(author, "POST", `/tasks/${id}/${action}`);

        assert.deepEqual([refused.status, accepted.status], [403, 200]);
        assert.equal(untouched.status, "OPEN");
      });
    }

    it("answers 404 to a Member of another Organization that names the task's", async () => {
      const { id } = await seedTask();
      const naming = { accountId: author.accountId };

      const statuses = [
        (await send(stranger, "GET", `/tasks/${id}?accountId=${author.accountId}`)).status,
        (await send(stranger, "PATCH", `/tasks/${id}`, { ...naming, title: "Taken" })).status,
        (await send(stranger, "POST", `/tasks/${id}/complete`, naming)).status,
        (await send(stranger, "POST", `/tasks/${id}/cancel`, naming)).status,
        (await send(stranger, "DELETE", `/tasks/${id}`, naming)).status,
      ];

      assert.deepEqual(statuses, [404, 404, 404, 404, 404]);
      const stored = await prisma.task.findUniqueOrThrow({ where: { id } });
      assert.deepEqual([stored.title, stored.status, stored.deletedAt], ["Review", "OPEN", null]);
    });

    it("lists the signer's Organization when the query names another", async () => {
      const { id } = await seedTask();

      const { status, data } = await send(stranger, "GET", `/tasks?accountId=${author.accountId}`);

      const ids = (data as { id: string }[]).map((task) => task.id);
      assert.equal(status, 200);
      assert.equal(ids.includes(id), false);
    });
  });

  describe("notifications", () => {
    it("answers 404 to every Member but the recipient, and leaves the notification unread", async () => {
      const { id } = await prisma.notification.create({
        data: { recipientId: author.id, type: "MENTION", title: "Mention", body: "You" },
      });
      const isRead = async () =>
        (await prisma.notification.findUniqueOrThrow({ where: { id } })).isRead;

      const refused = [
        (await send(colleague, "PATCH", `/notifications/${id}/read`)).status,
        (await send(stranger, "PATCH", `/notifications/${id}/read`)).status,
      ];
      const readByOthers = await isRead();
      const accepted = await send(author, "PATCH", `/notifications/${id}/read`);

      assert.deepEqual(refused, [404, 404]);
      assert.equal(readByOthers, false);
      assert.equal(accepted.status, 200);
      assert.equal(await isRead(), true);
    });
  });
});
