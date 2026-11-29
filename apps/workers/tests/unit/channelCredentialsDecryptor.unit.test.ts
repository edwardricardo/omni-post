/**
 * @file channelCredentialsDecryptor.unit.test.ts
 * @description The workers' key ring, built from their env the way the publish and the
 *              mention-ingest workers build it: a prior key filed under the active version
 *              must hold the active key, or the ring refuses to be built, naming the two
 *              variables and neither value; and each prior-key variable `_V<n>` reads the
 *              envelopes of version n, while a version no variable holds is refused.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { encryptChannelCredentials } from "@shared/types/channelCredentialsCrypto.js";
import {
  buildWorkerEncryptionKeyRing,
  createChannelCredentialsDecryptor,
} from "../../src/services/channelCredentialsDecryptor.js";

const ACTIVE_KEY = randomBytes(32).toString("base64");
const CONTRADICTING_KEY = randomBytes(32).toString("base64");
const CHANNEL_ID = "ch-rotated";

// One distinct key per version, so an envelope reads only under the key of its own version.
const KEY_V1 = randomBytes(32).toString("base64");
const KEY_V2 = randomBytes(32).toString("base64");
const KEY_V3 = randomBytes(32).toString("base64");
const KEY_V5 = randomBytes(32).toString("base64");

/**
 * The envelope of `CHANNEL_ID` written under `version` with `keyBase64`, by a ring the workers'
 * own builder makes active at that version, and whose plaintext names the version.
 */
function makeEnvelope(version: number, keyBase64: string) {
  const writer = buildWorkerEncryptionKeyRing({
    PLATFORM_ENCRYPTION_KEY: keyBase64,
    PLATFORM_ENCRYPTION_KEY_VERSION: version,
  });
  return encryptChannelCredentials({ writtenUnder: version }, { channelId: CHANNEL_ID }, writer);
}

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

  it("reads an envelope of each prior version through its own variable and refuses a version no variable holds", () => {
    const decrypt = createChannelCredentialsDecryptor(
      buildWorkerEncryptionKeyRing({
        PLATFORM_ENCRYPTION_KEY: ACTIVE_KEY,
        PLATFORM_ENCRYPTION_KEY_VERSION: 4,
        PLATFORM_ENCRYPTION_KEY_V1: KEY_V1,
        PLATFORM_ENCRYPTION_KEY_V2: KEY_V2,
        PLATFORM_ENCRYPTION_KEY_V3: KEY_V3,
      })
    );
    const written: ReadonlyArray<readonly [number, string]> = [
      [1, KEY_V1],
      [2, KEY_V2],
      [3, KEY_V3],
      [4, ACTIVE_KEY],
    ];

    const read = written.map(([version, key]) =>
      decrypt({ channelId: CHANNEL_ID, envelope: makeEnvelope(version, key) })
    );
    const refusal = thrownMessage(() =>
      decrypt({ channelId: CHANNEL_ID, envelope: makeEnvelope(5, KEY_V5) })
    );

    expect(read).toEqual([
      { writtenUnder: 1 },
      { writtenUnder: 2 },
      { writtenUnder: 3 },
      { writtenUnder: 4 },
    ]);
    expect(refusal).toBe(
      "Decryption failed: keyVersion 5 is not configured. " +
        "Set PLATFORM_ENCRYPTION_KEY_V5 to the key that wrote it."
    );
  });
});
