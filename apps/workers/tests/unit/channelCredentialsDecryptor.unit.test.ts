/**
 * @file channelCredentialsDecryptor.unit.test.ts
 * @description The workers' key ring, built from their env the way the publish and the
 *              mention-ingest workers build it: a prior key filed under the active version
 *              must hold the active key, or the ring refuses to be built, naming the two
 *              variables and neither value.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { buildWorkerEncryptionKeyRing } from "../../src/services/channelCredentialsDecryptor.js";

const ACTIVE_KEY = randomBytes(32).toString("base64");
const CONTRADICTING_KEY = randomBytes(32).toString("base64");

/** The message `act` throws; the test fails when it throws nothing. */
function thrownMessage(act: () => unknown): string {
  try {
    act();
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
  return expect.unreachable("expected the call to throw");
}

describe("buildWorkerEncryptionKeyRing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses a prior key filed under the active version that differs from the active key", () => {
    const message = thrownMessage(() =>
      buildWorkerEncryptionKeyRing({
        PLATFORM_ENCRYPTION_KEY: ACTIVE_KEY,
        PLATFORM_ENCRYPTION_KEY_VERSION: 1,
        PLATFORM_ENCRYPTION_KEY_V1: CONTRADICTING_KEY,
      })
    );

    expect(message).toBe(
      "PLATFORM_ENCRYPTION_KEY_V1 is filed under the active version 1 " +
        "and must hold the same key as PLATFORM_ENCRYPTION_KEY, or be unset"
    );
  });
});
