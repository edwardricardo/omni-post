/**
 * @file dump-route-table.ts
 * @description Boots `createApp()` in memory and writes the committed route table,
 *   `apps/api/route-table.json`: the path templates of the OpenAPI document the API projects, each
 *   once, sorted. `tests/unit/security/httpRateLimitRuleCoverage.test.ts` holds the rate-limit
 *   rules to that table, and the route-table drift gate of `.github/workflows/ci.yml` regenerates
 *   it from the booted app and fails when it differs from the committed copy.
 *
 *   Run it as `pnpm generate:route-table` at the repository root, which runs
 *   `pnpm --filter @apps/api --fail-if-no-match dump:routes` and formats the file with Prettier,
 *   as it is committed. A filter that matches no package fails the command, so the gate never
 *   compares the committed table with itself.
 *   Precondition: PostgreSQL and Redis up (`pnpm db:up` locally; the services of the test job in
 *   CI), because the boot connects as the API does.
 * @layer infrastructure
 */
import { writeFileSync } from "node:fs";
import { readOpenApiDocument, ROUTE_TABLE_PATH } from "./lib/openApiDocument.js";

async function main(): Promise<void> {
  console.log("🔧 Booting API (createApp) to dump the route table…");

  const spec = await readOpenApiDocument();
  // Object.keys names each path template once; the default sort compares UTF-16 code units,
  // which is code point order for the ASCII a path holds.
  const routes = Object.keys(spec.paths ?? {}).sort();
  if (routes.length === 0) {
    // An empty table would read every rate-limit rule as governing no route.
    throw new Error("the OpenAPI document holds no path");
  }

  writeFileSync(ROUTE_TABLE_PATH, `${JSON.stringify(routes, null, 2)}\n`);
  console.log(`📋 Route table dumped (${routes.length} paths) → ${ROUTE_TABLE_PATH}`);
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error("❌ dump-route-table failed:", err);
  process.exit(1);
});
