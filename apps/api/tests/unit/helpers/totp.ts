/**
 * @file totp.ts
 * @description The code an authenticator app shows for a seed, computed from RFC 6238 and RFC 4226
 *   over node's own HMAC: SHA-1, six digits, steps of 30 seconds. It shares no code with the
 *   library the service verifies with, so a suite that signs in with it fails when that library
 *   stops reading the standard.
 * @layer infrastructure
 */
import { createHmac } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** One TOTP step, in milliseconds. */
export const TOTP_STEP_MS = 30_000;

/**
 * @function decodeBase32
 * @description Decodes an unpadded RFC 4648 base32 text.
 * @param text - The text, in upper case
 * @returns The bytes it encodes
 */
export function decodeBase32(text: string): Buffer {
  const bits = [...text]
    .map((character) => {
      const value = BASE32_ALPHABET.indexOf(character);
      if (value === -1) throw new Error(`not a base32 character: ${character}`);
      return value.toString(2).padStart(5, "0");
    })
    .join("");
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((byte) => parseInt(byte, 2)));
}

/**
 * @function totpCode
 * @description The six-digit code of a seed at an instant.
 * @param seed - The seed, base32, as the enrolment shows it
 * @param atMs - The instant, in milliseconds; now when left out
 * @returns The code
 */
export function totpCode(seed: string, atMs: number = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / TOTP_STEP_MS)));
  const digest = createHmac("sha1", decodeBase32(seed)).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 0x0f;
  const value = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, "0");
}
