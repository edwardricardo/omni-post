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
 *   The module refuses only what it checks itself: the version, by the rule above, and the key,
 *   which must decode from base64 to 32 bytes. Any error the kernel raises while it builds the ring
 *   from a key and a version that passed both checks is not a refusal of this module's: it is
 *   thrown unchanged, with the kernel's own message, which names variables and quotes no key.
 * @layer infrastructure
 */
import {
  createEncryptionKeyRing,
  encryptChannelCredentials,
  type EncryptedChannelCredentialsEnvelope,
} from "@shared/types/channelCredentialsCrypto.js";
import type { SeedRefused } from "./seedGuard.js";

/** The version an absent `PLATFORM_ENCRYPTION_KEY_VERSION` stands for, as in the API and the workers. */
const DEFAULT_KEY_VERSION = 1;

/**
 * The length `PLATFORM_ENCRYPTION_KEY` must decode to: `AEAD_AES_256_GCM` takes a key of 32
 * octets (RFC 5116, section 5.2, https://www.rfc-editor.org/rfc/rfc5116#section-5.2), the
 * cipher the kernel runs.
 */
const KEY_LENGTH_BYTES = 32;

/** The reason a key that is absent or does not decode to 32 bytes is refused with: fixed text. */
const REFUSED_KEY_REASON =
  "The development seed encrypts channel credentials and takes no default key: set PLATFORM_ENCRYPTION_KEY to 32 bytes encoded as base64.";

/** The reason a version that is not an integer of 1 or more is refused with: fixed text. */
const REFUSED_KEY_VERSION_REASON =
  "The development seed stamps channel credentials with PLATFORM_ENCRYPTION_KEY_VERSION, which must be an integer of 1 or more, or unset for the first version.";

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
 * @description Whether the raw value of `PLATFORM_ENCRYPTION_KEY` is a key: present, and decoding
 *   from base64 to exactly 32 bytes.
 * @param raw - The raw value of `PLATFORM_ENCRYPTION_KEY`.
 * @returns True when the value is a key the seed may encrypt with.
 */
function isKey(raw: string | undefined): raw is string {
  return raw !== undefined && Buffer.from(raw, "base64").length === KEY_LENGTH_BYTES;
}

/**
 * @description Returns how the development seed encrypts channel credentials in `environment`:
 *   the function its callers use, which stamps every envelope with the active version and binds
 *   the channel's id, or a refusal when the version is not an integer of 1 or more or the key is
 *   absent or does not decode to 32 bytes. A refusal names the variable and holds no part of its
 *   value. The ring is built through the kernel, with no prior key: the seed only writes, under
 *   the active version.
 * @param environment - The environment to read, such as `process.env`.
 * @returns `{ allowed: true, encryptChannelCredentials }`, or `{ allowed: false, reason }`.
 * @throws Error the kernel raises while it builds the ring from a key and a version that passed
 *   this module's checks, unchanged.
 */
export function evaluateSeedChannelCredentials(
  environment: SeedChannelCredentialsEnvironment
): SeedChannelCredentialsVerdict {
  const version = readKeyVersion(environment.PLATFORM_ENCRYPTION_KEY_VERSION);
  if (version === undefined) return { allowed: false, reason: REFUSED_KEY_VERSION_REASON };
  const key = environment.PLATFORM_ENCRYPTION_KEY;
  if (!isKey(key)) return { allowed: false, reason: REFUSED_KEY_REASON };
  const ring = createEncryptionKeyRing({
    activeKeyBase64: key,
    activeVersion: version,
    priorKeys: new Map(),
  });
  return {
    allowed: true,
    encryptChannelCredentials: (credentials, channelId) =>
      encryptChannelCredentials(credentials, { channelId }, ring),
  };
}
