/**
 * @file vitest.scripts.config.ts
 * @description Vitest configuration for the suites of the repository's own scripts and gates,
 *              tests/unit/scripts/**. They hold the machinery that judges a change, not the
 *              product, and they start processes, so they run apart from the API's unit suite:
 *              `pnpm --filter @apps/api test:scripts`, the battery's step `scripts`. A new suite
 *              in that folder is collected by the `include` glob, with no list to edit.
 *
 *              Everything but the two scope globs, the number of workers and a test's time budget is
 *              vitest.config.ts's own: the aliases, the export conditions, the reporters and the
 *              setup file. Coverage is left out, because these suites exercise files outside
 *              apps/api/src and the floors measure the API's own suite; keeping the block would let a
 *              run with `--coverage` rewrite the floors of vitest.config.ts from the wrong
 *              measurement.
 * @layer infrastructure
 */
import { defineConfig } from "vitest/config";
import { RESERVED_TIER_EXCLUDES } from "@packages/vitest-shared";
import apiConfig from "./vitest.config.js";

const { coverage: _coverage, ...shared } = apiConfig.test ?? {};

export default defineConfig({
  ...apiConfig,
  test: {
    ...shared,
    include: ["tests/unit/scripts/**/*.test.ts"],
    exclude: ["**/node_modules/**", ...RESERVED_TIER_EXCLUDES],
    // Two workers, because one suite, platformStart.test.ts, takes longer than all the others
    // together: it fills one worker while the other runs the rest. A third and a fourth worker
    // finish no sooner, and add about 0.4 GiB each (three runs of each: 286 to 289 seconds with
    // two, three and four). The API's own configuration keeps one for the memory of its coverage,
    // which these suites do not measure.
    maxWorkers: 2,
    // Vitest's five seconds are a unit test's budget. These cases start real processes and wait for
    // them, and one takes 4.8 s on an idle machine, so on a loaded one it failed for its budget and
    // not for what it holds. Each case still bounds its own waits.
    testTimeout: 30_000,
  },
});
