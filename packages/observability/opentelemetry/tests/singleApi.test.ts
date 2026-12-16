/**
 * @file singleApi.test.ts
 * @description The whole workspace resolves one copy of `@opentelemetry/api`. The API keeps its
 *              global state per major and minor: a library that loads another copy hands its spans to
 *              a tracer nobody reads, and nothing raises. The lockfile says how many there are.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const LOCKFILE = fileURLToPath(new URL("../../../../pnpm-lock.yaml", import.meta.url));

describe("@opentelemetry/api in the workspace", () => {
  it("resolves to one version", () => {
    const versions = [
      ...readFileSync(LOCKFILE, "utf8").matchAll(/^ {2}'@opentelemetry\/api@([^'(]+)':$/gm),
    ].map(([, version]) => version);

    expect(versions).toHaveLength(1);
  });
});
