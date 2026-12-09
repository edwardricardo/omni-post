/**
 * @file openPulls.test.ts
 * @description Pins `scripts/testing/lib/open-pulls.mjs` in process, the listing of the open pull
 *   requests that the dependency window's gate and the red check share. `readOpenPulls` answers the
 *   pull requests of a listing shorter than a page, or the fixed word of why it refused the listing
 *   and the end of a sentence that says it. The runner that makes the call is the issue reminder's
 *   `createGh`, pinned by `ghRunnerOptions.test.ts`; the directory `gh` runs in is pinned by the two
 *   commands' suites, which drive them as processes with a `gh` of their own.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

interface OpenPull {
  readonly number: number;
  readonly fields: Readonly<Record<string, unknown>>;
}

type OpenPulls =
  { readonly pulls: readonly OpenPull[] } | { readonly refusal: string; readonly why: string };

interface OpenPullsModule {
  readonly readOpenPulls: (text: string) => OpenPulls;
}

const { readOpenPulls } = (await import(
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

beforeEach(() => {
  vi.restoreAllMocks();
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
