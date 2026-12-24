/**
 * @file vitest.config.ts
 * @description Vitest config for @packages/egress, over the shared workspace factory: workspace
 *              specifiers resolve to TypeScript source. The suites open sockets on the loopback
 *              interface, so they run in Node and in processes of their own.
 * @layer infrastructure
 */
import { defineWorkspaceVitestConfig } from "@packages/vitest-shared";

export default defineWorkspaceVitestConfig(import.meta.dirname, {
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    pool: "forks",
  },
});
