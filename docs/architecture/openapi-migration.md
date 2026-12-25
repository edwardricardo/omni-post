# The OpenAPI Document of the API

> The open work is in the plan ([cross-cutting.md](../product/plan/cross-cutting.md)): API-TYPES-1 (every route
> declares its schemas) and API-TYPES-2 (typed clients in the portals).

## Summary

The Fastify backend (`apps/api`) emits an OpenAPI 3.0 document through `@fastify/swagger`, built from the route schemas. Two scripts boot `createApp()` in memory and dump what the document holds; they share that boot, `apps/api/scripts/lib/openApiDocument.ts`.

```
Route schema (Zod)
    ↓
fastify-type-provider-zod (jsonSchemaTransform)
    ↓
@fastify/swagger document (OpenAPI 3.0 / JSON Schema)
    ├── apps/api/scripts/dump-openapi-spec.ts  →  the file its argument names
    └── apps/api/scripts/dump-route-table.ts   →  apps/api/route-table.json
```

| Dump                                                              | Command                                                         | Read by                                                                                                                               |
| ----------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| The whole document                                                | `pnpm --filter @apps/api dump:openapi <absolute path>`          | The ZAP API scan of `.github/workflows/security-testing.yml`, which sends requests to every route the document lists                  |
| The route table: the document's path templates, each once, sorted | `pnpm generate:route-table` (runs `dump:routes`, then Prettier) | `apps/api/tests/unit/security/httpRateLimitRuleCoverage.test.ts`, which holds every HTTP rate-limit rule to a route the API registers |

The route table is committed. The test job of `.github/workflows/ci.yml` regenerates it from the booted API ("Regenerate the route table") and fails when it differs from the committed copy ("Fail when the committed route table differs from the booted API"); after a change of routes, run `pnpm generate:route-table` and commit the result.

Requires: PostgreSQL and Redis up, because `createApp()` connects on its normal path (`pnpm db:up` locally; the test job's services in CI). Both scripts run with `SCHEMA_ONLY=true`, which leaves out the saga services that hold long-lived connections, so the script can exit once the document is read. The Redis timeouts the boot may log are benign: the document is read before they matter.

Where `API_DOCS_ENABLED` is set, the running API also serves the document at `/docs/json` and `/docs/openapi.yaml` (`apps/api/src/lib/apiReference.ts`); both routes are hidden from the document, so it is the same whether it is served or not.

## Critical configuration (canon)

`fastify-type-provider-zod` v6+ requires THREE wirings — without all three, the document holds raw Zod (`{ def: ... }`) instead of JSON Schema, and every schema reads as `{[key:string]: unknown}` to a consumer of the document:

```typescript
// apps/api/src/index.ts
import {
  serializerCompiler,
  validatorCompiler,
  jsonSchemaTransform,
  ZodTypeProvider,
} from "fastify-type-provider-zod";

const typedApp = app.withTypeProvider<ZodTypeProvider>();
typedApp.setValidatorCompiler(validatorCompiler); // 1️⃣
typedApp.setSerializerCompiler(serializerCompiler); // 2️⃣

await typedApp.register(fastifySwagger.default, {
  transform: jsonSchemaTransform, // 3️⃣ — without this the document comes out wrong
  openapi: {/* ... */},
});
```

## Recipe for giving a route its Zod schemas

**Before** (a route that validates by hand and declares no schema):

```typescript
const ProjectIdParamsSchema = z.object({ projectId: z.string().uuid() });

fastify.get(
  "/projects/:projectId",
  {
    preHandler: [requireClientAuth],
    schema: { tags: ["Projects"], summary: "Get project by ID" },
  },
  async (request, reply) => {
    const validated = await this.validateRequest(ctx, { params: ProjectIdParamsSchema });
    if (!validated.ok) return this.sendError(ctx, 400, "Invalid project ID");
    // ... handler body
  }
);
```

**After** (the route declares its params and responses, so the document describes them):

```typescript
const ProjectIdParamsSchema = z.object({ projectId: z.string().uuid() });
const ProjectResponseSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  name: z.string(),
  locale: z.string(),
  createdAt: z.string(),
});

fastify.get(
  "/projects/:projectId",
  {
    preHandler: [requireClientAuth],
    schema: {
      tags: ["Projects"],
      summary: "Get project by ID",
      params: ProjectIdParamsSchema,
      response: { 200: ProjectResponseSchema, 404: ErrorResponseSchema },
    },
  },
  async (request, reply) => {
    // request.params is typed from the params schema; no more manual validateRequest
    const { projectId } = request.params;
    // ... handler body
  }
);
```

A response schema describes what leaves, so it is written over the values the body carries. `fastify-type-provider-zod` 7 encodes the answer with the schema (`safeEncode` of Zod) where version 6 parsed it, and the difference shows in two kinds of schema: one with a one-way `transform` or a `z.preprocess` raises on every answer, and one with a `default` or a `.catch()` does not fill in for a missing or invalid value, so that answer is a 500. Shape the value in the handler, or use a `z.codec`, which has both directions. A key the schema does not name is still dropped from the answer.

API-TYPES-1 holds the routes that declare no response schema yet. No portal consumes the document and no code generator reads it; API-TYPES-2 holds the typed clients.
