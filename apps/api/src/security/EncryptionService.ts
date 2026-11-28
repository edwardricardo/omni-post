/**
 * @file EncryptionService.ts
 * @description The API's adapter of `EncryptionPort`: AES-256-GCM encryption of
 *   every encrypted column, through the shared kernel's cipher
 *   (`@shared/types/channelCredentialsCrypto.js`), which holds the algorithm,
 *   the AAD rule and the key ring, so the workers read what the API writes
 *   with the same code. The master key (PLATFORM_ENCRYPTION_KEY) never
 *   touches the database; each value has its own IV and auth tag.
 *
 *   Keys: the constructor builds one key ring through the kernel from the
 *   typed env: the active key, stamped with PLATFORM_ENCRYPTION_KEY_VERSION
 *   (default 1) on every new value, and the prior keys
 *   PLATFORM_ENCRYPTION_KEY_V{N} that decrypt the values earlier versions
 *   wrote. The ring refuses a malformed key, and a prior key filed under the
 *   active version that is not the active key, so the API does not start with
 *   either. The rotation procedure is in `platformEncryptionKeyEnv.ts`.
 *
 *   Encryption context (KMS-canon pattern): every `encrypt()` and `decrypt()`
 *   call receives a structured `EncryptionContext { fieldName, recordId }`
 *   that serves a dual purpose:
 *   1. Bound as AAD (Additional Authenticated Data) in AES-GCM —
 *      cryptographic tamper-resistance against ciphertext substitution. A
 *      ciphertext stored as `Channel.credentials/<id>` cannot be replayed
 *      as `OidcConfiguration.clientSecret/<id>` because the auth tag is
 *      computed over the canonicalised context. Mismatch → decrypt fails.
 *   2. Logged in `AuditLog` (action `CREDENTIAL_DECRYPTED`) — ASVS V16.3.2
 *      L3 compliance. Never logs the plaintext (V16.2.5); a failure carries
 *      the kernel's message, which names versions and variables, never a key.
 *
 *   The AsyncLocalStorage `decryptAuditContext` is read at audit-emit time
 *   to enrich the event with userId / ipAddress / correlationId from the
 *   originating Fastify request.
 *
 * @layer infrastructure
 */
import { randomBytes } from "node:crypto";
import type {
  EncryptionPort,
  EncryptedValue as PortEncryptedValue,
  EncryptionContext as PortEncryptionContext,
} from "@core/domain/repositories/EncryptionPort.js";
import {
  ENCRYPTION_KEY_LENGTH,
  createEncryptionKeyRing,
  decryptWithContext,
  encryptWithContext,
  type EncryptionKeyRing,
} from "@shared/types/channelCredentialsCrypto.js";
import { env } from "../config/env.js";
import { getRequestAuditContext } from "./decryptAuditContext.js";

// Re-export the canonical types from the @core/domain port so existing callers
// that imported them from this file keep compiling.
export type EncryptedValue = PortEncryptedValue;
export type EncryptionContext = PortEncryptionContext;

/**
 * Audit emission port. Kept narrow to avoid dragging the full AuditService
 * type into the security layer — any object with this method satisfies it.
 * In practice: `AuditService.logCredentialDecrypt` matches.
 */
export interface DecryptAuditPort {
  logCredentialDecrypt(event: {
    fieldName: string;
    recordId: string;
    caller?: string;
    success: boolean;
    error?: string;
  }): Promise<void>;
}

/**
 * Optional override for tests — pass an explicit key map instead of reading
 * env. Production code constructs without args and resolves from `env`.
 */
export interface EncryptionServiceOptions {
  activeKeyBase64?: string;
  activeKeyVersion?: number;
  priorKeys?: ReadonlyMap<number, string>;
  auditPort?: DecryptAuditPort;
}

function readPriorKeysFromEnv(): Map<number, string> {
  const map = new Map<number, string>();
  if (env.PLATFORM_ENCRYPTION_KEY_V1) map.set(1, env.PLATFORM_ENCRYPTION_KEY_V1);
  if (env.PLATFORM_ENCRYPTION_KEY_V2) map.set(2, env.PLATFORM_ENCRYPTION_KEY_V2);
  if (env.PLATFORM_ENCRYPTION_KEY_V3) map.set(3, env.PLATFORM_ENCRYPTION_KEY_V3);
  return map;
}

/**
 * @class EncryptionService
 * @description Stateless AES-256-GCM encryption with key versioning + AAD
 *   binding + decrypt-time audit emission, over the kernel's cipher.
 */
export class EncryptionService implements EncryptionPort {
  private readonly ring: EncryptionKeyRing;
  private readonly auditPort: DecryptAuditPort | undefined;

  /**
   * @param options - Optional explicit key configuration (test-only). Production
   *   code constructs without args and resolves keys from `env`.
   * @throws Error when the active key is missing, when a key does not decode to
   *   32 bytes, or when a prior key filed under the active version differs from
   *   the active key; each message names variables, never a value.
   */
  constructor(options: EncryptionServiceOptions = {}) {
    const activeKeyBase64 = options.activeKeyBase64 ?? env.PLATFORM_ENCRYPTION_KEY;
    if (!activeKeyBase64) {
      throw new Error("PLATFORM_ENCRYPTION_KEY environment variable is required");
    }
    this.ring = createEncryptionKeyRing({
      activeKeyBase64,
      activeVersion: options.activeKeyVersion ?? env.PLATFORM_ENCRYPTION_KEY_VERSION,
      priorKeys: options.priorKeys ?? readPriorKeysFromEnv(),
    });
    this.auditPort = options.auditPort;
  }

  /**
   * @method encrypt
   * @description Encrypts plaintext with AES-256-GCM using a unique random IV
   *   and the caller-supplied context bound as AAD. Stamps the result with
   *   the active keyVersion so future reads can find the correct decryption
   *   key after a rotation.
   * @param plaintext - The string to encrypt.
   * @param context - Required `{ fieldName, recordId }`. Bound as AAD; same
   *   context MUST be passed at decrypt time or auth tag verification fails.
   * @returns Encrypted value with IV, auth tag, and keyVersion.
   */
  encrypt(plaintext: string, context: EncryptionContext): EncryptedValue {
    return encryptWithContext(plaintext, context, this.ring);
  }

  /**
   * @method decrypt
   * @description Decrypts an AES-256-GCM encrypted value. Looks up the key by
   *   `keyVersion`, validates the AAD against the caller-supplied context,
   *   and emits an audit event (success or failure) via the injected port.
   * @param encrypted - The encrypted value with IV, auth tag, and keyVersion.
   * @param context - Required `{ fieldName, recordId }`. Must match the
   *   context passed at encrypt time, otherwise auth tag verification fails
   *   loud (no silent recovery — that defeats the AAD binding).
   * @returns The original plaintext string.
   * @throws Error if keyVersion is unknown, AAD mismatches, or data is tampered.
   */
  decrypt(encrypted: EncryptedValue, context: EncryptionContext): string {
    try {
      const plaintext = decryptWithContext(encrypted, context, this.ring);
      this.emitAudit(context, true);
      return plaintext;
    } catch (error: unknown) {
      this.emitAudit(context, false, error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  /**
   * @method getActiveKeyVersion
   * @description The version stamped on every value this service encrypts.
   * @returns The active key version.
   */
  getActiveKeyVersion(): number {
    return this.ring.activeVersion;
  }

  /**
   * @method generateKey
   * @description Generates a new 32-byte random encryption key encoded as base64.
   *   Used only during initial setup or rotation — never called in normal operation.
   * @returns A fresh key, base64-encoded.
   */
  static generateKey(): string {
    return randomBytes(ENCRYPTION_KEY_LENGTH).toString("base64");
  }

  /**
   * Fire-and-forget audit emission — failure to log NEVER fails the decrypt.
   * Reads the request's audit context from AsyncLocalStorage when available;
   * the audit port is responsible for enriching userId/ipAddress.
   */
  private emitAudit(context: EncryptionContext, success: boolean, error?: string): void {
    if (!this.auditPort) return;
    // Touch the ALS so the port can see request-scoped fields too — port
    // reads them itself; we just ensure ALS context is alive at emit time.
    void getRequestAuditContext();
    const event = {
      fieldName: context.fieldName,
      recordId: context.recordId,
      ...(context.caller !== undefined && { caller: context.caller }),
      success,
      ...(error !== undefined && { error }),
    };
    void this.auditPort.logCredentialDecrypt(event).catch(() => {
      // Audit failures must never propagate — they're best-effort.
    });
  }
}
