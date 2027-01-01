/**
 * @file complianceRoutes.ts
 * @description API endpoints for compliance management (GDPR, DSAR, breaches).
 *   Admin endpoints require authentication. Public DSAR submission does not.
 * @layer infrastructure
 */

import type { FastifyPluginAsync } from "fastify";
import { requireAdminAuth } from "../admin/auth/adminAuthMiddleware.js";
import { requirePermission } from "../auth/rbacMiddleware.js";
import { Permission } from "@core/domain/auth/Permission.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { ComplianceService } from "@core/compliance/ComplianceService.js";
import type { UpdateSecuritySettingsUseCase } from "@core/compliance/UpdateSecuritySettingsUseCase.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { resolveClientIp } from "../security/resolveClientIp.js";
import {
  updateGdprSettingsSchema,
  updateSecuritySettingsSchema,
  dsarFiltersSchema,
  submitDsarSchema,
  createBreachSchema,
  breachFiltersSchema,
  rejectDsarSchema,
  completeDsarSchema,
} from "./complianceSchemas.js";

/** What the composition root resolves for the plugin. */
export interface ComplianceRoutesOptions {
  readonly updateSecuritySettings: UpdateSecuritySettingsUseCase;
}

/**
 * @description Fastify plugin registering the compliance endpoints over the ComplianceService of the container: GDPR
 *   and security settings (read and update), the compliance score, DSAR listing, acknowledgement, completion and
 *   rejection, and breach report listing, creation and notification, all under `/admin/compliance`. Each of them runs
 *   behind admin authentication and the `AUDIT_READ` permission, but the save of the security settings, which changes
 *   how the platform is reached and asks for `SYSTEM_CONFIGURE`. `POST /compliance/dsar` is the one public route: it
 *   has no authentication pre-handler and submits a DSAR request with the caller's `request.ip`. The acting admin id is
 *   the authenticated user's id, or "system" when none is set. That save is a use case of its own, which takes
 *   the client's address as the API resolved it.
 * @param fastify - Fastify instance the routes are registered on
 * @param options - The use case that saves the security settings
 * @throws Error when the instance has no DI container
 */
export const complianceRoutes: FastifyPluginAsync<ComplianceRoutesOptions> = async (
  fastify,
  { updateSecuritySettings }
) => {
  const container = fastify.container;
  if (!container) {
    throw new Error("DI container not available");
  }
  const service = container.resolve<ComplianceService>(TOKENS.ComplianceService);

  const preHandler = [requireAdminAuth, requirePermission(Permission.AUDIT_READ)];
  const configurePreHandler = [requireAdminAuth, requirePermission(Permission.SYSTEM_CONFIGURE)];

  // ─── GDPR Settings ─────────────────────────────────────────────────────

  fastify.get(
    "/admin/compliance/settings/gdpr",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (_request, reply) => {
      const settings = await service.getGdprSettings();
      return reply.send({ ok: true, data: settings });
    }
  );

  fastify.put(
    "/admin/compliance/settings/gdpr",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const parsed = updateGdprSettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "VALIDATION_ERROR", details: parsed.error.issues });
      }
      const adminId = request.auth?.user?.id ?? "system";
      const result = await service.updateGdprSettings(parsed.data, adminId);
      if (!result.ok) {
        return reply.code(400).send({ error: result.error });
      }
      return reply.send({ ok: true, data: result.value });
    }
  );

  // ─── Security Settings ──────────────────────────────────────────────────

  fastify.get(
    "/admin/compliance/settings/security",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (_request, reply) => {
      const settings = await service.getSecuritySettings();
      return reply.send({ ok: true, data: settings });
    }
  );

  fastify.put(
    "/admin/compliance/settings/security",
    { preHandler: configurePreHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const parsed = updateSecuritySettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "VALIDATION_ERROR", details: parsed.error.issues });
      }
      const adminId = request.auth?.user?.id ?? "system";
      const result = await updateSecuritySettings.execute({
        changes: parsed.data,
        updatedBy: adminId,
        callerAddress: resolveClientIp(request),
      });
      if (!result.ok) {
        return sendProblem(request, reply, result.error, request.log);
      }
      // Nothing is read after the save: a read that failed would answer an error for a change
      // that is stored. The caller reads the settings again from their own route.
      return reply.send({ ok: true });
    }
  );

  // ─── Compliance Score ───────────────────────────────────────────────────

  fastify.get(
    "/admin/compliance/score",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (_request, reply) => {
      const scoreResult = await service.getComplianceScore();
      return reply.send({ ok: true, data: scoreResult });
    }
  );

  // ─── DSAR Requests (Admin) ──────────────────────────────────────────────

  fastify.get(
    "/admin/compliance/dsar",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const parsed = dsarFiltersSchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: "VALIDATION_ERROR", details: parsed.error.issues });
      }
      const result = await service.getDsarRequests(parsed.data);
      return reply.send({ ok: true, data: result });
    }
  );

  fastify.post(
    "/admin/compliance/dsar/:id/acknowledge",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const adminId = request.auth?.user?.id ?? "system";
      const result = await service.acknowledgeDsar(id, adminId);
      if (!result.ok) {
        return reply.code(404).send({ error: result.error });
      }
      return reply.send({ ok: true, data: result.value });
    }
  );

  fastify.post(
    "/admin/compliance/dsar/:id/complete",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = completeDsarSchema.safeParse(request.body ?? {});
      const adminId = request.auth?.user?.id ?? "system";
      const result = await service.completeDsar(
        id,
        adminId,
        parsed.success ? parsed.data.exportUrl : undefined
      );
      if (!result.ok) {
        return reply.code(404).send({ error: result.error });
      }
      return reply.send({ ok: true, data: result.value });
    }
  );

  fastify.post(
    "/admin/compliance/dsar/:id/reject",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const parsed = rejectDsarSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "VALIDATION_ERROR", details: parsed.error.issues });
      }
      const adminId = request.auth?.user?.id ?? "system";
      const result = await service.rejectDsar(id, adminId, parsed.data.reason);
      if (!result.ok) {
        return reply.code(404).send({ error: result.error });
      }
      return reply.send({ ok: true, data: result.value });
    }
  );

  // ─── Breach Reports (Admin) ─────────────────────────────────────────────

  fastify.get(
    "/admin/compliance/breaches",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const parsed = breachFiltersSchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: "VALIDATION_ERROR", details: parsed.error.issues });
      }
      const result = await service.getBreachReports(parsed.data);
      return reply.send({ ok: true, data: result });
    }
  );

  fastify.post(
    "/admin/compliance/breaches",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const parsed = createBreachSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "VALIDATION_ERROR", details: parsed.error.issues });
      }
      const adminId = request.auth?.user?.id ?? "system";
      const result = await service.createBreachReport(parsed.data, adminId);
      if (!result.ok) {
        return reply.code(500).send({ error: result.error });
      }
      return reply.send({ ok: true, data: result.value });
    }
  );

  fastify.post(
    "/admin/compliance/breaches/:id/notify",
    { preHandler, schema: { tags: ["Compliance"] } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const adminId = request.auth?.user?.id ?? "system";
      const result = await service.sendBreachNotifications(id, adminId);
      if (!result.ok) {
        return reply.code(404).send({ error: result.error });
      }
      return reply.send({ ok: true, data: result.value });
    }
  );

  // ─── Public DSAR Submission (no auth) ───────────────────────────────────

  fastify.post("/compliance/dsar", { schema: { tags: ["Compliance"] } }, async (request, reply) => {
    const parsed = submitDsarSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "VALIDATION_ERROR", details: parsed.error.issues });
    }

    const result = await service.submitDsarRequest({
      requestorEmail: parsed.data.email,
      ...(parsed.data.name !== undefined && {
        requestorName: parsed.data.name,
      }),
      type: parsed.data.type,
      ...(parsed.data.jurisdiction !== undefined && {
        jurisdiction: parsed.data.jurisdiction,
      }),
      ipAddress: request.ip,
    });

    if (!result.ok) {
      const statusMap: Record<string, number> = {
        RATE_LIMITED: 429,
        VALIDATION_ERROR: 400,
      };
      return reply.code(statusMap[result.error] ?? 500).send({ error: result.error });
    }

    return reply.code(201).send({ ok: true, data: result.value });
  });
};
