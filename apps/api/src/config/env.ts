/**
 * @file env.ts
 * @description Single source of truth for environment configuration. Validates
 *              `process.env` against a Zod schema at module load time via
 *              `@t3-oss/env-core` and exports a typed `env` constant. Fails
 *              fast if any required variable is missing or malformed, with the
 *              registry's `ENV_VARIABLES_REFUSED`, which names every refused
 *              variable and never a value, and the precise per-key text as its
 *              cause.
 * @layer infrastructure
 */

// Load .env first so callers that import env.ts without an env file loaded (e.g. vitest) still
// see the variables.
// `process.loadEnvFile` (Node's own loader, stable since 21.7; the engines pin Node 26) leaves a
// variable the process already holds untouched, so `node --env-file` and CI exports win; it throws
// when the file is absent, and the images carry no env file, hence the guard.
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envFile = process.env.NODE_ENV === "test" ? ".env.test" : ".env";
const envPath = path.resolve(__dirname, "../../../..", envFile);
if (existsSync(envPath)) process.loadEnvFile(envPath);

import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";
import { PLATFORM_ERRORS, RegisteredError } from "@shared/types";
import { platformEncryptionKeyEnvFields } from "@shared/types/platformEncryptionKeyEnv.js";
import { firstMissingRingVersion, parseNameDigestKeyRing } from "../security/nameDigest/keyRing.js";
import { TRUSTED_PROXY_MODES, parseTrustedProxyRanges } from "../security/trustedProxy.js";

/**
 * Shape of issues passed to `onValidationError` by t3-env (Standard Schema V1
 * spec — t3-env's API is schema-library-agnostic, so the issue type is the
 * neutral StandardSchemaV1.Issue, not Zod's `ZodIssue`).
 */
export interface SchemaIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
}

/**
 * Minimum length for symmetric secrets. 32 bytes = 256 bits — matches HS256
 * recommendation and our `openssl rand -hex 64`/`openssl rand -base64 32` flows.
 */
const SECRET_MIN = 32;

/**
 * Strict URL validator that also accepts postgres:// / postgresql:// / redis://
 * schemes (z.string().url() does too, since it delegates to URL).
 */
const urlString = z.string().url();

/**
 * The schemes a public origin may have: the two of the URL Standard's special schemes a browser
 * loads a page from. `ws`, `wss` and `ftp` have origins as well, and nothing sends a browser to one.
 */
const PUBLIC_ORIGIN_SCHEMES: ReadonlySet<string> = new Set(["http:", "https:"]);

/**
 * A public origin: the start of every link, redirect and callback URL the API builds on one of its
 * public addresses, each reader appending a path that starts with `/`. The value must be the
 * serialization of its own origin, as the URL Standard defines an origin
 * (https://url.spec.whatwg.org/#concept-url-origin) and the `URL.origin` getter returns it
 * (https://url.spec.whatwg.org/#dom-url-origin; RFC 6454 §4 and §6.2): a scheme, a host, and a port
 * only when it is not the scheme's default. Credentials, a path (a lone `/` included), a query or a
 * fragment, even an empty one, capitals the parser would lower, a host name in other characters
 * than ASCII (the serialization writes it in punycode, https://url.spec.whatwg.org/#concept-domain-to-ascii),
 * surrounding whitespace the parser would strip, and a default port written out are all refused,
 * so whatever a reader appends lands on that origin's own path. The refusal names the rule and
 * never the value.
 */
const publicOrigin = z.string().superRefine((raw, ctx) => {
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (url === undefined || !PUBLIC_ORIGIN_SCHEMES.has(url.protocol) || url.origin !== raw) {
    ctx.addIssue({
      code: "custom",
      message:
        "must be an http or https origin written as the origin serializes: the scheme in " +
        "lowercase, the host in lowercase ASCII (a name with other characters in its punycode " +
        "form) and a port that is not the scheme's default, with no credentials, path, query, " +
        "fragment or trailing slash, and no surrounding whitespace",
    });
  }
});

/**
 * Boolean coerced from "true"/"false"/"1"/"0". Defaults handled per-field via
 * `.default()` rather than here so each toggle's default is locally visible.
 */
const boolFromString = z
  .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
  .transform((v) => v === "true" || v === "1");

/**
 * Port: numeric string in [1, 65535]. Coerced because env vars are always strings.
 */
const portNumber = z.coerce.number().int().min(1).max(65535);

/**
 * The full `server` schema map for the apps/api environment. Extracted as a
 * named constant (rather than inlined into `createEnv`) so a single source of
 * truth backs both the module-level `env` AND the env fail-fast smoke test:
 * the test drives `parseApiEnv` against this exact schema, so any drift (e.g.
 * relaxing `REDIS_URL` back to `.optional()`) is caught by the guard instead
 * of silently passing a parallel copy. See `parseApiEnv` below.
 */
const serverSchema = {
  // ── Core ────────────────────────────────────────────────────────────
  NODE_ENV: z.enum(["development", "production", "test", "staging"]).default("development"),
  PORT: portNumber.default(3000),
  HOST: z.string().default("0.0.0.0"),

  // ── Database (REQUIRED — boot fails without these) ──────────────────
  // DATABASE_URL is the APPLICATION's channel. Once an environment cuts over,
  // it names the non-bypassing `omnipost_app` role, so every statement the app
  // issues is subject to the `tenant_isolation` row-level policies.
  DATABASE_URL: urlString,
  // The empty database `prisma migrate dev` diffs a migration against. The API never connects to
  // it and `prisma migrate deploy` does not use it; `infra/prisma/prisma.config.ts` reads it.
  SHADOW_DATABASE_URL: urlString.optional(),
  // The MIGRATE/OWNER channel, and the other half of that pair. Optional
  // because an environment that has not cut over yet has only one URL, and
  // `infra/prisma/prisma.config.ts` falls back to DATABASE_URL when it is
  // absent. It is declared here — rather than read ambiently off process.env —
  // so the two channels are schema-visible together: an operator reading this
  // block can see that the app and the migrations connect as different roles,
  // which is the whole enforcement posture (ADR-0022).
  MIGRATE_DATABASE_URL: urlString.optional(),

  // ── Redis (REQUIRED — boot fails without it) ────────────────────────
  // REDIS_URL is the canonical input. The legacy REDIS_HOST/PORT/PASSWORD
  // trio is kept for compat (workers / docker-compose deploys may build a
  // URL from them via getRedisUrl), but it is no longer a fallback for
  // apps/api: REDIS_URL must be present or the app refuses to boot
  // (CWE-798 — no insecure localhost default).
  REDIS_URL: urlString,
  REDIS_HOST: z.string().optional(),
  REDIS_PORT: portNumber.optional(),
  REDIS_PASSWORD: z.string().optional(),

  // ── Auth secrets (REQUIRED — CWE-798 zero tolerance) ────────────────
  JWT_ACCESS_SECRET: z.string().min(SECRET_MIN),
  JWT_REFRESH_SECRET: z.string().min(SECRET_MIN),
  CUSTOMER_JWT_SECRET: z.string().min(SECRET_MIN),
  ADMIN_JWT_ACCESS_SECRET: z.string().min(SECRET_MIN),
  ADMIN_JWT_REFRESH_SECRET: z.string().min(SECRET_MIN),
  COOKIE_SECRET: z.string().min(SECRET_MIN),

  // ── Cryptography (REQUIRED — encryption is core, not opt-in) ────────
  // PLATFORM_ENCRYPTION_KEY, its active version and the prior-version keys of a
  // rotation window: one fragment, spread by the workers' env as well, so the
  // process that stamps a key version and the one that resolves it read the
  // same variables. The rotation procedure lives in the fragment's JSDoc.
  ...platformEncryptionKeyEnvFields(SECRET_MIN),

  // The HMAC key ring that degrades a tombstone's plaintext `name` into a
  // keyed digest once its retention window closes. REQUIRED with no default:
  // a fallback here would mint digests under a key nobody chose, and unlike a
  // ciphertext a digest can never be re-computed — the plaintext it described
  // is deliberately gone by then (CWE-798, SECURITY_CANON §Secrets).
  //
  // Shape: one JSON object, `{"1":"<64 lowercase hex>"}`, one entry per
  // generation. It is NOT the KEK `_V1.._V3` slot pattern, because those slots
  // exist to be DRAINED by a re-wrap and then dropped, while a digest
  // generation can never be drained: every row pinned to it needs its key
  // forever. So the ring is append-only and an entry is never deleted — a
  // constraint the contiguity rule in `createFinalSchema` below enforces.
  //
  // `PLATFORM_ENCRYPTION_KEY` is deliberately NOT reused: that key wraps
  // secrets under one threat model and rotates by re-wrapping; this one
  // authenticates names under another and rotates by appending. Sharing them
  // would couple two rotations that must stay independent.
  DELETION_NAME_DIGEST_KEY_RING: z.string().superRefine((raw, ctx) => {
    const parsed = parseNameDigestKeyRing(raw);
    if (!parsed.ok) {
      ctx.addIssue({ code: "custom", message: parsed.reason });
    }
  }),

  // Which generation NEW digests are computed under. A pointer, not a secret:
  // it is not catalogued, and it says nothing about key material. Existing rows
  // keep their own pin and are verified under it regardless of this value —
  // which is what makes rotation append-and-bump rather than a migration.
  DELETION_NAME_DIGEST_ACTIVE_VERSION: z.coerce.number().int().min(1).default(1),

  // ── Public addresses (REQUIRED — boot fails without these) ──────────
  // The links, redirects and callback URLs the API builds toward the client portal, a webhook
  // sender and an identity provider start with one of these, so none has a default: a fallback
  // would send a reset link, a payment gateway's return or a single sign-on callback to a host no
  // operator chose. Each is an http or https origin and nothing more (`publicOrigin`).
  // The client portal: reset, referral and e-mail links, billing return URLs, and the redirect
  // that ends a provider connection.
  CLIENT_URL: publicOrigin,
  // The API itself, for every caller that comes back to it: the OIDC `redirect_uri` and the SAML
  // ACS URL an identity provider calls, and the URL a webhook subscription names. One address, one
  // name, so no callback can start on a host the others do not.
  API_BASE_URL: publicOrigin,

  // ── Media ───────────────────────────────────────────────────────────
  ALLOWED_MEDIA_HOSTS: z.string().optional(),

  // ── Logging ─────────────────────────────────────────────────────────
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  LOG_CACHE_OPS: boolFromString.optional(),

  // ── Telemetry ───────────────────────────────────────────────────────
  TRACING_ENABLED: boolFromString.default(false),
  METRICS_PORT: portNumber.optional(),

  // ── Cache ───────────────────────────────────────────────────────────
  MATERIALIZED_VIEW_REFRESH_INTERVAL: z.coerce.number().int().positive().optional(),

  // ── Storage (CONDITIONAL on STORAGE_PROVIDER) ───────────────────────
  STORAGE_PROVIDER: z.enum(["s3", "local", "do-spaces"]).default("local"),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  // Custom S3 endpoint for S3-compatible backends (MinIO, LocalStack).
  // When set, the adapter switches to path-style addressing. Omit for AWS S3.
  S3_ENDPOINT: z.string().optional(),
  DO_SPACES_BUCKET: z.string().optional(),
  DO_SPACES_REGION: z.string().optional(),
  DO_SPACES_KEY: z.string().optional(),
  DO_SPACES_SECRET: z.string().optional(),
  // The Spaces adapter prepends `https://`, so anything but a bare host (a scheme, a path,
  // stray whitespace, a DNS label that starts or ends with a hyphen, which RFC 1035 forbids)
  // would build a malformed URL and fail only on the first storage request; refuse it at boot.
  DO_SPACES_ENDPOINT: z
    .string()
    .regex(
      /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?::\d{1,5})?$/,
      {
        message:
          "DO_SPACES_ENDPOINT must be a bare host (no scheme, path or whitespace), e.g. fra1.digitaloceanspaces.com",
      }
    )
    .optional(),

  // ── Payment (CONDITIONAL on PAYMENT_PROVIDER) ───────────────────────
  PAYMENT_PROVIDER: z.enum(["stripe", "paddle", "none"]).default("none"),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  PADDLE_API_KEY: z.string().optional(),
  PADDLE_WEBHOOK_SECRET: z.string().optional(),
  PADDLE_SANDBOX: boolFromString.optional(),

  // ── AI providers (CONDITIONAL — features auto-disable if missing) ───
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().optional(),
  OPENAI_EMBEDDINGS_MODEL: z.string().default("text-embedding-3-small"),
  PERPLEXITY_API_KEY: z.string().optional(),
  PERPLEXITY_MODEL: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional(),
  GEMINI_EMBEDDINGS_MODEL: z.string().default("gemini-embedding-001"),
  EMBEDDINGS_DIMENSIONS: z.coerce.number().int().positive().default(768),
  EMBEDDINGS_PROVIDER_PREFERENCE: z.string().default("openai,gemini"),
  // Per-provider outbound request budget for the AI orchestrator token
  // bucket (capacity = permits, refilled over one minute).
  AI_PROVIDER_REQUESTS_PER_MIN: z.coerce.number().int().positive().default(60),

  // ── Email (Resend) ──────────────────────────────────────────────────
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_ADDRESS: z.string().optional(),

  // ── Analytics (GA4) ─────────────────────────────────────────────────
  GA4_MEASUREMENT_ID: z.string().optional(),
  GA4_API_SECRET: z.string().optional(),
  GA4_ENDPOINT: urlString.optional(),

  // ── Provider OAuth — Facebook ───────────────────────────────────────
  FACEBOOK_CLIENT_ID: z.string().optional(),
  FACEBOOK_CLIENT_SECRET: z.string().optional(),
  FACEBOOK_REDIRECT_URI: urlString.optional(),

  // ── Provider OAuth — Instagram ──────────────────────────────────────
  INSTAGRAM_CLIENT_ID: z.string().optional(),
  INSTAGRAM_CLIENT_SECRET: z.string().optional(),
  INSTAGRAM_REDIRECT_URI: urlString.optional(),

  // ── Provider OAuth — X (Twitter) ────────────────────────────────────
  X_CLIENT_ID: z.string().optional(),
  X_CLIENT_SECRET: z.string().optional(),
  X_REDIRECT_URI: urlString.optional(),

  // ── Provider OAuth — LinkedIn ───────────────────────────────────────
  LINKEDIN_CLIENT_ID: z.string().optional(),
  LINKEDIN_CLIENT_SECRET: z.string().optional(),
  LINKEDIN_REDIRECT_URI: urlString.optional(),

  // ── Provider OAuth — TikTok ─────────────────────────────────────────
  TIKTOK_CLIENT_ID: z.string().optional(),
  TIKTOK_CLIENT_SECRET: z.string().optional(),
  TIKTOK_REDIRECT_URI: urlString.optional(),

  // ── Provider OAuth — YouTube ────────────────────────────────────────
  YOUTUBE_CLIENT_ID: z.string().optional(),
  YOUTUBE_CLIENT_SECRET: z.string().optional(),
  YOUTUBE_REDIRECT_URI: urlString.optional(),

  // ── Provider OAuth — Pinterest ──────────────────────────────────────
  PINTEREST_CLIENT_ID: z.string().optional(),
  PINTEREST_CLIENT_SECRET: z.string().optional(),
  PINTEREST_REDIRECT_URI: urlString.optional(),

  // ── Provider OAuth — Snapchat ───────────────────────────────────────
  SNAPCHAT_CLIENT_ID: z.string().optional(),
  SNAPCHAT_CLIENT_SECRET: z.string().optional(),
  SNAPCHAT_REDIRECT_URI: urlString.optional(),

  // ── CRM — HubSpot ───────────────────────────────────────────────────
  HUBSPOT_CLIENT_ID: z.string().optional(),
  HUBSPOT_REDIRECT_URI: urlString.optional(),

  // ── CRM — Salesforce ────────────────────────────────────────────────
  SALESFORCE_CLIENT_ID: z.string().optional(),
  SALESFORCE_REDIRECT_URI: urlString.optional(),
  SALESFORCE_SANDBOX: boolFromString.optional(),

  // ── System tools (with sensible defaults) ───────────────────────────
  FFMPEG_PATH: z.string().default("ffmpeg"),
  FFPROBE_PATH: z.string().default("ffprobe"),
  THUMBNAIL_TEMP_DIR: z.string().default("/tmp/claude/thumbnails"),
  VIDEO_TEMP_DIR: z.string().default("/tmp/claude/video"),

  // ── Feature flags ───────────────────────────────────────────────────
  ENABLE_RATE_LIMITING: boolFromString.default(true),
  // Serves the OpenAPI document (`/docs/json`, `/docs/openapi.yaml`). The
  // document maps every route, parameter and schema of the API, so it is off
  // unless a deployment opts in; see `registerApiReference` in
  // `lib/apiReference.ts`.
  API_DOCS_ENABLED: boolFromString.default(false),
  // Headless schema-only boot for OpenAPI dump tooling. When true,
  // createApp() skips the saga/EventService background block (Redis
  // pub/sub subscriber, recovery checker) so the dump script can extract
  // the full route schema without long-lived connections hanging the loop.
  SCHEMA_ONLY: boolFromString.default(false),

  // ── SSE per-account cap (DoS protection) ────────────────────────────
  // Max concurrent SSE connections per account per process. Authenticated
  // DoS surface: a user can open N streams; each allocates a subscription +
  // per-connection heartbeat. Default 10 covers typical multi-tab/multi-device
  // usage with headroom; raise for ops-heavy accounts after capacity review.
  MAX_STREAMS_PER_ACCOUNT: z.coerce.number().int().min(1).max(100).default(10),

  // ── Saga wait-step poll cadence ─────────────────────────────────────
  // How long a saga step that has NOT FINISHED waits before the engine asks it
  // again, in milliseconds. It is a POLL cadence for work happening elsewhere
  // (publish jobs on the queue), never an error backoff: a waiting step spends
  // no retry budget, so nothing about it grows with a retry count. Worker
  // completion events remain the primary advance; this bounds how long a LOST
  // event can stall a saga, and it is therefore also the tail a publish pays
  // when its completion event races the queue's own state update. Default
  // 30 000 — at the retry policy's 5 s a waiting step would be re-entered up to
  // 360 times per saga across the 30-minute horizon; at 30 s the worst case is
  // 60. Lower it where publish jobs are fast and the queue is cheap to read.
  SAGA_WAIT_POLL_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),

  // ── Trusted proxy model (rate-limit / IP-allowlist keying) ─────────────
  // Which peer this app believes when it claims to forward on someone's behalf.
  // `socket-only` (fail-closed default) ignores every forwarding header and keys
  // on the socket peer: always spoof-safe, but behind a proxy every caller
  // shares one bucket (availability risk, never a bypass). `trusted-ranges`
  // keys on the address a TRUSTED proxy vouched for, where "trusted" is the
  // TRUSTED_PROXY_RANGES allowlist matched against the IMMEDIATE PEER.
  //
  // There is deliberately no hop-count model: fastify >= 5.12.1 makes numeric
  // `trustProxy` fail closed ("Hop-count-only trust cannot validate the
  // immediate peer" — GHSA-3m5p-2c4r-xxw2). See ADR-0021 and SECURITY_CANON.md
  // §Rate Limiting for the topology invariant that both models depend on.
  TRUSTED_PROXY_MODE: z.enum(TRUSTED_PROXY_MODES).default("socket-only"),

  // Comma-separated IP / CIDR / preset entries (`loopback`, `linklocal`,
  // `uniquelocal`) identifying the reverse proxies in front of this app —
  // REQUIRED by, and only meaningful under, TRUSTED_PROXY_MODE=trusted-ranges.
  // The pair is cross-validated below; an inconsistent pair refuses to boot.
  // List ONLY real proxy addresses: every address in here may assert any
  // client identity in X-Forwarded-For, so a broad tenant subnet here hands
  // that power to everything inside it.
  TRUSTED_PROXY_RANGES: z.string().optional(),

  // NOTE: the removed TRUSTED_PROXY_HOP_COUNT is deliberately NOT declared here, and neither
  // are the retired address names or the retired secrets. Each is rejected from the raw runtime
  // env in `createFinalSchema` below (`REMOVED_VARIABLES`), so it stays out of the validated
  // env's type while still refusing to boot when an operator leaves it set (see the tripwire
  // there for why silence is unsafe).

  // ── DeletionRecord plaintext retention window ───────────────────────
  // How long a tombstone keeps the deleted entity's `name` in PLAINTEXT, in
  // years, counted from the moment of the hard delete (`clientUntil`). After it
  // the degradation job replaces the plaintext with an HMAC digest; the
  // tombstone survives forever, the readable PII does not.
  //
  // The `.min(1)` is NOT a tuning knob, it is the FLOOR of the retention
  // invariant, and it is enforced on three layers because a floor only one layer
  // knows about is a comment: this schema (the app refuses to BOOT below it —
  // no fallback, no clamp-and-warn, per SECURITY_CANON §Secrets and
  // Environment), a clamp applied where `retainUntil` is computed, and the
  // `DeletionRecord_retainUntil_floor` CHECK constraint that catches a
  // manual INSERT or any future write path that forgets the clamp. Dropping
  // `.min(1)` here silently disarms only the outermost layer, which is exactly
  // why the other two exist.
  //
  // `.max(7)` is the opposite kind of bound: policy, not invariant. Seven years
  // is the longest window the lawful basis on the row is written to justify, so
  // a larger value would keep PII past its own justification. Widening it is a
  // compliance decision, lowering the floor is not available.
  DELETION_RECORD_RETENTION_YEARS: z.coerce.number().int().min(1).max(7).default(7),
} as const;

/** The segments of an issue's path as text; a segment may be a key object of Standard Schema. */
function pathSegments(issue: SchemaIssue): string[] {
  return (issue.path ?? []).map((seg) =>
    typeof seg === "object" && "key" in seg ? String(seg.key) : String(seg)
  );
}

/**
 * The variables an environment's issues name: the first segment of each issue's path, once
 * each and in name order. A path is a key of the schema, never a value, and an issue with no path
 * names none; a refusal that would name none names `(unnamed)`, so it never reads as an empty list.
 */
function refusedVariables(issues: readonly SchemaIssue[]): string[] {
  const names = new Set<string>();
  for (const issue of issues) {
    const [variable] = pathSegments(issue);
    if (variable !== undefined) names.add(variable);
  }
  return names.size === 0 ? ["(unnamed)"] : [...names].sort();
}

/**
 * @function environmentRefusal
 * @description Builds the refusal of an environment the schema rejects: the registry's
 *   `ENV_VARIABLES_REFUSED`, which names the refused variables and never a value, so the
 *   first-administrator command can print it. Its cause holds the schema's own text, every
 *   offending key with its constraint, which the API's own start shows and which the command
 *   never prints: a constraint can quote the value it refused.
 * @param issues - The issues the schema reported.
 * @returns The refusal, which the validation handler raises.
 */
export function environmentRefusal(issues: readonly SchemaIssue[]): RegisteredError {
  const formatted = issues
    .map((issue) => `  - ${pathSegments(issue).join(".") || "(root)"}: ${issue.message}`)
    .join("\n");
  const cause = new Error(
    `Environment validation failed. Refusing to boot.\n\n` +
      `${formatted}\n\n` +
      `Reference: docs/architecture/secrets-and-env.md for the complete schema and rotation runbook.`
  );
  return RegisteredError.of(
    PLATFORM_ERRORS.ENV_VARIABLES_REFUSED,
    { variables: refusedVariables(issues) },
    { cause }
  );
}

/**
 * Shared `onValidationError` handler, between the module-level `env` and `parseApiEnv`: it
 * raises the environment's refusal, whose cause keeps the precise per-key text so the boot
 * failure points at the schema rule, not just "validation failed".
 */
const onValidationError = (issues: readonly SchemaIssue[]): never => {
  throw environmentRefusal(issues);
};

/**
 * Variables the API no longer reads, each with the constraint its refusal states: what replaced it,
 * or that nothing did, and what the operator does. A removed variable left merely unread is a trap:
 * the operator who still sets it believes it is in force. Each is refused while it is set, a value
 * that is empty or only blanks counting as unset, and read from the raw environment so it never
 * enters the env's type. The constraint is written from the name alone and never quotes the value,
 * since some of these are secrets. An entry is deleted once no deployed environment sets the
 * variable.
 */
const REMOVED_VARIABLES: ReadonlyArray<{ readonly name: string; readonly message: string }> = [
  {
    name: "TRUSTED_PROXY_HOP_COUNT",
    message:
      "TRUSTED_PROXY_HOP_COUNT was removed (ADR-0021). Hop-count proxy trust is " +
      "fail-closed in fastify >= 5.12.1, so this value is read by nothing and its " +
      "presence misrepresents the deployment. Use TRUSTED_PROXY_MODE=socket-only " +
      "(equivalent to the old 0), or TRUSTED_PROXY_MODE=trusted-ranges with " +
      "TRUSTED_PROXY_RANGES set to your proxy IPs/CIDRs.",
  },
  {
    name: "CLIENT_APP_URL",
    message:
      "CLIENT_APP_URL was removed: CLIENT_URL names the client portal for the billing return " +
      "URLs, as for every other link to it, so this value is read by nothing. Set CLIENT_URL to " +
      "the client portal's origin, then unset CLIENT_APP_URL.",
  },
  {
    name: "FRONTEND_URL",
    message:
      "FRONTEND_URL was removed: CLIENT_URL names the client portal for the redirect that ends a " +
      "provider connection, as for every other link to it, so this value is read by nothing. Set " +
      "CLIENT_URL to the client portal's origin, then unset FRONTEND_URL.",
  },
  {
    name: "ADMIN_URL",
    message:
      "ADMIN_URL was removed. Nothing in the API reads it, so its value configures nothing. " +
      "Unset it.",
  },
  {
    name: "OAUTH_ENCRYPTION_KEY",
    message:
      "OAUTH_ENCRYPTION_KEY was removed. Nothing in the API reads it and nothing replaced it: " +
      "the table it was meant to encrypt no longer exists, so its value protects nothing. " +
      "Delete it from the environment.",
  },
  {
    name: "JWT_SECRET",
    message:
      "JWT_SECRET was removed. Nothing in the API reads it and nothing replaced it, so its value " +
      "configures nothing. Delete it from the environment.",
  },
  {
    name: "APP_BASE_URL",
    message:
      "APP_BASE_URL was removed: API_BASE_URL names the API for the OIDC redirect_uri and the SAML " +
      "ACS URL, as for every other address of it, so this value is read by nothing. Its value " +
      "belongs in API_BASE_URL: set API_BASE_URL to the API's public origin, then unset " +
      "APP_BASE_URL. Where the two named different origins, the single sign-on callbacks now start " +
      "with API_BASE_URL: check that each OIDC identity provider registers " +
      "<API_BASE_URL>/auth/oidc/<account>/callback as a redirect URI and that each SAML identity " +
      "provider holds <API_BASE_URL>/auth/saml/<account>/callback as the ACS URL.",
  },
];

/**
 * The names of `REMOVED_VARIABLES`, which the API refuses while they are set. The start's suite
 * (`apps/api/tests/unit/scripts/startEnvironmentPublicAddresses.test.ts`) reads them and holds the
 * start's own list of refused names (`scripts/start/lib/start-environment.mjs`) to them.
 */
export const REMOVED_VARIABLE_NAMES: readonly string[] = Object.freeze(
  REMOVED_VARIABLES.map(({ name }) => name)
);

/**
 * The issues of the removed variables still set, each naming the variable with its constraint. They
 * are read from the raw environment, never from the parsed value.
 */
function removedVariableIssues(runtimeEnv: Record<string, string | undefined>): SchemaIssue[] {
  return REMOVED_VARIABLES.filter(({ name }) => {
    const rawValue = runtimeEnv[name];
    return rawValue !== undefined && rawValue.trim() !== "";
  }).map(({ name, message }) => ({ path: [name], message }));
}

/** A variable the schema declares, by its name. */
type DeclaredVariable = keyof typeof serverSchema;

/**
 * The values of `variables` as their own schemas parse them from the environment the validator is
 * handed, in which a variable written with no value is unset, defaults applied; or undefined when
 * one of them fails its schema.
 */
function parsedVariables(
  variables: readonly DeclaredVariable[],
  runtimeEnv: Record<string, string | undefined>
): Readonly<Record<string, unknown>> | undefined {
  const values: Record<string, unknown> = {};
  for (const variable of variables) {
    const schema: z.ZodType = serverSchema[variable];
    const parsed = schema.safeParse(runtimeEnv[variable]);
    if (!parsed.success) return undefined;
    values[variable] = parsed.data;
  }
  return values;
}

/**
 * The trusted-proxy MODE and RANGES are only meaningful as a pair: selecting `trusted-ranges`
 * without a valid range list has no safe interpretation, so it must refuse to boot rather than
 * silently degrade to `socket-only` and collapse every caller into one rate-limit bucket. This is the
 * boundary rejection; `TrustedProxyPolicy`'s non-empty tuple is what makes the state unrepresentable
 * once past it (see security/trustedProxy.ts).
 */
function proxyTrustIssues(values: Readonly<Record<string, unknown>>): SchemaIssue[] {
  const mode = values["TRUSTED_PROXY_MODE"];
  const raw = values["TRUSTED_PROXY_RANGES"];
  const parsed = parseTrustedProxyRanges(typeof raw === "string" ? raw : undefined);

  if (mode === "trusted-ranges" && !parsed.ok) {
    return [
      {
        path: ["TRUSTED_PROXY_RANGES"],
        message:
          `${parsed.reason} — required when TRUSTED_PROXY_MODE=trusted-ranges. ` +
          "Refusing to boot rather than falling back to socket-only, which would " +
          "collapse every caller into one shared rate-limit bucket without saying so.",
      },
    ];
  }

  if (mode === "socket-only" && parsed.ok) {
    return [
      {
        path: ["TRUSTED_PROXY_RANGES"],
        message:
          "TRUSTED_PROXY_RANGES is set but TRUSTED_PROXY_MODE=socket-only ignores every " +
          "forwarding header, so the list would never be consulted while reading as " +
          "though it were. Set TRUSTED_PROXY_MODE=trusted-ranges, or clear the ranges.",
      },
    ];
  }

  return [];
}

/**
 * The name-digest key ring as its own schema accepted it. The two ring rules read it here rather
 * than on the field because both are about the ring AS A WHOLE, and the second one needs the
 * pointer, which a per-key schema cannot see.
 */
function keyRingOf(
  values: Readonly<Record<string, unknown>>
): Parameters<typeof firstMissingRingVersion>[0] | undefined {
  const source = values["DELETION_NAME_DIGEST_KEY_RING"];
  const ring = parseNameDigestKeyRing(typeof source === "string" ? source : "");
  return ring.ok ? ring.ring : undefined;
}

/**
 * The ring is append-only: a generation removed from it cannot verify the rows still pinned to it,
 * and those rows can never be re-digested, so a gap refuses to boot.
 */
function keyRingGapIssues(values: Readonly<Record<string, unknown>>): SchemaIssue[] {
  const ring = keyRingOf(values);
  const missing = ring === undefined ? undefined : firstMissingRingVersion(ring);
  if (missing === undefined) return [];
  return [
    {
      path: ["DELETION_NAME_DIGEST_KEY_RING"],
      message:
        `DELETION_NAME_DIGEST_KEY_RING is missing version ${missing} ` +
        "(versions must be contiguous from 1). A generation removed from the ring " +
        "cannot verify the rows still pinned to it, and those rows can never be " +
        "re-digested — the name they recorded is gone. Restore the entry.",
    },
  ];
}

/** New digests are computed under the active version, so it names an entry of the ring. */
function activeVersionIssues(values: Readonly<Record<string, unknown>>): SchemaIssue[] {
  const ring = keyRingOf(values);
  const active = values["DELETION_NAME_DIGEST_ACTIVE_VERSION"];
  if (ring === undefined || typeof active !== "number" || ring.has(active)) return [];
  return [
    {
      path: ["DELETION_NAME_DIGEST_ACTIVE_VERSION"],
      message:
        `DELETION_NAME_DIGEST_ACTIVE_VERSION=${active} names no ring entry. ` +
        "Refusing to boot rather than degrading to an arbitrary generation, which " +
        "would pin new rows to a key the operator never chose.",
    },
  ];
}

/**
 * The rules over the whole environment, each with the declared variables it reads. Per-key schemas
 * cannot see each other, so each rule reads its variables through their own schemas and runs only
 * when every one of them passes: it never reasons about a value already refused, and it runs
 * whatever the other variables did.
 */
const WHOLE_ENVIRONMENT_RULES: ReadonlyArray<{
  readonly reads: readonly DeclaredVariable[];
  readonly issues: (values: Readonly<Record<string, unknown>>) => SchemaIssue[];
}> = [
  { reads: ["TRUSTED_PROXY_MODE", "TRUSTED_PROXY_RANGES"], issues: proxyTrustIssues },
  { reads: ["DELETION_NAME_DIGEST_KEY_RING"], issues: keyRingGapIssues },
  {
    reads: ["DELETION_NAME_DIGEST_KEY_RING", "DELETION_NAME_DIGEST_ACTIVE_VERSION"],
    issues: activeVersionIssues,
  },
];

/** The issues of the rules over the whole environment, then those of the removed variables. */
function environmentWideIssues(runtimeEnv: Record<string, string | undefined>): SchemaIssue[] {
  const ruleIssues = WHOLE_ENVIRONMENT_RULES.flatMap(({ reads, issues }) => {
    const values = parsedVariables(reads, runtimeEnv);
    return values === undefined ? [] : issues(values);
  });
  return [...ruleIssues, ...removedVariableIssues(runtimeEnv)];
}

/**
 * The environment a validator is handed, as a map of its string values. The rules over the whole
 * environment and the removed variables read the same map the declared variables are validated
 * from, so every reader sees one value for a name: a variable written with no value is unset for
 * all of them.
 */
function environmentOf(input: unknown): Record<string, string | undefined> {
  const environment: Record<string, string | undefined> = {};
  if (typeof input !== "object" || input === null) return environment;
  for (const [name, value] of Object.entries(input)) {
    if (typeof value === "string") environment[name] = value;
  }
  return environment;
}

/**
 * @function parseApiEnv
 * @description Validate a runtime env object against the REAL apps/api server
 *   schema via `@t3-oss/env-core`. This is the single construction site for the
 *   validated env — the module-level `env` calls it with `process.env`, and the
 *   env fail-fast smoke test calls it with crafted objects so it exercises the
 *   ACTUAL schema definition (not a parallel copy). Fails fast: throws via
 *   `onValidationError` if any required key is missing or malformed. The return
 *   type is left to inference so importers get the precise per-key types.
 * @param runtimeEnv - The raw env map to validate (typically `process.env`).
 * @returns The typed, validated env object.
 */
export function parseApiEnv(runtimeEnv: Record<string, string | undefined>) {
  return createEnv({
    server: serverSchema,

    /**
     * Each declared variable by its own schema, then the rules over the whole environment and the
     * removed variables, added outside Zod's checks: Zod runs no refinement of the object once a
     * variable fails its type (left out, a word where a number belongs, a number that must be
     * whole and is not), so a rule inside it would name its cause only at the next boot. Here one
     * refusal names every cause at once.
     */
    createFinalSchema: (shape) => {
      const declared = z.object(shape);
      const standard: z.core.$ZodStandardSchema<typeof declared> = {
        version: 1,
        vendor: declared["~standard"].vendor,
        validate: (input) => {
          const result = declared["~standard"].validate(input);
          const added = environmentWideIssues(environmentOf(input));
          if (added.length === 0) return result;
          // A result still pending gets the added issues once it settles, so no refusal is lost
          // if a declared variable ever gains an asynchronous check.
          const withAdded = (settled: Awaited<typeof result>) => ({
            issues: [...(settled.issues ?? []), ...added],
          });
          return result instanceof Promise ? result.then(withAdded) : withAdded(result);
        },
      };
      return { "~standard": standard };
    },

    /**
     * `runtimeEnv` is the raw map to validate; t3-env validates the subset
     * declared in `server`. Next.js apps use a literal object so the Webpack
     * DefinePlugin can statically replace each key; this server app passes the
     * full map.
     */
    runtimeEnv,

    /**
     * `KEY=` in .env (empty value) becomes `undefined` so `.default()` and
     * `.optional()` behave intuitively. Otherwise an empty string would silently
     * satisfy `z.string().optional()` and bypass the intended fallback.
     */
    emptyStringAsUndefined: true,

    onValidationError,
  });
}

/**
 * `createEnv` from `@t3-oss/env-core` — canon 2026 wrapper around Zod env
 * validation. The module-level `env` is built from `process.env` via
 * `parseApiEnv` at module load. Provides:
 *   - `emptyStringAsUndefined: true` — `KEY=` becomes `undefined` so
 *     `.default()`/`.optional()` work as authored.
 *   - `onValidationError` — raises `ENV_VARIABLES_REFUSED`, naming every
 *     refused variable, with every offending key and its constraint in its
 *     cause.
 *   - Forward-compatible with the Next.js wrapper (`@t3-oss/env-nextjs`) used
 *     by `apps/admin/lib/env.ts` and `apps/client/lib/env.ts`.
 */
export const env = parseApiEnv(process.env);

/**
 * `Env` is the inferred shape of the `env` constant. Importers can do
 * `import { env, type Env } from "../config/env.js"` if they need the type
 * for parameter signatures.
 */
export type Env = typeof env;
