/**
 * @file cqrs.ts
 * @description The command side of CQRS: the command envelope, its handler and result
 *              contracts, the post commands with their schemas, and the bus that dispatches
 *              them. A command mutates state and returns the events it generated.
 * @layer domain
 */

import { z } from "zod";
import { EventStoreEvent } from "./events.js";
import { contentLocaleSchema } from "./types.js";

/**
 * Base Command interface - represents user intentions to change state
 */
export interface Command<T = unknown> {
  id: string;
  type: string;
  aggregateId: string;
  aggregateType: string;
  data: T;
  metadata: CommandMetadata;
  timestamp: Date;
}

/**
 * Command metadata for tracing and audit
 */
export interface CommandMetadata {
  userId?: string;
  sessionId?: string;
  correlationId: string;
  source: string;
  userAgent?: string;
  ipAddress?: string;
}

/**
 * Command Handler interface
 */
export interface CommandHandler<TCommand extends Command = Command, TResult = void> {
  commandType: string;
  handle(command: TCommand): Promise<CommandResult<TResult>>;
}

/**
 * Command execution result
 */
export interface CommandResult<T = void> {
  success: boolean;
  data?: T;
  events?: EventStoreEvent[];
  error?: string;
  validationErrors?: ValidationError[];
}

/**
 * Validation error structure
 */
export interface ValidationError {
  field: string;
  message: string;
  code: string;
  value?: unknown;
}

// Command Types - Post Management

/**
 * Post Commands
 */
export const POST_COMMANDS = {
  CREATE_POST: "post.create",
  UPDATE_POST: "post.update",
  SCHEDULE_POST: "post.schedule",
  PUBLISH_POST: "post.publish",
  COMPLETE_PUBLISHING: "post.complete-publishing",
  DELETE_POST: "post.delete",
  CANCEL_SCHEDULED_POST: "post.cancel-schedule",
} as const;

/**
 * Create Post Command
 *
 * The Post aggregate is platform-agnostic: it owns content (body, title,
 * locale, tags) and nothing else. Channel selection, media attachment,
 * and scheduling are cross-cutting concerns owned by downstream saga
 * steps (SchedulePublishingJobsStep) — not by Create. Including those
 * fields here would couple Post creation to publishing, which is exactly
 * what the saga split is meant to undo.
 */
export const CreatePostCommandSchema = z.object({
  id: z.string(),
  type: z.literal(POST_COMMANDS.CREATE_POST),
  aggregateId: z.string(),
  aggregateType: z.literal("Post"),
  data: z.object({
    projectId: z.string(),
    title: z.string().optional(),
    body: z.string(),
    locale: contentLocaleSchema.default("en"),
    tags: z.array(z.string()).optional(),
  }),
  metadata: z.object({
    userId: z.string().optional(),
    sessionId: z.string().optional(),
    correlationId: z.string(),
    source: z.string(),
    userAgent: z.string().optional(),
    ipAddress: z.string().optional(),
  }),
  timestamp: z.date(),
});

export type CreatePostCommand = z.infer<typeof CreatePostCommandSchema>;

/**
 * Update Post Command — CONTENT ONLY.
 *
 * It declares no `status` and no `publishedAt`, and `data` is `.strict()`, so a
 * command carrying either is REJECTED with `unrecognized_keys` rather than
 * stripped and silently ignored. Both halves are load-bearing. The field used
 * to exist while no consumer honoured it, which is exactly how a status
 * transition was routed into a content-only command and reported as success;
 * and Zod strips unknown keys by default, so removing the field without
 * `.strict()` would only move the silent drop from the handler into the parser.
 * The status transition has its own command — `post.complete-publishing` —
 * which carries the publish outcome and lets the aggregate decide the status.
 *
 * `expectedVersion` carries the OCC token from the caller (Azure saga §15-20).
 * Optional — when omitted, only the repository-level WHERE-clause guard applies.
 */
export const UpdatePostCommandSchema = z.object({
  id: z.string(),
  type: z.literal(POST_COMMANDS.UPDATE_POST),
  aggregateId: z.string(),
  aggregateType: z.literal("Post"),
  data: z
    .object({
      title: z.string().optional(),
      body: z.string().optional(),
      tags: z.array(z.string()).optional(),
      mediaIds: z.array(z.string()).optional(),
      expectedVersion: z.number().int().nonnegative().optional(),
    })
    .strict(),
  metadata: z.object({
    userId: z.string().optional(),
    sessionId: z.string().optional(),
    correlationId: z.string(),
    source: z.string(),
    userAgent: z.string().optional(),
    ipAddress: z.string().optional(),
  }),
  timestamp: z.date(),
});

export type UpdatePostCommand = z.infer<typeof UpdatePostCommandSchema>;

/**
 * Publish Post Command
 */
export const PublishPostCommandSchema = z.object({
  id: z.string(),
  type: z.literal(POST_COMMANDS.PUBLISH_POST),
  aggregateId: z.string(),
  aggregateType: z.literal("Post"),
  data: z.object({
    channelIds: z.array(z.string()),
    publishAt: z.date().optional(),
    priority: z.enum(["LOW", "NORMAL", "HIGH"]).default("NORMAL"),
  }),
  metadata: z.object({
    userId: z.string().optional(),
    sessionId: z.string().optional(),
    correlationId: z.string(),
    source: z.string(),
    userAgent: z.string().optional(),
    ipAddress: z.string().optional(),
  }),
  timestamp: z.date(),
});

export type PublishPostCommand = z.infer<typeof PublishPostCommandSchema>;

/**
 * Complete Post Publishing Command.
 *
 * Carries the publish OUTCOME — the channels that were scheduled and, for each
 * one, whether it published — so the promotion is decided from what actually
 * happened rather than from a target status the emitter chose. `data` is
 * `.strict()`: a key this contract does not declare is REJECTED with
 * `unrecognized_keys`, never stripped and silently ignored, because a command
 * that accepts a field nobody honours is how a status transition was routed
 * into a content-only command and reported as success.
 *
 * `channels` is `.min(1)`: an empty set would satisfy `every(success)` and read
 * as a vacuous total success.
 *
 * `expectedVersion` is optional — the reused-draft path holds no token and must
 * not fabricate one; when it is absent the persisted status decides.
 */
export const CompletePostPublishingCommandSchema = z.object({
  id: z.string(),
  type: z.literal(POST_COMMANDS.COMPLETE_PUBLISHING),
  aggregateId: z.string(),
  aggregateType: z.literal("Post"),
  data: z
    .object({
      outcome: z.object({
        channels: z
          .array(
            z.object({
              channelId: z.string().min(1),
              success: z.boolean(),
              // Provider receipts travel with the outcome once the publish
              // workers report them; nothing decides totality from them.
              externalId: z.string().optional(),
              error: z.string().optional(),
            })
          )
          .min(1),
      }),
      expectedVersion: z.number().int().nonnegative().optional(),
    })
    .strict(),
  metadata: z.object({
    userId: z.string().optional(),
    sessionId: z.string().optional(),
    correlationId: z.string(),
    source: z.string(),
    userAgent: z.string().optional(),
    ipAddress: z.string().optional(),
  }),
  timestamp: z.date(),
});

export type CompletePostPublishingCommand = z.infer<typeof CompletePostPublishingCommandSchema>;

// Utility Functions

/**
 * @function createCommand
 * @description Builds a command with a fresh id, a fresh correlation id and the current time.
 * @param type - The command type.
 * @param aggregateId - The id of the aggregate it targets.
 * @param aggregateType - The type of that aggregate.
 * @param data - The command's payload.
 * @param metadata - Its metadata; the optional fields are copied only when present.
 * @returns The command.
 */
export function createCommand<T>(
  type: string,
  aggregateId: string,
  aggregateType: string,
  data: T,
  metadata: Omit<CommandMetadata, "correlationId">
): Command<T> {
  return {
    id: `cmd-${globalThis.crypto.randomUUID()}`,
    type,
    aggregateId,
    aggregateType,
    data,
    metadata: {
      ...(metadata.userId && { userId: metadata.userId }),
      ...(metadata.sessionId && { sessionId: metadata.sessionId }),
      source: metadata.source,
      ...(metadata.userAgent && { userAgent: metadata.userAgent }),
      ...(metadata.ipAddress && { ipAddress: metadata.ipAddress }),
      correlationId: `corr-${globalThis.crypto.randomUUID()}`,
    },
    timestamp: new Date(),
  };
}

/**
 * @function validateCommand
 * @description Parses a command against its Zod schema.
 * @param command - The command, untyped.
 * @param schema - The schema it must satisfy.
 * @returns The parsed command, or a failure naming the first invalid field and listing every
 *   issue.
 */
export function validateCommand<T extends Command>(
  command: unknown,
  schema: z.ZodType
): CommandResult<T> {
  try {
    const validatedCommand = schema.parse(command) as T;
    return {
      success: true,
      data: validatedCommand,
    };
  } catch (error) {
    if (error instanceof z.ZodError) {
      const validationErrors = error.issues.map((err) => ({
        field: err.path.join("."),
        message: err.message,
        code: err.code,
      }));
      // Surface the first issue's field+message in the error string so saga
      // step retries do not collapse to an opaque "Validation failed" — when
      // a step.execute() fails, the saga only carries `error` forward, not
      // validationErrors. Without this, debugging a malformed command means
      // adding ad-hoc logging.
      const first = validationErrors[0];
      const detail = first ? ` (${first.field}: ${first.message})` : "";
      return {
        success: false,
        error: `Validation failed${detail}`,
        validationErrors,
      };
    }
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown validation error",
    };
  }
}

/**
 * CQRS bus interface for command dispatching
 */
export interface CQRSBus {
  executeCommand<TCommand extends Command, TResult = void>(
    command: TCommand
  ): Promise<CommandResult<TResult>>;

  registerCommandHandler<TCommand extends Command, TResult = void>(
    handler: CommandHandler<TCommand, TResult>
  ): void;
}
