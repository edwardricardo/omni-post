/**
 * @file channelCredentialsDecryptor.unit.test.ts
 * @description The workers' key ring, built from their env the way the publish and the
 *              mention-ingest workers build it: a prior key filed under the active version
 *              must hold the active key, or the ring refuses to be built, naming the two
 *              variables and neither value.
 * @layer infrastructure
 */
import { describe, it, expect } from "vitest";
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
  it("refuses a prior key filed under the active version that differs from the active key", () => {
    const message = thrownMessage(() =>
      buildWorkerEncryptionKeyRing({
        PLATFORM_ENCRYPTION_KEY: ACTIVE_KEY,
        PLATFORM_ENCRYPTION_KEY_VERSION: 1,
        PLATFORM_ENCRYPTION_KEY_V1: CONTRADICTING_KEY,
      })
    );

    expect(message).toContain("PLATFORM_ENCRYPTION_KEY_V1");
    expect(message).toMatch(/PLATFORM_ENCRYPTION_KEY(?![_A-Z0-9])/);
    for (const key of [ACTIVE_KEY, CONTRADICTING_KEY]) {
      expect(message).not.toContain(key);
      expect(message).not.toContain(Buffer.from(key, "base64").toString("hex"));
    }
  });
});
