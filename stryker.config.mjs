// @ts-check
/**
 * @file stryker.config.mjs
 * @description StrykerJS's one configuration, for every package. The package, the sources, the
 *   analysis and the report come from the run `scripts/testing/mutation.mjs` describes
 *   (`scripts/testing/lib/mutation-run.mjs`); a bare `stryker run` mutates nothing.
 * @layer infrastructure
 */
import { NODE_ARGUMENTS, RUN_VARIABLE, runOptions } from "./scripts/testing/lib/mutation-run.mjs";

export default {
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  // `forks`: the API crashes under `threads` with Prisma's native client. `related: false`: vitest
  // finds the tests related to a source by their static imports, so a test that reaches it by a
  // computed path would be left out and its mutants would read as covered by none.
  vitest: { configFile: "vitest.mutation.config.ts", pool: "forks", related: false },
  // Every test that kills a mutant is recorded, not the first alone: a test that kills none is
  // what the command looks for.
  disableBail: true,
  testRunnerNodeArgs: [...NODE_ARGUMENTS],
  // By default every TypeScript file of the copy gets `// @ts-nocheck`. Nothing here checks types,
  // and an API test compares a generated file byte for byte.
  disableTypeChecks: false,
  timeoutMS: 15_000,
  reporters: ["json", "clear-text", "progress"],
  clearTextReporter: {
    allowColor: false,
    logTests: false,
    reportTests: false,
    reportMutants: false,
  },
  tempDirName: ".stryker-tmp",
  cleanTempDir: "always",
  // A leading slash ties a pattern to the root: `security` alone would also leave out
  // `packages/core/domain/src/security`. `docs` is copied, because an API test reads it. No
  // environment file is copied, so no secret reaches the sandbox and no test loads one there.
  ignorePatterns: [
    ...["/openspec", "/odd", "/performance", "/security", "/.claude", ".codegraph", "**/.next"],
    ...[".env", ".env.*", "!.env.example", "!.env.*.example"],
  ],
  ...runOptions(process.env[RUN_VARIABLE]),
};
