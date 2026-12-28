/**
 * @file seedChannelCredentials.test.ts
 * @description Pins `evaluateSeedChannelCredentials` (`infra/prisma/src/seedChannelCredentials.ts`),
 *   the pure rule the development seed runs before it writes a channel: it reads
 *   `PLATFORM_ENCRYPTION_KEY` and `PLATFORM_ENCRYPTION_KEY_VERSION` from the environment it is
 *   given and returns the function that encrypts a channel's credentials through the shared
 *   kernel, or a refusal. An envelope it writes is stamped with the active version and decrypts,
 *   with a ring built from the same two values, for the channel it was written for and for no
 *   other. A version that is not an integer of 1 or more is refused with the module's fixed text.
 *   Its version rule is the one the API and the workers apply, held here to the shared fragment's
 *   schema over a table of raw values; with no version the stamp is 1. The key is the kernel's to
 *   judge: whatever the kernel's ring builder refuses, a key that does not decode to 32 bytes or
 *   any other input, the verdict is a refusal whose reason is the builder's own message, which
 *   names the variable and carries nothing of the value. The expected message is taken by calling
 *   the builder in the case, so this suite holds no copy of the kernel's wording. The builder is a
 *   spy that runs the real builder unless a case plants another error in it. A value the builder
 *   raises that is no `Error` gives a fixed reason, which holds nothing of the key.
 * @layer infrastructure
 */

import assert from "node:assert/strict";
import { beforeEach, describe, it, vi } from "vitest";
import {
  createEncryptionKeyRing,
  decryptChannelCredentials,
  type EncryptedChannelCredentialsEnvelope,
} from "@shared/types/channelCredentialsCrypto.js";
import type * as Kernel from "@shared/types/channelCredentialsCrypto.js";
import { platformEncryptionKeyEnvFields } from "@shared/types/platformEncryptionKeyEnv.js";
import {
  evaluateSeedChannelCredentials,
  type SeedChannelCredentialsEnvironment,
} from "../../../../infra/prisma/src/seedChannelCredentials.js";
import { expectNoKeyIn, kernelRefusalOf } from "./helpers/encryptionKeys.js";

vi.mock("@shared/types/channelCredentialsCrypto.js", async (importOriginal) => {
  const kernel = await importOriginal<typeof Kernel>();
  return { ...kernel, createEncryptionKeyRing: vi.fn(kernel.createEncryptionKeyRing) };
});

/** A 32-byte key, base64-encoded, that no environment of this suite shares with a real one. */
const SEED_KEY_BASE64 = Buffer.alloc(32, 0x5a).toString("base64");

/** The credentials object every case encrypts. */
const SEED_CREDENTIALS = { token: "seed-test-token" } as const;

/** The channel every case writes an envelope for, and the one it must not decrypt for. */
const CHANNEL_ID = "seed-test-channel";
const OTHER_CHANNEL_ID = "seed-test-other-channel";

/** The reason a version that is not an integer of 1 or more is refused with. */
const VERSION_REASON =
  "The development seed stamps channel credentials with PLATFORM_ENCRYPTION_KEY_VERSION, which must be an integer of 1 or more, or unset for the first version.";

/** The `minimum` the API and the workers pass to the fragment; the version field ignores it. */
const SECRET_MIN = 32;

/** An environment with a valid key and no version, overridden field by field. */
function makeSeedEnvironment(
  overrides: Partial<SeedChannelCredentialsEnvironment> = {}
): SeedChannelCredentialsEnvironment {
  return { PLATFORM_ENCRYPTION_KEY: SEED_KEY_BASE64, ...overrides };
}

/** The environment with `PLATFORM_ENCRYPTION_KEY_VERSION` set to `raw`, or left out when absent. */
function environmentWithVersion(raw: string | undefined): SeedChannelCredentialsEnvironment {
  return raw === undefined
    ? makeSeedEnvironment()
    : makeSeedEnvironment({ PLATFORM_ENCRYPTION_KEY_VERSION: raw });
}

/** Encrypts the suite's credentials for `CHANNEL_ID` under `environment`, failing on a refusal. */
function encryptUnder(environment: SeedChannelCredentialsEnvironment): {
  readonly envelope: EncryptedChannelCredentialsEnvelope;
} {
  const verdict = evaluateSeedChannelCredentials(environment);
  if (!verdict.allowed) assert.fail(`the environment was refused: ${verdict.reason}`);
  return { envelope: verdict.encryptChannelCredentials({ ...SEED_CREDENTIALS }, CHANNEL_ID) };
}

/** A ring built from the suite's key and `version`, as a reader that holds the same values. */
function readerRing(version: number): ReturnType<typeof createEncryptionKeyRing> {
  return createEncryptionKeyRing({
    activeKeyBase64: SEED_KEY_BASE64,
    activeVersion: version,
    priorKeys: new Map(),
  });
}

/**
 * The raw value as the API and the workers hand it to the fragment's schema: both env modules
 * parse with `emptyStringAsUndefined: true` (`apps/api/src/config/env.ts`,
 * `apps/workers/src/config/env.ts`), so an empty value reaches the schema as an absent one.
 */
function asTheAppsRead(raw: string | undefined): string | undefined {
  return raw === "" ? undefined : raw;
}

describe("evaluateSeedChannelCredentials", () => {
  it("stamps version 2 when the environment gives it, and the envelope decrypts for its own channel only", () => {
    const { envelope } = encryptUnder(
      makeSeedEnvironment({ PLATFORM_ENCRYPTION_KEY_VERSION: "2" })
    );
    const ring = readerRing(2);

    const readBack = decryptChannelCredentials(envelope, { channelId: CHANNEL_ID }, ring);

    assert.deepStrictEqual(
      { stamp: envelope.credentialsKeyVersion, readBack },
      { stamp: 2, readBack: SEED_CREDENTIALS }
    );
    assert.throws(
      () => decryptChannelCredentials(envelope, { channelId: OTHER_CHANNEL_ID }, ring),
      /^Error: Decryption failed/
    );
  });

  it("refuses a key the kernel refuses with the kernel's own message, and a version below 1 or not an integer with fixed text, each naming its variable", () => {
    const shortKey = Buffer.alloc(16, 0x5a).toString("base64");
    const longKey = Buffer.alloc(33, 0x5a).toString("base64");
    const badKeys: readonly (string | undefined)[] = [undefined, "", shortKey, longKey, "%%%%"];
    const badVersions: readonly string[] = [
      "0",
      "-3",
      "2.5",
      "two",
      "Infinity",
      "9007199254740992",
    ];

    const keyVerdicts = badKeys.map((key) => {
      const environment =
        key === undefined ? {} : makeSeedEnvironment({ PLATFORM_ENCRYPTION_KEY: key });
      const verdict = evaluateSeedChannelCredentials(environment);
      const reason = verdict.allowed ? "" : verdict.reason;
      const keyBytes = key === undefined ? "" : Buffer.from(key, "base64").toString("hex");
      return {
        verdict,
        namesTheVariable: reason.includes("PLATFORM_ENCRYPTION_KEY"),
        carriesTheKey:
          (key !== undefined && key !== "" && reason.includes(key)) ||
          (keyBytes !== "" && reason.includes(keyBytes)),
      };
    });
    const versionVerdicts = badVersions.map((version) =>
      evaluateSeedChannelCredentials(
        makeSeedEnvironment({ PLATFORM_ENCRYPTION_KEY_VERSION: version })
      )
    );

    assert.deepStrictEqual(
      { keyVerdicts, versionVerdicts },
      {
        keyVerdicts: badKeys.map((key) => ({
          verdict: { allowed: false, reason: kernelRefusalOf(key) },
          namesTheVariable: true,
          carriesTheKey: false,
        })),
        versionVerdicts: badVersions.map(() => ({ allowed: false, reason: VERSION_REASON })),
      }
    );
  });

  it("gives the verdict and the number the API's and the workers' schema give, for every raw version", () => {
    const rawVersions: readonly (string | undefined)[] = [
      undefined,
      "",
      " ",
      "1",
      "2",
      "2.0",
      " 2 ",
      "+3",
      "1e3",
      "0x10",
      "0",
      "-1",
      "1.5",
      "NaN",
      "Infinity",
      "abc",
      "1_000",
      "9007199254740991",
      "9007199254740992",
    ];
    const schema = platformEncryptionKeyEnvFields(SECRET_MIN).PLATFORM_ENCRYPTION_KEY_VERSION;

    const seedReadings = rawVersions.map((raw) => {
      const verdict = evaluateSeedChannelCredentials(environmentWithVersion(raw));
      return verdict.allowed
        ? verdict.encryptChannelCredentials({ ...SEED_CREDENTIALS }, CHANNEL_ID)
            .credentialsKeyVersion
        : "refused";
    });
    const schemaReadings = rawVersions.map((raw) => {
      const parsed = schema.safeParse(asTheAppsRead(raw));
      return parsed.success ? parsed.data : "refused";
    });

    assert.deepStrictEqual(seedReadings, schemaReadings);
  });

  it("stamps version 1 when the environment gives no version", () => {
    const { envelope } = encryptUnder(makeSeedEnvironment());

    const readBack = decryptChannelCredentials(envelope, { channelId: CHANNEL_ID }, readerRing(1));

    assert.deepStrictEqual(
      { stamp: envelope.credentialsKeyVersion, readBack },
      { stamp: 1, readBack: SEED_CREDENTIALS }
    );
  });
});

/** A refusal the kernel's ring builder could raise about an input other than the key itself. */
const KERNEL_REFUSAL_OF_ANOTHER_INPUT =
  "PLATFORM_ENCRYPTION_KEY_V1 holds a key other than PLATFORM_ENCRYPTION_KEY under the same version";

describe("evaluateSeedChannelCredentials and the kernel's own refusals", () => {
  beforeEach(() => {
    vi.mocked(createEncryptionKeyRing).mockClear();
  });

  it("refuses with the kernel's own message, unchanged, when the kernel refuses a well-formed key for another reason", () => {
    vi.mocked(createEncryptionKeyRing).mockImplementationOnce(() => {
      throw new Error(KERNEL_REFUSAL_OF_ANOTHER_INPUT);
    });

    const verdict = evaluateSeedChannelCredentials(makeSeedEnvironment());

    assert.deepStrictEqual(
      { verdict, builderCalls: vi.mocked(createEncryptionKeyRing).mock.calls.length },
      { verdict: { allowed: false, reason: KERNEL_REFUSAL_OF_ANOTHER_INPUT }, builderCalls: 1 }
    );
  });

  it("refuses with a reason that names the variable and holds no part of the key when the kernel raises a value that is not an Error", () => {
    const raised: unknown = `could not read ${SEED_KEY_BASE64}`;
    vi.mocked(createEncryptionKeyRing).mockImplementationOnce(() => {
      throw raised;
    });

    const verdict = evaluateSeedChannelCredentials(makeSeedEnvironment());

    if (verdict.allowed) assert.fail("the environment was accepted");
    assert.match(verdict.reason, /\bPLATFORM_ENCRYPTION_KEY\b/);
    expectNoKeyIn(verdict.reason, [SEED_KEY_BASE64]);
  });
});
