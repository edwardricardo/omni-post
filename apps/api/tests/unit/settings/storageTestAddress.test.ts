/**
 * @file storageTestAddress.test.ts
 * @description The connection test of the storage settings, whose address an administrator types:
 *   an address that is not of the public internet receives no request, and the answer is the one of
 *   any storage that cannot be reached. The guard is the real one.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AiTokenUsageReader } from "@core/domain/repositories/AiTokenUsageReader.js";
import type { AuditEmitterPort } from "@core/domain/repositories/AuditEmitterPort.js";
import type { PlatformEncryptionKeyRepository } from "@core/domain/repositories/PlatformEncryptionKeyRepository.js";
import { SettingsService } from "@core/settings/SettingsService.js";
import { guardedFetch } from "@packages/egress";
import type { PlatformCredentialPort } from "@ports/core";
import { ok } from "@shared/types";
import { openInternalListener, type InternalListener } from "../helpers/internalListener.js";

/** The service over a stored storage endpoint; the test of a connection reads nothing else. */
function makeService(endpoint: string): SettingsService {
  const credentials: Pick<PlatformCredentialPort, "getGroup"> = {
    getGroup: async () => ok({ endpoint, bucketName: "bucket-1" }),
  };
  return new SettingsService(
    credentials as PlatformCredentialPort,
    {} as PlatformEncryptionKeyRepository,
    {} as AiTokenUsageReader,
    {} as AuditEmitterPort,
    guardedFetch
  );
}

describe("the connection test of the storage settings", () => {
  let internal: InternalListener;

  beforeEach(async () => {
    internal = await openInternalListener();
  });

  afterEach(() => internal.close());

  it.each(["127.0.0.1", "localhost"])(
    "sends nothing to an internal endpoint named %s, and answers that it is unreachable",
    async (host) => {
      const tested = await makeService(`http://${host}:${internal.port}`).testConnection("STORAGE");

      expect(internal.connections()).toBe(0);
      expect(tested).toMatchObject({
        ok: true,
        value: { success: false, message: "Storage endpoint unreachable" },
      });
    }
  );
});
