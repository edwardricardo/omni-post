/**
 * @file encryptionKeys.ts
 * @description What the suites of the encryption key ask of it: whether a text holds a key in any
 *   form an object that carries its bytes is printed in, and what the cipher module says when it
 *   refuses a key.
 * @layer infrastructure
 */
import { expect } from "vitest";
import { createEncryptionKeyRing } from "@shared/types/channelCredentialsCrypto.js";

/**
 * Every spelling a key's bytes take when an object holding them is printed: base64 and hex, the
 * spaced hex of `inspect` and the byte list of `JSON.stringify`.
 */
function printedFormsOf(keyBase64: string): Readonly<Record<string, string>> {
  const bytes = Buffer.from(keyBase64, "base64");
  return {
    base64: keyBase64,
    hex: bytes.toString("hex"),
    spacedHex: Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(" "),
    byteList: bytes.join(","),
  };
}

/**
 * @description Fails when `text` holds one of the keys in any form it is printed in. The failure
 *   names the form and the key's position in the list, never the key or the text.
 * @param text - What a log, an error or a serialised object would show
 * @param keysBase64 - The keys to look for, base64-encoded
 */
export function expectNoKeyIn(text: string, keysBase64: readonly string[]): void {
  const found = keysBase64.flatMap((key, position) =>
    Object.entries(printedFormsOf(key))
      .filter(([, form]) => text.includes(form))
      .map(([name]) => `key ${position} as ${name}`)
  );
  expect(found).toEqual([]);
}

/**
 * @description What the cipher module's ring builder says when it refuses a key as the active key,
 *   taken by calling it, so a suite that compares with it holds no copy of the wording.
 * @param key - The key, base64-encoded; an absent one is given to the builder as the empty string
 * @returns The message of the refusal; the case fails when the builder accepts the key
 */
export function kernelRefusalOf(key: string | undefined): string {
  try {
    createEncryptionKeyRing({ activeKeyBase64: key ?? "", activeVersion: 1, priorKeys: new Map() });
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
  return expect.unreachable("the ring builder accepted a key this case expects it to refuse");
}
