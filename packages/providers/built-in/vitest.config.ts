/**
 * @file vitest.config.ts
 * @description Vitest config for @providers/built-in. Delegates to the shared workspace factory so
 *              the provider packages and the other workspace specifiers resolve to TypeScript
 *              SOURCE (not the production `dist/` `exports` target) when tests run against an
 *              unbuilt tree.
 * @layer infrastructure
 */
import { defineWorkspaceVitestConfig } from "@packages/vitest-shared";

export default defineWorkspaceVitestConfig(import.meta.dirname, {
  test: {
    environment: "node",
    globals: true,
    include: ["tests/**/*.test.ts"],
    pool: "forks",
  },
});
