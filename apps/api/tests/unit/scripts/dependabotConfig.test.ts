/**
 * @file dependabotConfig.test.ts
 * @description Holds `.github/dependabot.yml` to the weekly dependency window: the `npm` and the
 *   `github-actions` entries wait seven days for a release (`cooldown.default-days`, the maturity
 *   buffer the holds gate measures), and no entry carries `reviewers`, a key the file's published
 *   schema refuses. The schema accepts a cooldown that is missing or sits under another key, so the
 *   placement is read here. The `docker` entry configures no cooldown: Dependabot opens no security
 *   update for Docker, so a cooldown there would also delay a base image that carries a fix.
 * @layer infrastructure
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const ECOSYSTEMS = ["npm", "github-actions", "docker"];
const COOLED_ECOSYSTEMS = ["npm", "github-actions"];

describe("the Dependabot configuration", () => {
  let entries: Map<string, string>;

  beforeEach(() => {
    const text = readFileSync(path.join(REPO_ROOT, ".github/dependabot.yml"), "utf8");
    entries = new Map(
      text
        .split(/^ {2}- package-ecosystem: /m)
        .slice(1)
        .map((block) => [block.slice(0, block.indexOf("\n")).replaceAll('"', ""), block])
    );
  });

  it("declares the npm, github-actions and docker entries in that order", () => {
    expect([...entries.keys()]).toEqual(ECOSYSTEMS);
  });

  it.each(COOLED_ECOSYSTEMS)("gives the %s entry a seven-day cooldown at entry level", (name) => {
    expect(entries.get(name)).toMatch(/^ {4}cooldown:\n {6}default-days: 7$/m);
  });

  it("configures no cooldown anywhere in the docker entry", () => {
    expect(entries.get("docker")).not.toMatch(/^\s*cooldown:/m);
  });

  it.each(ECOSYSTEMS)("leaves the reviewers key out of the %s entry", (name) => {
    expect(entries.get(name)).not.toMatch(/^ {4}reviewers:/m);
  });
});
