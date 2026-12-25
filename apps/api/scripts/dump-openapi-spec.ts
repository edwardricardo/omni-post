/**
 * @file dump-openapi-spec.ts
 * @description Boots `createApp()` in-memory, dumps `app.swagger()` to the file its one argument
 *   names, and exits. Run as `pnpm --filter @apps/api dump:openapi <absolute path>` by the ZAP job
 *   of `.github/workflows/security-testing.yml`, which scans every route of that document. It has no
 *   default: a fixed name in a directory every user writes to could be planted beforehand.
 *
 *   Lives in `apps/api/scripts/` (not the root `scripts/`) so tsx resolves
 *   the path aliases declared in `apps/api/tsconfig.json` (`@core/*`,
 *   `@adapters/*`, etc.). The boot is `lib/openApiDocument.ts`, shared with
 *   `dump-route-table.ts`.
 *
 * @layer infrastructure
 */
import { writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { readOpenApiDocument } from "./lib/openApiDocument.js";

async function main() {
  const [target] = process.argv.slice(2);
  if (target === undefined || !isAbsolute(target)) {
    console.error("usage: pnpm --filter @apps/api dump:openapi <absolute path>");
    process.exit(2);
  }

  console.log("🔧 Booting API (createApp) to dump OpenAPI spec…");

  const spec = await readOpenApiDocument();

  writeFileSync(target, JSON.stringify(spec, null, 2));
  const paths = Object.keys(spec.paths ?? {});

  console.log(`📋 OpenAPI spec dumped (${paths.length} paths) → ${target}`);
  process.exit(0);
}

main().catch((err) => {
  console.error("❌ dump-openapi-spec failed:", err);
  process.exit(1);
});
