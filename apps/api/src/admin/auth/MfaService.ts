/**
 * @file MfaService.ts
 * @description Unified, port-based multi-factor authentication service. One instance
 *              serves both admin and customer subjects: it dispatches by
 *              `MfaSubject.type` to the matching MfaUserRepositoryPort adapter and
 *              covers setup, TOTP + single-use backup-code verification, backup-code
 *              regeneration, self- and admin-force-disable, and status. Backup codes
 *              are hashed only through the canonical argon2id helper; the parameters of a
 *              TOTP are written here and passed on each call; MFA state and
 *              its audit trail are written together under the Unit of Work.
 * @layer infrastructure
 */

import crypto from "crypto";
import { generateSecret, generateURI, verifySync } from "otplib";
import QRCode from "qrcode";
import { ok, err, isErr, type Result } from "@shared/types";
import {
  MFA_SUBJECT_TYPE,
  type MfaSubject,
  type MfaUserRepositoryPort,
  type MfaVerificationPort,
  type MfaVerificationResult,
  type MfaVerifyTokenError,
} from "@ports/core";
import type { AuditLogRepository } from "@core/domain/repositories/AuditLogRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { ApiMetrics } from "../../metrics/apiMetrics.js";
import { AuditableService, auditActor, type AuditActor } from "../../services/AuditableService.js";
import { authLogger } from "../../lib/logger.js";
import { hashPassword, verifyPassword } from "../../auth/passwordHashing.js";
import { adminAuthConfig } from "./adminAuthConfig.js";

/**
 * The parameters of a TOTP: the ones RFC 6238 gives as defaults (SHA-1, steps of 30 seconds) with
 * six digits, which an authenticator app assumes when the key URI names none.
 */
const TOTP_PARAMETERS = { algorithm: "sha1", digits: 6, period: 30 } as const;

/**
 * How many steps before and after the current one a code is accepted in, by the Maintainer's
 * decision: a clock up to a minute off still signs in. RFC 6238 §5.2 recommends one step back; what
 * the second one opens is bounded by each code being accepted once.
 */
const TOTP_WINDOW = 2;

/** The length of a new seed, in bytes: the 160 bits RFC 4226 §4 R6 recommends. */
const TOTP_SEED_BYTES = 20;

/** What a TOTP looks like; anything else is a backup code or a mistake, never a TOTP. */
const TOTP_FORMAT = /^\d{6}$/;

/**
 * Backup code encoding: 8 characters of uppercase hex (`crypto.randomBytes(4)`).
 * Pinned to 8 chars because route token schemas cap at 8 and backfilled admin
 * hashes derive from 8-char codes users still hold.
 */
const BACKUP_CODE_BYTES = 4;

/**
 * Plaintext MFA setup payload returned to the caller exactly once. The plaintext
 * backup codes are never re-derivable from storage (only their hashes persist).
 */
export interface MfaSetupData {
  secret: string;
  backupCodes: string[];
  qrCodeUrl: string;
  manualEntryKey: string;
}

/**
 * The admin actor performing a force-disable — recorded in the audit trail.
 */
export interface MfaActor {
  readonly id: string;
}

type SetupError = "USER_NOT_FOUND" | "MFA_ALREADY_ENABLED" | "DATABASE_ERROR";
type VerifySetupError =
  | "USER_NOT_FOUND"
  | "INVALID_TOKEN"
  | "MFA_ALREADY_ENABLED"
  | "NO_SETUP_IN_PROGRESS"
  | "DATABASE_ERROR";
// Login-time verification result + error union are the shared port contract
// (@ports/core MfaVerificationPort): `MfaVerificationResult` + `MfaVerifyTokenError`.
type ForceDisableError = "USER_NOT_FOUND" | "DATABASE_ERROR";
type StatusError = "USER_NOT_FOUND" | "DATABASE_ERROR";

/**
 * @class MfaService
 * @description Subject-agnostic MFA orchestrator. Receives one adapter per subject
 *              type plus the audit port and (optionally) a Unit of Work and the
 *              metrics collector by constructor injection — it never imports a
 *              Prisma singleton nor constructs an adapter inline. The metrics
 *              collector carries the security-threat counter a refused backup-code
 *              claim increments; it is optional so every existing caller (and
 *              every unit harness) keeps constructing the service unchanged.
 */
export class MfaService extends AuditableService implements MfaVerificationPort {
  private readonly issuer = adminAuthConfig.mfa.issuer;
  private readonly backupCodesCount = adminAuthConfig.mfa.backupCodesCount;

  constructor(
    private readonly adminRepo: MfaUserRepositoryPort,
    private readonly customerRepo: MfaUserRepositoryPort,
    auditLog: AuditLogRepository,
    private readonly unitOfWork?: UnitOfWork,
    private readonly metrics?: ApiMetrics
  ) {
    super("MfaService", auditLog);
  }

  /**
   * @method setupMfa
   * @description Issue a TOTP secret plus a fresh set of single-use backup codes
   *              for a subject with no MFA enrolled. Hashes are persisted; the
   *              plaintext codes are returned exactly once. The TOTP key URI
   *              label is derived from the subject's own `MfaUserRecord.email`
   *              (already loaded via `findById`) — never from a caller-supplied
   *              value, since `CustomerRequestUser` carries no email field.
   * @param subject - The admin or customer subject to enroll.
   * @returns Ok(setup) with the plaintext codes, or a typed setup error.
   */
  async setupMfa(subject: MfaSubject): Promise<Result<MfaSetupData, SetupError>> {
    try {
      const repo = this.repoFor(subject);
      const found = await repo.findById(subject.id);
      if (isErr(found)) return err("USER_NOT_FOUND");
      if (found.value.mfaEnabled) return err("MFA_ALREADY_ENABLED");

      const secret = generateSecret({ length: TOTP_SEED_BYTES });
      const backupCodes = this.generateBackupCodes();
      const hashedBackupCodes = await Promise.all(backupCodes.map((code) => hashPassword(code)));

      const saved = await repo.saveEnrollment(subject.id, {
        mfaSecret: secret,
        mfaBackupCodes: hashedBackupCodes,
      });
      if (isErr(saved)) return err("USER_NOT_FOUND");

      const otpauthUrl = generateURI({
        issuer: this.issuer,
        label: found.value.email,
        secret,
      });
      const qrCodeUrl = await QRCode.toDataURL(otpauthUrl);

      await this.audit(subject, "MFA_SETUP_INITIATED", "MEDIUM", undefined, found.value.accountId);

      return ok({ secret, backupCodes, qrCodeUrl, manualEntryKey: secret });
    } catch (error: unknown) {
      authLogger.error({ err: error }, "MFA setup error");
      return err("DATABASE_ERROR");
    }
  }

  /**
   * @method verifyMfaSetup
   * @description Verify the first TOTP and flip `mfaEnabled` on. Backup codes are
   *              NOT re-issued here — they were returned once at setup.
   * @param subject - The subject completing setup.
   * @param token - A current TOTP.
   * @returns Ok with an empty backup-code list, or a typed verify-setup error.
   */
  async verifyMfaSetup(
    subject: MfaSubject,
    token: string
  ): Promise<Result<{ backupCodes: string[] }, VerifySetupError>> {
    try {
      const repo = this.repoFor(subject);
      const found = await repo.findById(subject.id);
      if (isErr(found)) return err("USER_NOT_FOUND");
      const record = found.value;
      if (record.mfaEnabled) return err("MFA_ALREADY_ENABLED");
      if (!record.mfaSecret) return err("NO_SETUP_IN_PROGRESS");

      if (!this.verifyTotp(token, record.mfaSecret)) {
        await this.audit(
          subject,
          "MFA_SETUP_FAILED",
          "MEDIUM",
          {
            reason: "INVALID_TOKEN",
          },
          record.accountId
        );
        return err("INVALID_TOKEN");
      }

      await this.runInTransaction(async () => {
        const enabled = await repo.setMfaEnabled(subject.id, true);
        if (isErr(enabled)) throw new Error("USER_NOT_FOUND");
        await this.audit(subject, "MFA_ENABLED", "HIGH", undefined, record.accountId);
      });

      // Backup codes are issued exactly once at setup; do not re-derive them.
      return ok({ backupCodes: [] });
    } catch (error: unknown) {
      authLogger.error({ err: error }, "MFA verify-setup error");
      return err("DATABASE_ERROR");
    }
  }

  /**
   * @method verifyMfaToken
   * @description Login-time verification. Tries the TOTP first; on a miss, checks
   *              each backup-code hash and, on a match, CLAIMS that code (by array
   *              index). The claim is the sole authority for whether this caller
   *              consumed the code: a refused claim rejects the verification with
   *              an invalid-token verdict and grants no session.
   * @param subject - The subject verifying.
   * @param token - A TOTP or a backup code.
   * @returns Ok({verified,usedBackupCode}) on success, or a typed verify error.
   */
  async verifyMfaToken(
    subject: MfaSubject,
    token: string
  ): Promise<Result<MfaVerificationResult, MfaVerifyTokenError>> {
    try {
      const repo = this.repoFor(subject);
      const found = await repo.findById(subject.id);
      if (isErr(found)) return err("USER_NOT_FOUND");
      const record = found.value;
      if (!record.mfaEnabled || !record.mfaSecret) return err("MFA_NOT_ENABLED");

      const acceptedStep = this.computeTotpStep(token, record.mfaSecret);
      if (acceptedStep !== null) {
        const claim = await repo.claimTotpStep(subject.id, acceptedStep);
        if (claim.ok) {
          return ok({ verified: true, usedBackupCode: false });
        }
        // A validly-formed TOTP whose step was already consumed is a replay (or
        // an older-window token that never verifies after a newer one). Reject
        // it as an invalid token — never fall through to the backup-code path —
        // and record the replay attempt as a HIGH-severity attack indicator.
        if (claim.error === "ALREADY_USED") {
          await this.audit(
            subject,
            "MFA_TOTP_REPLAY_REJECTED",
            "HIGH",
            undefined,
            record.accountId
          );
        }
        return err("INVALID_TOKEN");
      }

      const usedIndexes = new Set(Object.keys(record.mfaBackupUsedAt));
      for (let index = 0; index < record.mfaBackupCodes.length; index++) {
        // Argon2-cost optimisation, NOT the single-use control: skipping an index
        // this snapshot already shows consumed avoids up to 8 serial argon2
        // verifies (m=64MiB, t=3, p=4). The snapshot is read before that
        // hundreds-of-milliseconds window, so it is stale exactly when it would
        // matter — the adapter claim below is the authority for single-use, and
        // removing this skip changes cost and nothing else.
        if (usedIndexes.has(String(index))) continue;
        const hash = record.mfaBackupCodes[index];
        if (!hash) continue;
        if (await verifyPassword(hash, token)) {
          // The claim is the SOLE authority for whether THIS caller consumed the
          // code: at most one caller ever receives Ok for a given index, under
          // sequential replay and under every concurrent interleaving, so one
          // backup code mints at most one session.
          let markResult: Result<void, "NOT_FOUND" | "ALREADY_USED"> = err("NOT_FOUND");
          await this.runInTransaction(async () => {
            markResult = await repo.markBackupCodeUsed(subject.id, index, new Date());
            // A refused claim wrote nothing — commit the empty transaction
            // WITHOUT the audit rather than record a code this caller never
            // actually consumed. A genuine fault still throws and is mapped to
            // DATABASE_ERROR by the outer catch.
            if (isErr(markResult)) return;
            // Remaining count read back AFTER the claim, on the same connection,
            // so it reports persisted state rather than the pre-verification
            // snapshot that was already stale when the argon2 loop began. If the
            // row vanished mid-transaction the audit OMITS the count instead of
            // reporting a stale number.
            const afterClaim = await repo.findById(subject.id);
            const remaining = afterClaim.ok
              ? afterClaim.value.mfaBackupCodes.length -
                Object.keys(afterClaim.value.mfaBackupUsedAt).length
              : undefined;
            await this.audit(
              subject,
              "MFA_BACKUP_CODE_USED",
              "MEDIUM",
              { ...(remaining !== undefined && { remainingCodes: remaining }) },
              record.accountId
            );
          });
          if (markResult.ok) {
            return ok({ verified: true, usedBackupCode: true });
          }
          // The claim was refused (or the row vanished mid-flight): reject as an
          // invalid token — NEVER success, NEVER an opaque DATABASE_ERROR. The
          // alarm and the counter branch on the claim's VERDICT alone, never on
          // which interleaving or which mechanism produced it, so the staggered
          // attack raises them as loudly as a lost write does (symmetric with the
          // TOTP replay signal above).
          if (markResult.error === "ALREADY_USED") {
            await this.audit(
              subject,
              "MFA_BACKUP_CODE_REUSE_REJECTED",
              "HIGH",
              undefined,
              record.accountId
            );
            this.metrics?.metrics.securityThreats.inc({
              threat_type: "mfa_backup_code_reuse",
              endpoint: "mfa_verify",
            });
          }
          return err("INVALID_TOKEN");
        }
      }

      await this.audit(
        subject,
        "MFA_VERIFICATION_FAILED",
        "MEDIUM",
        { tokenLength: token.length },
        record.accountId
      );
      return err("INVALID_TOKEN");
    } catch (error: unknown) {
      authLogger.error({ err: error }, "MFA token verification error");
      return err("DATABASE_ERROR");
    }
  }

  /**
   * @method regenerateBackupCodes
   * @description Requires a valid current token, then replaces every backup code
   *              with a fresh hashed set (old codes stop working).
   * @param subject - The enrolled subject.
   * @param token - A valid TOTP or unused backup code.
   * @returns Ok(plaintextCodes) returned once, or a typed verify error.
   */
  async regenerateBackupCodes(
    subject: MfaSubject,
    token: string
  ): Promise<Result<string[], MfaVerifyTokenError>> {
    try {
      const verification = await this.verifyMfaToken(subject, token);
      if (isErr(verification)) return err(verification.error);

      const backupCodes = this.generateBackupCodes();
      const hashedBackupCodes = await Promise.all(backupCodes.map((code) => hashPassword(code)));
      const repo = this.repoFor(subject);
      // Read the account BEFORE the transaction so audit attribution needs no
      // in-transaction read (a transient attribution read must never roll back
      // an already-successful MFA mutation — see `audit()`).
      const found = await repo.findById(subject.id);
      if (isErr(found)) return err("USER_NOT_FOUND");

      await this.runInTransaction(async () => {
        const replaced = await repo.replaceBackupCodes(subject.id, hashedBackupCodes);
        if (isErr(replaced)) throw new Error("USER_NOT_FOUND");
        await this.audit(
          subject,
          "MFA_BACKUP_CODES_REGENERATED",
          "MEDIUM",
          undefined,
          found.value.accountId
        );
      });

      return ok(backupCodes);
    } catch (error: unknown) {
      authLogger.error({ err: error }, "Backup codes regeneration error");
      return err("DATABASE_ERROR");
    }
  }

  /**
   * @method disableMfa
   * @description Self-service disable: requires a valid current token, then clears
   *              all MFA state.
   * @param subject - The enrolled subject.
   * @param token - A valid TOTP or unused backup code.
   * @returns Ok(void) on success, or a typed verify error.
   */
  async disableMfa(subject: MfaSubject, token: string): Promise<Result<void, MfaVerifyTokenError>> {
    try {
      const verification = await this.verifyMfaToken(subject, token);
      if (isErr(verification)) return err(verification.error);
      const repo = this.repoFor(subject);
      // Read the account BEFORE the transaction so audit attribution needs no
      // in-transaction read (a transient attribution read must never roll back
      // an already-successful MFA mutation — see `audit()`).
      const found = await repo.findById(subject.id);
      if (isErr(found)) return err("USER_NOT_FOUND");

      await this.runInTransaction(async () => {
        const cleared = await repo.clearMfa(subject.id);
        if (isErr(cleared)) throw new Error("USER_NOT_FOUND");
        await this.audit(subject, "MFA_DISABLED", "HIGH", undefined, found.value.accountId);
      });

      return ok(undefined);
    } catch (error: unknown) {
      authLogger.error({ err: error }, "MFA disable error");
      return err("DATABASE_ERROR");
    }
  }

  /**
   * @method adminForceDisable
   * @description Admin emergency recovery: disable a subject's MFA without a token
   *              (invoked under admin privilege). The acting admin is the audit
   *              ACTOR (`auditActor.admin(actor.id)`) — the subject is the resource
   *              being acted on, recorded in `details.subjectId`, never as the
   *              actor. Never logs any secret material.
   * @param subject - The subject whose MFA is being force-disabled.
   * @param actor - The admin performing the action (recorded in the audit trail).
   * @returns Ok({accountId}) on success — the affected account (the customer's
   *          tenant account, or the acting admin's id for an admin subject) so a
   *          caller's own audit row can be scoped to it — or a typed error.
   */
  async adminForceDisable(
    subject: MfaSubject,
    actor: MfaActor
  ): Promise<Result<{ accountId: string }, ForceDisableError>> {
    try {
      const repo = this.repoFor(subject);
      const found = await repo.findById(subject.id);
      if (isErr(found)) return err("USER_NOT_FOUND");

      // The audit accountId is the affected account for searchability: the
      // subject's own accountId for a customer, else the acting admin's id
      // (admin convention — AdminUser is global, no real account scope).
      const accountId =
        subject.type === MFA_SUBJECT_TYPE.CUSTOMER && found.value.accountId
          ? found.value.accountId
          : actor.id;

      await this.runInTransaction(async () => {
        const cleared = await repo.clearMfa(subject.id);
        if (isErr(cleared)) throw new Error("USER_NOT_FOUND");
        await this.audit(
          subject,
          "MFA_ADMIN_FORCE_DISABLED",
          "HIGH",
          { actorId: actor.id, subjectId: subject.id },
          undefined,
          { actor: auditActor.admin(actor.id), accountId }
        );
      });

      return ok({ accountId });
    } catch (error: unknown) {
      authLogger.error({ err: error }, "Admin force-disable MFA error");
      return err("DATABASE_ERROR");
    }
  }

  /**
   * @method getMfaStatus
   * @description Report whether MFA is enabled and how many backup codes remain
   *              unused. Never returns the secret or any code value.
   * @param subject - The subject to inspect.
   * @returns Ok({enabled,backupCodesCount}) or a typed status error.
   */
  async getMfaStatus(
    subject: MfaSubject
  ): Promise<Result<{ enabled: boolean; backupCodesCount: number }, StatusError>> {
    try {
      const repo = this.repoFor(subject);
      const found = await repo.findById(subject.id);
      if (isErr(found)) return err("USER_NOT_FOUND");
      const record = found.value;
      const usedCount = Object.keys(record.mfaBackupUsedAt).length;
      const backupCodesCount = Math.max(0, record.mfaBackupCodes.length - usedCount);
      return ok({ enabled: record.mfaEnabled, backupCodesCount });
    } catch (error: unknown) {
      authLogger.error({ err: error }, "Get MFA status error");
      return err("DATABASE_ERROR");
    }
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /** Select the adapter for a subject. Two-member closed dispatch. */
  private repoFor(subject: MfaSubject): MfaUserRepositoryPort {
    return subject.type === MFA_SUBJECT_TYPE.CUSTOMER ? this.customerRepo : this.adminRepo;
  }

  /** Generate the pinned set of 8×8-hex uppercase backup codes. */
  private generateBackupCodes(): string[] {
    const codes: string[] = [];
    for (let i = 0; i < this.backupCodesCount; i++) {
      codes.push(crypto.randomBytes(BACKUP_CODE_BYTES).toString("hex").toUpperCase());
    }
    return codes;
  }

  /** Whether a token is a TOTP of the secret in an accepted step. */
  private verifyTotp(token: string, secret: string): boolean {
    return this.computeTotpStep(token, secret) !== null;
  }

  /**
   * Resolve the TOTP time step a token belongs to, or `null` when it is not six digits or
   * matches no step of the window.
   *
   * The format is read here because the library raises on another one, and a backup code, which
   * is not six digits, must reach its own check.
   *
   * Deliberately does NOT catch: what the library raises is a fault of the stored secret (not
   * base32, or shorter than the 128 bits RFC 4226 requires), never a wrong code. It propagates
   * to the caller's own try/catch (`verifyMfaToken`, `verifyMfaSetup`), which logs it and returns
   * the honest `DATABASE_ERROR`. Swallowing it into `null` would make the fault
   * indistinguishable from "the user typed a wrong code", with no operator-visible signal.
   *
   * @param token - The candidate TOTP.
   * @param secret - The subject's TOTP secret.
   * @returns The accepted step, counted from the epoch, or `null`.
   */
  private computeTotpStep(token: string, secret: string): number | null {
    if (!TOTP_FORMAT.test(token)) return null;
    const result = verifySync({
      ...TOTP_PARAMETERS,
      secret,
      token,
      epoch: Math.floor(Date.now() / 1000),
      epochTolerance: TOTP_WINDOW * TOTP_PARAMETERS.period,
    });
    return result.valid && "timeStep" in result ? result.timeStep : null;
  }

  /** Run a mutation inside the Unit of Work when one is injected. */
  private async runInTransaction(fn: () => Promise<void>): Promise<void> {
    if (this.unitOfWork) {
      await this.unitOfWork.executeInTransaction(fn);
    } else {
      await fn();
    }
  }

  /**
   * Write a SECURITY-category audit event for the subject. Details never carry
   * the TOTP secret or any backup-code value.
   *
   * Actor + account attribution is resolved in priority order:
   *   1. `actorOverride` — a caller-supplied actor DIFFERENT from the subject
   *      (used by `adminForceDisable`, where the acting admin, not the disabled
   *      subject, is the actor).
   *   2. `knownAccountId` for a CUSTOMER subject — the subject IS the actor and
   *      the caller already loaded the record, so its `accountId` is threaded in
   *      directly. This avoids a redundant, in-transaction attribution read: a
   *      transient failure of that pure-attribution read would otherwise roll
   *      back an already-successful MFA mutation.
   *   3. `resolveAuditActor(subject)` — the documented last-resort fallback for
   *      any future call site without the record at hand. Unreachable from the
   *      current live flows, which all thread `knownAccountId` for customers;
   *      admin subjects resolve here with no DB read.
   */
  private async audit(
    subject: MfaSubject,
    action: string,
    severity: "MEDIUM" | "HIGH",
    details?: Record<string, unknown>,
    knownAccountId?: string,
    actorOverride?: { actor: AuditActor; accountId: string }
  ): Promise<void> {
    const attribution =
      actorOverride ??
      (subject.type === MFA_SUBJECT_TYPE.CUSTOMER && knownAccountId !== undefined
        ? { actor: auditActor.customer(subject.id, knownAccountId), accountId: knownAccountId }
        : await this.resolveAuditActor(subject));
    await this.logSecurityEvent(attribution.actor, attribution.accountId, {
      action,
      severity,
      details: { subjectType: subject.type, ...(details ?? {}) },
    });
  }

  /**
   * Resolve the audit actor + accountId for a subject — the documented
   * last-resort attribution path for any future call site that lacks the
   * already-loaded record. Admin maps straight to `auditActor.admin` —
   * `AdminUser` is a global table, so the codebase convention (cf.
   * `authServiceCore.ts`) uses the admin's own id as the audit `accountId`.
   * Customer loads the record to read its real `accountId` and maps to
   * `auditActor.customer` so the row is attributed via `customerUserId`, never
   * `userId`.
   *
   * The live self-service flows never reach the CUSTOMER branch below: they all
   * thread the record's `accountId` into `audit()` as `knownAccountId`, so this
   * fallback read stays out of the write transaction.
   */
  private async resolveAuditActor(
    subject: MfaSubject
  ): Promise<{ actor: AuditActor; accountId: string }> {
    if (subject.type !== MFA_SUBJECT_TYPE.CUSTOMER) {
      return { actor: auditActor.admin(subject.id), accountId: subject.id };
    }
    const found = await this.customerRepo.findById(subject.id);
    // Last resort only: if the record vanished, self-scope the accountId to the
    // subject id rather than DROP the security event — a missing tenant scope
    // must never silently lose an audited MFA action. Live flows never hit this
    // (they pass knownAccountId), so this junk-scope path is unreachable there.
    const accountId = found.ok && found.value.accountId ? found.value.accountId : subject.id;
    return { actor: auditActor.customer(subject.id, accountId), accountId };
  }
}
