/**
 * @file instants.test.ts
 * @description Pins `scripts/testing/lib/instants.mjs`, the instants the dependency window's gate
 *   and the red check read: an instant a file holds is read only when it names a calendar instant
 *   exactly as `toISOString` writes it, and an instant a flag gives only when it names a calendar
 *   instant in UTC. V8's parser rolls an out-of-range day or hour over into the next one, so only
 *   the round trip refuses such a value.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

interface Instants {
  readonly instantOf: (value: unknown) => number | null;
  readonly flagInstant: (text: string) => number | null;
}

const { instantOf, flagInstant } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/instants.mjs")
)) as Instants;

const makeInstant = (overrides: { readonly day?: string; readonly time?: string } = {}) => {
  const { day, time } = { day: "2026-12-05", time: "10:00:00", ...overrides };
  return { written: `${day}T${time}.000Z`, flag: `${day}T${time}Z` };
};

let instant = makeInstant();

beforeEach(() => {
  instant = makeInstant();
});

describe("instantOf", () => {
  it("reads an instant written as toISOString writes it, and refuses one that rolls over into another day", () => {
    const pastTheMonth = makeInstant({ day: "2026-02-30" });
    const pastTheDay = makeInstant({ time: "24:00:00" });

    const read = [instant, pastTheMonth, pastTheDay].map((value) => instantOf(value.written));

    expect(read).toStrictEqual([Date.UTC(2026, 11, 5, 10), null, null]);
  });
});

describe("flagInstant", () => {
  it("reads a calendar instant in UTC, and refuses one that rolls over into another day", () => {
    const pastTheMonth = makeInstant({ day: "2026-02-30" });

    const read = [instant, pastTheMonth].map((value) => flagInstant(value.flag));

    expect(read).toStrictEqual([Date.UTC(2026, 11, 5, 10), null]);
  });
});
