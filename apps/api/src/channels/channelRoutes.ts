/**
 * @file channelRoutes.ts
 * @description REST API endpoints for managing social media channels including CRUD
 *              operations, credential storage, and platform mapping within projects.
 * @layer infrastructure
 */

import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { IdSchema } from "@packages/api-common";
import {
  Channel,
  ChannelId,
  ProjectId,
  AccountId,
  Provider,
  EntityNotFoundError,
  CONNECTION_STATUS,
} from "@core/domain/index.js";
import type { ChannelRepository } from "@core/domain/repositories/ChannelRepository.js";
import type { ProjectRepositoryPort } from "@core/domain/repositories/ProjectRepository.js";
import type { ChannelCredentialsCrypto } from "../security/ChannelCredentialsCrypto.js";
import { requireAdminAuth } from "../admin/auth/adminAuthMiddleware.js";
import { requireClientAuth } from "../auth/customerAuthMiddleware.js";
import { requirePermission } from "../auth/rbacMiddleware.js";
import { Permission } from "@core/domain/auth/Permission.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { PrismaClient } from "@infra/prisma";
import { BlueskyClient } from "@providers/bluesky";
import { SetPrimaryChannelUseCase } from "@core/channels/index.js";
import { USE_CASE_ERRORS } from "@core/application/UseCase.js";
import { withSystemContext } from "../security/tenantContext.js";

// ─── Schemas ────────────────────────────────────────────────────────────────

const CreateChannelBody = z.object({
  projectId: IdSchema,
  name: z.string().min(1).max(256),
  platform: z.enum(["X", "INSTAGRAM", "FACEBOOK", "YOUTUBE"]),
  credentials: z.record(z.string(), z.unknown()).optional(),
});

type CreateChannelBodyType = z.infer<typeof CreateChannelBody>;

const UpdateChannelBody = z.object({
  name: z.string().min(1).max(256).optional(),
  credentials: z.record(z.string(), z.unknown()).optional(),
});

type UpdateChannelBodyType = z.infer<typeof UpdateChannelBody>;

const ChannelParams = z.object({ channelId: IdSchema });
type ChannelParamsType = z.infer<typeof ChannelParams>;

const ProjectParams = z.object({ projectId: IdSchema });
type ProjectParamsType = z.infer<typeof ProjectParams>;

const BlueskyConnectBody = z.object({
  projectId: IdSchema,
  identifier: z.string().min(1).max(256),
  appPassword: z.string().regex(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/, {
    message: "App Password must be in format xxxx-xxxx-xxxx-xxxx",
  }),
});

type BlueskyConnectBodyType = z.infer<typeof BlueskyConnectBody>;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Rich channel DTO returned by the listing + single-resource endpoints. The
 * `client` dashboard renders this directly: `providerName`, `accountName`,
 * `profileImage`, `connectedAt`, `expiredAt`, `lastUsedAt`, and
 * `usage.postsThisMonth` are the columns the dashboard reads. `isConnected`
 * is derived (`status === CONNECTED && !needsReauth`) so the UI can render a
 * status badge without re-deriving it.
 */
interface ChannelView {
  id: string;
  projectId: string;
  projectName: string;
  /** Backwards-compatible alias for `accountName ?? handle` (older UI fields) */
  name: string;
  platform: string;
  provider: string;
  providerName: string;
  handle: string;
  accountName: string | null;
  profileImage: string | null;
  isPrimary: boolean;
  isConnected: boolean;
  needsReauth: boolean;
  status: string;
  connectedAt: string | null;
  expiredAt: string | null;
  lastUsedAt: string | null;
  usage: { postsThisMonth: number };
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Project a Channel entity into the API response shape. `projectName` and
 * `postsThisMonth` are looked up by the caller and passed in — keeping this
 * function pure means the same mapper serves both single-channel and list
 * endpoints with appropriate batching upstream.
 */
function toChannelView(
  channel: Channel,
  ctx: { projectName: string; postsThisMonth: number }
): ChannelView {
  const accountName = channel.accountName ?? null;
  return {
    id: channel.id.value,
    projectId: channel.projectId.value,
    projectName: ctx.projectName,
    name: accountName ?? channel.handle,
    platform: channel.provider.type,
    provider: channel.provider.type,
    providerName: channel.provider.displayName,
    handle: channel.handle,
    accountName,
    profileImage: channel.profileImage ?? null,
    isPrimary: channel.isPrimary,
    isConnected: channel.isConnected && !channel.needsReauth,
    needsReauth: channel.needsReauth,
    status: channel.status,
    connectedAt: (channel.connectedAt ?? channel.createdAt).toISOString(),
    expiredAt: channel.expiredAt?.toISOString() ?? null,
    lastUsedAt: channel.lastUsedAt?.toISOString() ?? null,
    usage: { postsThisMonth: ctx.postsThisMonth },
    createdAt: channel.createdAt,
    updatedAt: channel.updatedAt,
  };
}

// ─── Handler ─────────────────────────────────────────────────────────────────

class ChannelRouteHandler extends BaseRouteHandler {
  protected routeName = "channels";

  constructor(
    private readonly channelRepo: ChannelRepository,
    private readonly projectRepo: ProjectRepositoryPort,
    private readonly prismaClient: PrismaClient,
    private readonly setPrimaryUseCase: SetPrimaryChannelUseCase,
    private readonly credentialsCrypto: ChannelCredentialsCrypto
  ) {
    super();
  }

  /**
   * Cross-tenant ownership gate. Resolves the project for the input id,
   * checks that the calling customer's accountId matches the project's
   * accountId, and returns the project on success. On miss returns null
   * AFTER replying 404 — callers must early-return.
   *
   * The returned `accountId` is the verified owner's account as a RAW string
   * (not the `AccountId` value object). It is raw because both consumers feed
   * it straight into a Prisma write: `createChannel` wraps it with
   * `AccountId.fromStringUnsafe` at the entity boundary, and `connectBluesky`
   * passes it directly to `channel.upsert.create.accountId` (a string column).
   * Keeping the primitive here avoids a VO round-trip the callers would immediately unwrap.
   *
   * Anti-IDOR canon: 404 (not 403) prevents cross-tenant project-id
   * enumeration; the response shape is identical whether the project
   * does not exist or belongs to another tenant.
   */
  private async assertCallerOwnsProject(
    ctx: RouteContext,
    projectId: string
  ): Promise<{ id: ProjectId; name: string; accountId: string } | null> {
    const customer = ctx.request.customerUser;
    if (!customer) {
      this.sendError(ctx, 401, "Authentication required");
      return null;
    }
    const projectIdResult = ProjectId.fromString(projectId);
    if (!projectIdResult.ok) {
      this.sendError(ctx, 400, "Invalid project ID");
      return null;
    }
    const projectResult = await this.projectRepo.findById(projectIdResult.value);
    if (!projectResult.ok) {
      this.sendError(ctx, 404, "Project not found");
      return null;
    }
    const project = projectResult.value;
    if (project.accountId.toString() !== customer.accountId) {
      // Cross-tenant — 404 not 403 to prevent existence enumeration.
      this.sendError(ctx, 404, "Project not found");
      return null;
    }
    return {
      id: projectIdResult.value,
      name: project.name,
      accountId: project.accountId.toString(),
    };
  }

  /**
   * Cross-tenant ownership gate for channels. Loads the channel, then
   * verifies its project belongs to the calling customer's account.
   * Returns the channel on success, null after replying 404 on miss.
   */
  private async assertCallerOwnsChannel(
    ctx: RouteContext,
    channelId: string
  ): Promise<Channel | null> {
    const customer = ctx.request.customerUser;
    if (!customer) {
      this.sendError(ctx, 401, "Authentication required");
      return null;
    }
    const channelIdResult = ChannelId.fromString(channelId);
    if (!channelIdResult.ok) {
      this.sendError(ctx, 400, "Invalid channel ID");
      return null;
    }
    const findResult = await this.channelRepo.findById(channelIdResult.value);
    if (!findResult.ok) {
      this.sendError(ctx, 404, "Channel not found");
      return null;
    }
    const channel = findResult.value;
    const projectResult = await this.projectRepo.findById(channel.projectId);
    if (!projectResult.ok || projectResult.value.accountId.toString() !== customer.accountId) {
      // Cross-tenant — 404 to prevent enumeration.
      this.sendError(ctx, 404, "Channel not found");
      return null;
    }
    return channel;
  }

  /**
   * @method createChannel
   * @description POST /channels. Creates a channel within a project, on one of the Platforms the
   *   body accepts; any other Platform is answered 400. Credentials are optional at creation
   *   time: omitted or `{}` registers the channel PENDING for the OAuth flow to fill; anything
   *   else must satisfy the channel credentials invariant or the request is answered 400 with the
   *   invariant's message.
   * @param request - The request, whose body carries the project, the name, the Platform and the
   *   credentials
   * @param reply - The reply that carries the created channel, or the refusal
   */
  async createChannel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Creating channel");

    const bodyResult = await this.validateBody<CreateChannelBodyType>(ctx, CreateChannelBody);
    if (!bodyResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const { projectId, name, platform, credentials } = bodyResult.value;

    if (credentials !== undefined && Object.keys(credentials).length > 0) {
      const credentialsCheck = Channel.validateCredentials(credentials);
      if (!credentialsCheck.ok) return this.sendError(ctx, 400, credentialsCheck.error.message);
    }

    // Cross-tenant ownership gate (CWE-639): caller must own the project.
    const ownedProject = await this.assertCallerOwnsProject(ctx, projectId);
    if (!ownedProject) return; // helper already replied

    // Resolve provider value object
    const providerResult = Provider.fromString(platform);
    if (!providerResult.ok) {
      return this.sendError(ctx, 400, `Unknown platform: ${platform}`);
    }

    // `reconstitute`, not `Channel.create()`: a channel registered ahead of its
    // OAuth grant starts PENDING with `{}`, which `create()` refuses. Sent
    // credentials passed the same invariant above and are stored exactly as sent.
    const now = new Date();
    const channel = Channel.reconstitute(ChannelId.generate(), {
      projectId: ProjectId.fromStringUnsafe(projectId),
      accountId: AccountId.fromStringUnsafe(ownedProject.accountId),
      provider: providerResult.value,
      handle: name.trim(),
      credentials: credentials ?? {},
      status: CONNECTION_STATUS.PENDING,
      errorCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    const saveResult = await this.channelRepo.save(channel);
    if (!saveResult.ok) {
      this.logError(ctx, "Failed to save channel", { error: saveResult.error });
      return this.sendError(ctx, 500, "Failed to create channel");
    }

    this.logInfo(ctx, "Channel created", { channelId: channel.id.value });
    return this.sendSuccess(
      ctx,
      toChannelView(channel, { projectName: ownedProject.name, postsThisMonth: 0 }),
      201
    );
  }

  /**
   * Look up `projectName` + this-month usage for a single channel and return
   * the rich view. The list endpoint batches both lookups separately to avoid
   * the per-channel roundtrip; single-resource endpoints accept the cost.
   */
  private async enrichChannelView(channel: Channel): Promise<ChannelView> {
    const projectResult = await this.projectRepo.findById(channel.projectId);
    const projectName = projectResult.ok ? projectResult.value.name : "";
    const usage = await this.channelRepo.findUsageByChannelIds([channel.id.value]);
    const postsThisMonth = usage.get(channel.id.value)?.postsThisMonth ?? 0;
    return toChannelView(channel, { projectName, postsThisMonth });
  }

  /**
   * @method getChannel
   * @description GET /channels/:channelId. Answers one channel of the caller's account.
   * @param request - The request, whose params carry the channel id
   * @param reply - The reply that carries the channel, or the refusal
   */
  async getChannel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Getting channel");

    const paramsResult = await this.validateParams<ChannelParamsType>(ctx, ChannelParams);
    if (!paramsResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const { channelId } = paramsResult.value;

    // Cross-tenant ownership gate (CWE-639).
    const channel = await this.assertCallerOwnsChannel(ctx, channelId);
    if (!channel) return;

    return this.sendSuccess(ctx, await this.enrichChannelView(channel));
  }

  /**
   * @method listChannelsByProject
   * @description GET /projects/:projectId/channels. Lists the channels of one of the caller's
   *   projects. Project name is looked up once (all rows share the same project); usage is
   *   batched across all channels in a single `groupBy` query — no N+1.
   * @param request - The request, whose params carry the project id
   * @param reply - The reply that carries the channels, or the refusal
   */
  async listChannelsByProject(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Listing channels by project");

    const paramsResult = await this.validateParams<ProjectParamsType>(ctx, ProjectParams);
    if (!paramsResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const { projectId } = paramsResult.value;

    // Cross-tenant ownership gate (CWE-639).
    const ownedProject = await this.assertCallerOwnsProject(ctx, projectId);
    if (!ownedProject) return;

    const channels = await this.channelRepo.findByProjectId(ownedProject.id);
    const usageMap = await this.channelRepo.findUsageByChannelIds(channels.map((c) => c.id.value));
    const projectName = ownedProject.name;
    const views = channels.map((c) =>
      toChannelView(c, {
        projectName,
        postsThisMonth: usageMap.get(c.id.value)?.postsThisMonth ?? 0,
      })
    );
    return this.sendSuccess(ctx, views);
  }

  /**
   * @method updateChannel
   * @description PUT /channels/:channelId. Updates a channel's handle or credentials. Sent
   *   credentials replace the stored ones whole, so they must satisfy the channel credentials
   *   invariant (`{}` included: storing it would erase them) or the request is answered 400 with
   *   the invariant's message. Omitted credentials keep the stored ones.
   * @param request - The request, whose params carry the channel id and whose body carries the
   *   name and the credentials
   * @param reply - The reply that carries the updated channel, or the refusal
   */
  async updateChannel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Updating channel");

    const paramsResult = await this.validateParams<ChannelParamsType>(ctx, ChannelParams);
    if (!paramsResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const bodyResult = await this.validateBody<UpdateChannelBodyType>(ctx, UpdateChannelBody);
    if (!bodyResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const { channelId } = paramsResult.value;
    const { name, credentials } = bodyResult.value;

    if (credentials !== undefined) {
      const credentialsCheck = Channel.validateCredentials(credentials);
      if (!credentialsCheck.ok) return this.sendError(ctx, 400, credentialsCheck.error.message);
    }

    // Cross-tenant ownership gate (CWE-639).
    const existing = await this.assertCallerOwnsChannel(ctx, channelId);
    if (!existing) return;

    // Immutable-entity update pattern: reconstitute with new values, then save.
    const updated = Channel.reconstitute(existing.id, {
      projectId: existing.projectId,
      accountId: existing.accountId,
      provider: existing.provider,
      handle: name !== undefined ? name.trim() : existing.handle,
      credentials: credentials ?? existing.credentials,
      status: existing.status,
      errorCount: existing.errorCount,
      ...(existing.lastError !== undefined && { lastError: existing.lastError }),
      ...(existing.lastHealthCheck !== undefined && { lastHealthCheck: existing.lastHealthCheck }),
      createdAt: existing.createdAt,
      updatedAt: new Date(),
    });

    const saveResult = await this.channelRepo.save(updated);
    if (!saveResult.ok) {
      this.logError(ctx, "Failed to update channel", { error: saveResult.error });
      return this.sendError(ctx, 500, "Failed to update channel");
    }

    return this.sendSuccess(ctx, await this.enrichChannelView(updated));
  }

  /**
   * @method deleteChannel
   * @description DELETE /channels/:channelId. Soft-deletes a channel of the caller's account (sets
   *   deletedAt = now, data retained for audit).
   * @param request - The request, whose params carry the channel id
   * @param reply - The reply that confirms the deletion, or the refusal
   */
  async deleteChannel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Deleting channel");

    const paramsResult = await this.validateParams<ChannelParamsType>(ctx, ChannelParams);
    if (!paramsResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const { channelId } = paramsResult.value;

    // Cross-tenant ownership gate (CWE-639).
    const channel = await this.assertCallerOwnsChannel(ctx, channelId);
    if (!channel) return;

    const result = await this.channelRepo.delete(channel.id);

    if (!result.ok) {
      return result.error instanceof EntityNotFoundError
        ? this.sendError(ctx, 404, "Channel not found")
        : this.sendError(ctx, 500, "Failed to delete channel");
    }

    this.logInfo(ctx, "Channel soft-deleted", { channelId });
    return this.sendSuccess(ctx, { deleted: true });
  }

  /**
   * @method connectBluesky
   * @description POST /channels/bluesky/connect. Connects a Bluesky account using App Password
   *   authentication. Validates credentials immediately by calling AtpAgent.login(), then stores
   *   the identifier + appPassword as the channel credentials JSON so the worker can
   *   re-authenticate on each publish.
   * @param request - The request, whose body carries the project, the identifier and the App
   *   Password
   * @param reply - The reply that carries the connected channel, or the refusal
   */
  async connectBluesky(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Connecting Bluesky account");

    const bodyResult = await this.validateBody<BlueskyConnectBodyType>(ctx, BlueskyConnectBody);
    if (!bodyResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const { projectId, identifier, appPassword } = bodyResult.value;

    // Cross-tenant ownership gate (CWE-639).
    const ownedProject = await this.assertCallerOwnsProject(ctx, projectId);
    if (!ownedProject) return;

    // Validate Bluesky credentials immediately
    const client = new BlueskyClient({ identifier, appPassword });
    const loginResult = await client.login();
    if (!loginResult.ok) {
      return this.sendError(ctx, 401, "Invalid Bluesky handle or App Password");
    }

    const { handle } = loginResult.value;

    // Store channel with raw Bluesky credentials in the JSON field.
    // The domain Channel entity expects an OAuth-style accessToken; Bluesky
    // instead authenticates with identifier + appPassword, so we persist the
    // raw shape directly. CredentialResolver returns this JSON blob unchanged
    // and BlueskyAdapter validates the shape at runtime via the helper.
    try {
      const existing = await this.prismaClient.channel.findFirst({
        where: { projectId, provider: "BLUESKY", handle, deletedAt: null },
        select: { id: true },
      });

      const channelId = existing?.id ?? ChannelId.generate().value;

      const enc = this.credentialsCrypto.encrypt(
        { identifier, appPassword },
        { recordId: channelId, caller: "channelRoutes.connectBluesky" }
      );
      await this.prismaClient.channel.upsert({
        where: { id: channelId },
        create: {
          id: channelId,
          projectId,
          // Tenant scope from the ownership-verified project.
          accountId: ownedProject.accountId,
          provider: "BLUESKY",
          handle,
          providerAccountId: identifier,
          credentialsCiphertext: enc.credentialsCiphertext,
          credentialsIv: enc.credentialsIv,
          credentialsAuthTag: enc.credentialsAuthTag,
          credentialsKeyVersion: enc.credentialsKeyVersion,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        update: {
          providerAccountId: identifier,
          credentialsCiphertext: enc.credentialsCiphertext,
          credentialsIv: enc.credentialsIv,
          credentialsAuthTag: enc.credentialsAuthTag,
          credentialsKeyVersion: enc.credentialsKeyVersion,
          updatedAt: new Date(),
        },
      });

      this.logInfo(ctx, "Bluesky channel connected", { channelId, handle });
      return this.sendSuccess(ctx, { channelId, handle, provider: "BLUESKY" }, 201);
    } catch (error: unknown) {
      this.logError(ctx, "Failed to save Bluesky channel", { error });
      return this.sendError(ctx, 500, "Failed to connect Bluesky account");
    }
  }

  /**
   * @method setPrimaryChannel
   * @description PATCH /channels/:channelId/set-primary. Promotes a channel to primary for its
   *   (project, provider) pair. Atomically unmarks any sibling that was previously primary, so the
   *   partial unique index is never violated. Idempotent — re-marking a primary channel is a no-op.
   * @param request - The request, whose params carry the channel id
   * @param reply - The reply that carries the promoted channel, or the refusal
   */
  async setPrimaryChannel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Setting primary channel");

    const paramsResult = await this.validateParams<ChannelParamsType>(ctx, ChannelParams);
    if (!paramsResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const { channelId } = paramsResult.value;

    // Cross-tenant ownership gate (CWE-639).
    const owned = await this.assertCallerOwnsChannel(ctx, channelId);
    if (!owned) return;

    const result = await this.setPrimaryUseCase.execute({ channelId });

    if (!result.ok) {
      const code = result.error.code;
      if (code === USE_CASE_ERRORS.NOT_FOUND) {
        return this.sendError(ctx, 404, "Channel not found");
      }
      if (code === USE_CASE_ERRORS.VALIDATION_FAILED) {
        return this.sendError(ctx, 400, result.error.message);
      }
      this.logError(ctx, "Failed to set primary channel", { error: result.error });
      return this.sendError(ctx, 500, "Failed to set primary channel");
    }

    const findResult = await this.channelRepo.findById(ChannelId.fromStringUnsafe(channelId));
    if (!findResult.ok) {
      return this.sendError(ctx, 500, "Failed to read updated channel");
    }

    return this.sendSuccess(ctx, await this.enrichChannelView(findResult.value));
  }

  /**
   * @method hardDeleteChannel
   * @description DELETE /channels/:channelId/hard. Hard-deletes a channel and ALL cascade data
   *   permanently (irreversible). SUPER_ADMIN only. Cascades to publishLogs, analytics.
   * @param request - The request, whose params carry the channel id
   * @param reply - The reply that confirms the deletion, or the refusal
   */
  async hardDeleteChannel(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Hard deleting channel");

    const paramsResult = await this.validateParams<ChannelParamsType>(ctx, ChannelParams);
    if (!paramsResult.ok) return this.sendError(ctx, 400, "Validation failed");

    const { channelId } = paramsResult.value;

    // Admin auth binds NO tenant context, but `Channel` is tenant-guard
    // enrolled, so the guarded reads/writes inside hardDelete would throw
    // TenantContextMissingError. This is a legitimate cross-tenant admin
    // operation, so run it under the sanctioned `withSystemContext` bypass
    // (mirrors the admin MFA force-disable path).
    const result = await withSystemContext(`system:channel-hard-delete:${channelId}`, async () =>
      this.channelRepo.hardDelete(ChannelId.fromStringUnsafe(channelId))
    );

    if (!result.ok) {
      return result.error instanceof EntityNotFoundError
        ? this.sendError(ctx, 404, "Channel not found")
        : this.sendError(ctx, 500, "Failed to hard delete channel");
    }

    this.logInfo(ctx, "Channel hard-deleted", { channelId });
    return this.sendSuccess(ctx, { deleted: true });
  }
}

// ─── Plugin ──────────────────────────────────────────────────────────────────

/**
 * @description Fastify plugin registering all channel management endpoints. Resolves
 *   ChannelRepository and ProjectRepositoryPort from the DI container.
 * @param fastify - The instance the endpoints are registered on
 */
export const channelRoutes: FastifyPluginAsync = async (fastify) => {
  const container = (
    fastify as typeof fastify & { container?: { resolve: <T>(token: symbol) => T } }
  ).container;

  if (!container) {
    fastify.log.warn("DI container not available — channel routes disabled");
    return;
  }

  const channelRepo = container.resolve<ChannelRepository>(TOKENS.ChannelRepository);
  const projectRepo = container.resolve<ProjectRepositoryPort>(TOKENS.ProjectRepository);
  const prismaClient = container.resolve<PrismaClient>(TOKENS.PrismaClient);
  const setPrimaryUseCase = container.resolve<SetPrimaryChannelUseCase>(
    TOKENS.SetPrimaryChannelUseCase
  );
  const credentialsCrypto = container.resolve<ChannelCredentialsCrypto>(
    TOKENS.ChannelCredentialsCrypto
  );

  const handler = new ChannelRouteHandler(
    channelRepo,
    projectRepo,
    prismaClient,
    setPrimaryUseCase,
    credentialsCrypto
  );

  fastify.post(
    "/channels",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Channels"], summary: "Create a new channel" },
    },
    (req, reply) => handler.createChannel(req, reply)
  );
  fastify.post(
    "/channels/bluesky/connect",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Channels"], summary: "Connect a Bluesky account" },
    },
    (req, reply) => handler.connectBluesky(req, reply)
  );
  fastify.get(
    "/channels/:channelId",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Channels"], summary: "Get channel by ID" },
    },
    (req, reply) => handler.getChannel(req, reply)
  );
  fastify.get(
    "/projects/:projectId/channels",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Channels"], summary: "List channels by project" },
    },
    (req, reply) => handler.listChannelsByProject(req, reply)
  );
  fastify.put(
    "/channels/:channelId",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Channels"], summary: "Update a channel" },
    },
    (req, reply) => handler.updateChannel(req, reply)
  );
  fastify.patch(
    "/channels/:channelId/set-primary",
    {
      preHandler: [requireClientAuth],
      schema: {
        tags: ["Channels"],
        summary: "Mark a channel as the primary one for its (project, provider) pair",
      },
    },
    (req, reply) => handler.setPrimaryChannel(req, reply)
  );
  fastify.delete(
    "/channels/:channelId",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Channels"], summary: "Soft-delete a channel" },
    },
    (req, reply) => handler.deleteChannel(req, reply)
  );
  fastify.delete(
    "/channels/:channelId/hard",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.ACCOUNT_MANAGE)],
      schema: { tags: ["Channels"], summary: "Hard-delete a channel permanently" },
    },
    (req, reply) => handler.hardDeleteChannel(req, reply)
  );
};
