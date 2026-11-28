import { existsSync } from "fs";
import path from "path";
import { defineConfig } from "prisma/config";

// Load .env from project root (two levels up from infra/prisma/) so the Prisma
// CLI can read DATABASE_URL / SHADOW_DATABASE_URL when running migrate / push
// commands from a developer machine. In CI, .env is created by the workflow's
// setup step after `pnpm install`, and a variable the process already holds wins
// over the file — the real envs come from the workflow `env:` block at runtime.
// `process.loadEnvFile` throws on a missing file, hence the guard.
const envPath = path.join(__dirname, "../../.env");
if (existsSync(envPath)) process.loadEnvFile(envPath);

// IMPORTANT: do NOT use Prisma's `env()` helper here. `env()` is strict in
// Prisma 7 — it throws at module-load time if the variable isn't defined,
// which breaks `prisma generate` during `pnpm install` postinstall on a CI
// runner that hasn't populated `.env` yet. Fallback to "" keeps `generate`
// working (it doesn't need a real URL — only schema parsing). The fail-fast
// for real runtime usage lives in apps/api/src/config/env.ts (Zod schema)
// and in the Prisma CLI itself when running migrate/push without a URL.
export default defineConfig({
  schema: path.join(__dirname, "schema.prisma"),
  datasource: {
    // The CLI half of the URL split. `MIGRATE_DATABASE_URL` is the OWNER
    // channel: migrate and seed create tables, alter them, and write reference
    // rows, none of which the application's `omnipost_app` role can do once an
    // environment cuts `DATABASE_URL` over to it (it is NOSUPERUSER,
    // NOBYPASSRLS and owns nothing — ADR-0022). The fallback keeps every
    // environment that has not configured the pair working exactly as before:
    // both channels are then the same URL, which is the pre-cutover state.
    //
    // `||`, not `??`, and it is load-bearing: `.env.example` ships the key
    // PRESENT BUT EMPTY ("may be omitted while an environment has not cut
    // over"), and CI copies that file to `.env` before this config loads it. An
    // empty string is "unconfigured" here — `??` treated it as a real URL and
    // every CI migrate died with "Connection url is empty".
    url: process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL || "",
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL ?? "",
  },
  migrations: {
    // The package's own seed script, which runs the seed with the `development` condition: the
    // seed loads the shared kernel's cipher from source through that condition.
    seed: "pnpm run seed",
  },
});
