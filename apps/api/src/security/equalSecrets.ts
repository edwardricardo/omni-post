/**
 * @file equalSecrets.ts
 * @description The API's one comparison of a secret it holds with one a caller presents. Plain
 *              equality returns at the first character that differs, so its duration tells a caller
 *              how much of a guess was right (CWE-208); `crypto.timingSafeEqual` reads every byte
 *              (https://nodejs.org/api/crypto.html#cryptotimingsafeequala-b).
 * @layer infrastructure
 */
import { timingSafeEqual } from "node:crypto";

/**
 * @function equalSecrets
 * @description Compares two secrets in constant time. Values of different lengths are answered at
 *   once, since the runtime compares buffers of one length only: a secret compared here has a
 *   length its format makes public, a UUID's or a digest's.
 * @param held - The secret the API holds
 * @param presented - The value the caller presented
 * @returns `true` only when both are the same text
 */
export function equalSecrets(held: string, presented: string): boolean {
  const heldBytes = Buffer.from(held, "utf8");
  const presentedBytes = Buffer.from(presented, "utf8");
  return heldBytes.length === presentedBytes.length && timingSafeEqual(heldBytes, presentedBytes);
}
