/**
 * @file dump-openapi-spec.ts
 * @description Boots `createApp()` in-memory, dumps `app.swagger()` to
 *   `/tmp/omnipost-openapi.json`, and exits. Run as `pnpm --filter @apps/api dump:openapi` by the
 *   ZAP job of `.github/workflows/security-testing.yml`, which scans every route of that document.
 *
 *   Lives in `apps/api/scripts/` (not the root `scripts/`) so tsx resolves
 *   the path aliases declared in `apps/api/tsconfig.json` (`@core/*`,
 *   `@adapters/*`, etc.). The boot is `lib/openApiDocument.ts`, shared with
 *   `dump-route-table.ts`.
 *
 * @layer infrastructure
 */
import { writeFileSync } from "node:fs";
import { readOpenApiDocument } from "./lib/openApiDocument.js";

const SPEC_TMP_PATH = "/tmp/omnipost-openapi.json";

async function main() {
  console.log("🔧 Booting API (createApp) to dump OpenAPI spec…");

  const spec = await readOpenApiDocument();

  writeFileSync(SPEC_TMP_PATH, JSON.stringify(spec, null, 2));
  const paths = Object.keys(spec.paths ?? {});

  console.log(`📋 OpenAPI spec dumped (${paths.length} paths) → ${SPEC_TMP_PATH}`);
  process.exit(0);
}

main().catch((err) => {
  console.error("❌ dump-openapi-spec failed:", err);
  process.exit(1);
});
