/**
 * @file seedChannelCredentials.ts
 * @description How the development seed encrypts the credentials of each channel it writes:
 *   through the shared kernel (`@shared/types/channelCredentialsCrypto.js`), the one cipher the
 *   API writes with and the workers read with, under the key and the version the environment
 *   gives. Every envelope is stamped with that version, so a reader that holds the same key under
 *   the same version reads it, and binds the channel's id, so it reads for that channel only. The
 *   version rule is the one the API and the workers apply to `PLATFORM_ENCRYPTION_KEY_VERSION`
 *   (`packages/shared/src/platformEncryptionKeyEnv.ts`, parsed with empty values read as absent):
 *   an integer of 1 or more, and 1 when absent. It is restated here so that the seed loads no
 *   schema library, and a test of the API holds the two to each other. The decision is a pure
 *   value, as the seed's guard is: the environment comes in as a parameter, nothing global is read
 *   or written, and the seed itself reports a refusal and ends the process. No refusal carries any
 *   part of the value it refused.
 *
 *   The module checks the version, by the rule above, and nothing else: what a key must be is the
 *   kernel's to say, in one place. It hands the key to the kernel's ring builder as the environment
 *   gives it, an absent key as the empty string. When the builder refuses the key, or any other
 *   input, the verdict is a refusal whose reason is the builder's own message, unchanged: the
 *   kernel names the variable and writes no value. The module chooses no reason for the key, maps
 *   no error and throws none, so every refusal leaves by the seed's one path: the reason on stderr
 *   and exit code 1.
 * @layer infrastructure
 */
import {
  createEncryptionKeyRing,
  encryptChannelCredentials,
  type EncryptedChannelCredentialsEnvelope,
  type EncryptionKeyRing,
} from "@shared/types/channelCredentialsCrypto.js";
import type { SeedRefused } from "./seedGuard.js";

/** The version an absent `PLATFORM_ENCRYPTION_KEY_VERSION` stands for, as in the API and the workers. */
const DEFAULT_KEY_VERSION = 1;

/** The reason a version that is not an integer of 1 or more is refused with: fixed text. */
const REFUSED_KEY_VERSION_REASON =
  "The development seed stamps channel credentials with PLATFORM_ENCRYPTION_KEY_VERSION, which must be an integer of 1 or more, or unset for the first version.";

/**
 * The reason given when the ring builder raises a value that is not an `Error`: fixed text, since
 * nothing bounds what such a value holds, and it was raised while the key was being read.
 */
const UNREADABLE_REFUSAL_REASON =
  "The development seed could not build a key ring from PLATFORM_ENCRYPTION_KEY: the cipher module raised a value that is not an Error.";

/** The variables of the environment the rule reads. */
export interface SeedChannelCredentialsEnvironment {
  readonly PLATFORM_ENCRYPTION_KEY?: string | undefined;
  readonly PLATFORM_ENCRYPTION_KEY_VERSION?: string | undefined;
}

/** Encrypts a credentials object for the channel row with the given id, which will store it. */
export type SeedChannelCredentialsEncrypter = (
  credentials: Record<string, unknown>,
  channelId: string
) => EncryptedChannelCredentialsEnvelope;

/** The seed may write channels, and encrypts their credentials with this function. */
export interface SeedChannelCredentialsAllowed {
  readonly allowed: true;
  readonly encryptChannelCredentials: SeedChannelCredentialsEncrypter;
}

/** The rule's verdict on one environment. */
export type SeedChannelCredentialsVerdict = SeedChannelCredentialsAllowed | SeedRefused;

/**
 * @description Reads the key version as the API and the workers do: absent or empty is the first
 *   version, and any other value must convert to a safe integer of 1 or more.
 * @param raw - The raw value of `PLATFORM_ENCRYPTION_KEY_VERSION`.
 * @returns The version, or undefined when the value is refused.
 */
function readKeyVersion(raw: string | undefined): number | undefined {
  const version = raw === undefined || raw === "" ? DEFAULT_KEY_VERSION : Number(raw);
  return Number.isSafeInteger(version) && version >= 1 ? version : undefined;
}

/**
 * @description Returns how the development seed encrypts channel credentials in `environment`:
 *   the function its callers use, which stamps every envelope with the active version and binds
 *   the channel's id, or a refusal. A version that is not an integer of 1 or more is refused with
 *   this module's fixed reason. Every other refusal is the kernel's: the key, an absent one as the
 *   empty string, and the version go to the kernel's ring builder, with no prior key since the seed
 *   only writes, and when the builder throws, its message, unchanged, is the reason, or a fixed
 *   text when what it raised is not an `Error` and so has no message. A refusal
 *   names the variable and holds no part of its value.
 * @param environment - The environment to read, such as `process.env`.
 * @returns `{ allowed: true, encryptChannelCredentials }`, or `{ allowed: false, reason }`; it
 *   never throws.
 */
export function evaluateSeedChannelCredentials(
  environment: SeedChannelCredentialsEnvironment
): SeedChannelCredentialsVerdict {
  const version = readKeyVersion(environment.PLATFORM_ENCRYPTION_KEY_VERSION);
  if (version === undefined) return { allowed: false, reason: REFUSED_KEY_VERSION_REASON };
  const key = environment.PLATFORM_ENCRYPTION_KEY;
  let ring: EncryptionKeyRing;
  try {
    ring = createEncryptionKeyRing({
      activeKeyBase64: key === undefined ? "" : key,
      activeVersion: version,
      priorKeys: new Map(),
    });
  } catch (error: unknown) {
    // The kernel is the one place that says what a key must be: its message is the reason.
    const reason = error instanceof Error ? error.message : UNREADABLE_REFUSAL_REASON;
    return { allowed: false, reason };
  }
  return {
    allowed: true,
    encryptChannelCredentials: (credentials, channelId) =>
      encryptChannelCredentials(credentials, { channelId }, ring),
  };
}
