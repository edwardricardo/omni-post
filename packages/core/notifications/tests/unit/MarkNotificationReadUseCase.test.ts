/**
 * @file MarkNotificationReadUseCase.test.ts
 * @description Unit tests for MarkNotificationReadUseCase over an in-memory repository: a Member
 *   marks its own notification as read, and another Member's is answered as one that does not
 *   exist.
 * @layer infrastructure
 */

import { beforeEach, describe, expect, it } from "vitest";
import { err, ok } from "@shared/types";
import { USE_CASE_ERRORS } from "@core/application/UseCase.js";
import { NotificationEntity } from "@core/domain/entities/Notification.js";
import { EntityNotFoundError } from "@core/domain/errors/index.js";
import type { NotificationRepository } from "@core/domain/repositories/NotificationRepository.js";
import { MarkNotificationReadUseCase } from "../../src/MarkNotificationReadUseCase.js";

const RECIPIENT_ID = "a1000000-0000-4000-8000-000000000001";
const COLLEAGUE_ID = "a1000000-0000-4000-8000-000000000002";
const UNKNOWN_ID = "a1000000-0000-4000-8000-000000000003";

/** The notifications of a case, and the ids of the ones marked as read. */
function makeRepository(notification: NotificationEntity) {
  const markedIds: string[] = [];
  const repository: NotificationRepository = {
    findByRecipient: async () => ({ items: [notification] }),
    findById: async (id) =>
      id === notification.id.value
        ? ok(notification)
        : err(new EntityNotFoundError("Notification", id)),
    save: async () => undefined,
    markAsRead: async (id) => {
      markedIds.push(id);
      return ok(undefined);
    },
    markAllAsRead: async () => 0,
    countUnread: async () => 1,
  };
  return { repository, markedIds };
}

function makeNotification(): NotificationEntity {
  const created = NotificationEntity.create({
    recipientId: RECIPIENT_ID,
    type: "MENTION",
    title: "You were mentioned",
    body: "Someone mentioned you in a post",
  });
  if (!created.ok) throw created.error;
  return created.value;
}

describe("MarkNotificationReadUseCase", () => {
  let notificationId: string;
  let markedIds: string[];
  let repository: NotificationRepository;
  let useCase: MarkNotificationReadUseCase;

  beforeEach(() => {
    const notification = makeNotification();
    notificationId = notification.id.value;
    ({ repository, markedIds } = makeRepository(notification));
    useCase = new MarkNotificationReadUseCase(repository);
  });

  it("marks the notification when the Member is its recipient", async () => {
    const result = await useCase.execute({ notificationId, recipientId: RECIPIENT_ID });

    expect(result.ok).toBe(true);
    expect(markedIds).toEqual([notificationId]);
  });

  it("returns NOT_FOUND and marks nothing when the notification is another Member's", async () => {
    const result = await useCase.execute({ notificationId, recipientId: COLLEAGUE_ID });

    expect(result).toMatchObject({ ok: false, error: { code: USE_CASE_ERRORS.NOT_FOUND } });
    expect(markedIds).toEqual([]);
  });

  it("answers another Member's notification with the message of one that does not exist", async () => {
    const foreign = await useCase.execute({ notificationId, recipientId: COLLEAGUE_ID });
    const unknown = await useCase.execute({
      notificationId: UNKNOWN_ID,
      recipientId: COLLEAGUE_ID,
    });

    expect(foreign).toMatchObject({
      ok: false,
      error: { message: `Notification not found: ${notificationId}` },
    });
    expect(unknown).toMatchObject({
      ok: false,
      error: { code: USE_CASE_ERRORS.NOT_FOUND, message: `Notification not found: ${UNKNOWN_ID}` },
    });
  });

  it("returns INTERNAL_ERROR when the repository cannot be read", async () => {
    repository.findById = async () => {
      throw new Error("connection lost");
    };

    const result = await useCase.execute({ notificationId, recipientId: RECIPIENT_ID });

    expect(result).toMatchObject({ ok: false, error: { code: USE_CASE_ERRORS.INTERNAL_ERROR } });
    expect(markedIds).toEqual([]);
  });
});
