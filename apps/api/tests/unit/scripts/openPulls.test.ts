/**
 * @file openPulls.test.ts
 * @description Pins `scripts/testing/lib/open-pulls.mjs` in process, the listing of the open pull
 *   requests that the dependency window's gate and the red check share. `readOpenPulls` answers the
 *   pull requests of a listing shorter than a page, or the fixed word of why it refused the listing
 *   and the end of a sentence that says it. `ghIn` starts GitHub's CLI with the caller's directory
 *   as `gh`'s own working directory and leaves the process's working directory as it was, even when
 *   the call fails. That case names a directory that does not exist, so `gh` never starts and no
 *   call reaches GitHub; the directory `gh` runs in is pinned by the two commands' suites, which
 *   drive them as processes with a `gh` of their own.
 * @layer infrastructure
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

/** Runs `gh` with the arguments and returns its standard output; a call that fails throws. */
type Gh = (args: readonly string[]) => string;

interface OpenPull {
  readonly number: number;
  readonly fields: Readonly<Record<string, unknown>>;
}

type OpenPulls =
  { readonly pulls: readonly OpenPull[] } | { readonly refusal: string; readonly why: string };

interface OpenPullsModule {
  readonly ghIn: (directory: string) => Gh;
  readonly readOpenPulls: (text: string) => OpenPulls;
}

const { ghIn, readOpenPulls } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/open-pulls.mjs")
)) as OpenPullsModule;

/** A pull request as the red check's listing keeps it: its number and its author's login. */
interface Pull {
  readonly number: number;
  readonly author: string | null;
}

const makePull = (overrides: Partial<Pull> = {}): Pull => ({
  number: 1050,
  author: "dependabot[bot]",
  ...overrides,
});

/** What a call threw, or `undefined` when it returned. */
const thrownBy = (call: () => unknown): unknown => {
  try {
    call();
  } catch (error) {
    return error;
  }
  return undefined;
};

let scratch = "";

beforeEach(() => {
  vi.restoreAllMocks();
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "open-pulls-")));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

describe("readOpenPulls", () => {
  it("returns each pull request's number and fields given a listing shorter than a page", () => {
    const listing = [makePull(), makePull({ number: 1080, author: "a-maintainer" })];

    const read = readOpenPulls(JSON.stringify(listing));

    expect(read).toStrictEqual({
      pulls: [
        { number: 1050, fields: { number: 1050, author: "dependabot[bot]" } },
        { number: 1080, fields: { number: 1080, author: "a-maintainer" } },
      ],
    });
  });

  it.each<[string, () => string, string, string]>([
    ["not JSON", () => "<html>rate limited</html>", "not-json", "are not JSON"],
    ["no list", () => JSON.stringify(makePull()), "not-a-list", "are no list"],
    [
      "a full page",
      () =>
        JSON.stringify(
          Array.from({ length: 100 }, (_unused, index) => makePull({ number: 1001 + index }))
        ),
      "full-page",
      "fill the page of 100, so an open pull request could lie past it",
    ],
    [
      "an entry with no number",
      () => JSON.stringify([makePull(), makePull({ number: 0 })]),
      "no-number",
      "hold an entry with no number",
    ],
  ])(
    "returns the fixed word of the refusal and why, given a listing it refuses: %s",
    (_label, listing, refusal, why) => {
      const read = readOpenPulls(listing());

      expect(read).toStrictEqual({ refusal, why });
    }
  );
});

describe("ghIn", () => {
  it("leaves the process's working directory untouched when a call fails", () => {
    const before = process.cwd();
    const chdir = vi.spyOn(process, "chdir");
    const missing = path.join(scratch, "no-such-directory");

    const thrown = thrownBy(() => ghIn(missing)(["api", "repos/{owner}/{repo}/pulls"]));

    expect(chdir.mock.calls).toStrictEqual([]);
    expect(process.cwd()).toBe(before);
    expect(thrown).toMatchObject({ code: "ENOENT", syscall: "spawnSync gh", path: "gh" });
  });
});
