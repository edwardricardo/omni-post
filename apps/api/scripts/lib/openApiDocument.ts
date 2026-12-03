/**
 * @file openApiDocument.ts
 * @description What the two dump scripts beside this folder share: the in-memory boot of
 *   `createApp()` that reads the OpenAPI document the API projects, and the path of the committed
 *   route table. `dump-openapi-spec.ts` writes the whole document; `dump-route-table.ts` writes the
 *   table, which `tests/unit/security/httpRateLimitRuleCoverage.test.ts` reads.
 *
 *   Lives in `apps/api/scripts/` so tsx resolves the path aliases declared in
 *   `apps/api/tsconfig.json`.
 * @layer infrastructure
 */
import { fileURLToPath } from "node:url";

/**
 * The committed route table, `apps/api/route-table.json`: the path templates of the OpenAPI
 * document, each once, sorted. One declaration, so the script that writes it and the suite that
 * reads it name the same file.
 */
export const ROUTE_TABLE_PATH = fileURLToPath(new URL("../../route-table.json", import.meta.url));

/**
 * @description Boots `createApp()` in memory, reads the OpenAPI document it projects and closes
 *   the app. The boot connects as the API does, so PostgreSQL and Redis must be reachable.
 * @returns The document `app.swagger()` returns once every route is registered.
 * @throws {Error} When the app returns an empty document.
 */
export async function readOpenApiDocument() {
  const { createApp } = await import("../../src/index.js");
  const app = await createApp();

  // Fastify needs ready() before swagger() reflects all registered routes.
  await app.ready();

  const spec = app.swagger();
  await app.close();

  if (!spec || typeof spec !== "object") {
    throw new Error("createApp().swagger() returned empty spec");
  }
  return spec;
}
