/**
 * @file vitest.mutation.config.ts
 * @description The vitest configuration of every mutation run: the mutated package's own, rooted at
 *   that package because its `setupFiles` and globs are relative to it, without the tests the run
 *   leaves out. Stryker loads it inside its sandbox, so the package it finds beside this file is
 *   the mutated copy. `MUTATION_RUN` holds the run, as `scripts/testing/mutation.mjs` describes it
 *   (`MutationRun` in `scripts/testing/lib/mutation-run.mjs`); without it no test is collected.
 * @layer infrastructure
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { configDefaults, type ViteUserConfig, type ViteUserConfigExport } from "vitest/config";

/** The part of the run this configuration reads. */
interface MutationRun {
  readonly packageDir: string;
  readonly excludedTests: readonly string[];
}

/**
 * @description Loads the mutated package's configuration.
 * @param _env What Vite tells every configuration, which this one does not read.
 * @param text The run, as JSON; without it no test is collected.
 * @returns The package's configuration, rooted at the package.
 */
export default async function mutationConfig(
  _env: unknown,
  text: string | undefined = process.env.MUTATION_RUN
): Promise<ViteUserConfig> {
  if (text === undefined) return { test: { include: [] } };
  const run = JSON.parse(text) as MutationRun;
  const root = path.join(import.meta.dirname, run.packageDir);
  const loaded = (await import(pathToFileURL(path.join(root, "vitest.config.ts")).href)) as {
    default: ViteUserConfigExport;
  };
  const exported = await loaded.default;
  const base =
    typeof exported === "function" ? await exported({ command: "serve", mode: "test" }) : exported;
  return {
    ...base,
    root,
    // Both caches live in `node_modules` by default, and Stryker links its copy's to the tree's: the
    // mutated modules and the results of the mutants would stay there, more with every run.
    cacheDir: path.join(import.meta.dirname, ".stryker-tmp/vite"),
    test: {
      ...base.test,
      fsModuleCachePath: path.join(import.meta.dirname, ".stryker-tmp/vitest-modules"),
      reporters: [],
      exclude: [...(base.test?.exclude ?? configDefaults.exclude), ...run.excludedTests],
    },
  };
}
