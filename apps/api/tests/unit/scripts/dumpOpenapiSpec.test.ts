/**
 * @file dumpOpenapiSpec.test.ts
 * @description The OpenAPI dump writes only to the absolute path its caller names: with none, or with a
 *              relative one, it exits 2 before it boots the API and creates no file.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const API_ROOT = resolve(import.meta.dirname, "../../..");
const SCRIPT = join(API_ROOT, "scripts/dump-openapi-spec.ts");
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

describe("dump-openapi-spec", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "dump-openapi-"));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it.each([
    ["no path", []],
    ["an empty path", [""]],
    ["a bare file name", ["openapi.json"]],
    ["a path from the current directory", ["./openapi.json"]],
    ["a path that climbs out of the current directory", ["../openapi.json"]],
  ])("exits 2 and writes nothing when it is given %s", (_case, args) => {
    const run = spawnSync(process.execPath, ["--import", TSX, SCRIPT, ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env["PATH"] ?? "", TSX_TSCONFIG_PATH: join(API_ROOT, "tsconfig.json") },
    });

    expect(run.status).toBe(2);
    expect(run.stderr).toContain("dump:openapi <absolute path>");
    expect(run.stdout).toBe("");
    expect(readdirSync(cwd)).toEqual([]);
  });
});
