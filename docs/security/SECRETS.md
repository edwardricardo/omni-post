# Secrets · Canonical Reference

Catalogue of every secret in the omni-post platform with its location,
format, consumer, classification, rotation cadence, and operational
links. This is the single authoritative answer to "what is this secret
and how do I handle it?".

This document does NOT duplicate procedures. For step-by-step rotation
go to [T0A_SECRETS_ROTATION_RUNBOOK.md](./T0A_SECRETS_ROTATION_RUNBOOK.md).
For the database-encryption taxonomy (the meaning of Class A/B/C/D/E)
see [§6](#6-per-tenant-secrets-database-stored-encrypted).
For architectural decisions (deployment delivery, KMS migration, BYOK)
see [Appendix F](#appendix-f--cross-references).

---

## 1. Scope

### Covers

- Every runtime secret loaded from `process.env` (validated by
  [apps/api/src/config/env.ts](../../apps/api/src/config/env.ts))
- Every database column that stores credentials, tokens, or hashes
- CI/CD secrets (current location and target location)
- Local-dev-only secrets (Docker Compose service credentials, admin seed)

### Does not cover

- The procedure to rotate any individual secret → [T0A_SECRETS_ROTATION_RUNBOOK.md](./T0A_SECRETS_ROTATION_RUNBOOK.md)
- Architectural decisions (deployment delivery, KMS migration, BYOK
  feasibility) → [Appendix F](#appendix-f--cross-references)

### Audience

Operators, on-call engineers, security reviewers, new contributors.
Anyone who needs to find a specific secret and understand its lifecycle
without reading five other documents.

---

## 2. How to use this document

- **By category.** §3 master keys, §4 infrastructure, §5 third-party,
  §6 per-tenant DB-stored, §7 CI/CD, §8 local-dev only.
- **By compliance.** [Appendix C](#appendix-c--compliance-framework-mapping)
  maps each category to SOC2 / PCI-DSS / GDPR / HIPAA controls.
- **By urgency.** [Appendix D](#appendix-d--emergency-procedures)
  is the compromise-response runbook.
- **By search.** Use `Ctrl-F` with the env var name (`JWT_ACCESS_SECRET`)
  or the database column name (`Channel.credentials`).
- **Adding a new secret.** [Appendix E](#appendix-e--adding-a-new-secret)
  is the contributor checklist.

Cross-references in tables use these short forms:

- **Rotation:** link to the relevant section of T0A
- **Class:** A / B / C / D / E from [§6](#6-per-tenant-secrets-database-stored-encrypted)
- **NIST:** cryptoperiod from NIST SP 800-57 Part 1 Rev 5

---

## 3. Master keys (cryptographic root)

The platform's cryptographic root. It is required at boot; the API and
the workers refuse to start without it. It protects every
encrypted-at-rest credential downstream.

| Name                      | Format                  | Used by                                                                                               | Encrypts                                                                                                                                                         | Rotation cadence  | Notes                                                                                                                                  |
| ------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `PLATFORM_ENCRYPTION_KEY` | base64-decoded 32 bytes | `channelCredentialsCrypto.ts`, the cipher of the API, through `EncryptionService`, and of the workers | Class A columns: `Channel.credentials`, `PlatformCredential.*`, `AccountCredential.*`, `OidcConfiguration.clientSecret`, `ExternalNotificationConfig.webhookUrl` | NIST 1 year (KEK) | `keyVersion` graceful-rotation window: prior keys live in `PLATFORM_ENCRYPTION_KEY_V{N}` during cutover. AAD-bound `EncryptionContext` |

`OAUTH_ENCRYPTION_KEY` is not a master key: nothing reads it, nothing
replaced it, and the `ProviderConnection` columns it was described as
protecting are not in the schema. The API refuses to boot while it is set,
naming it and never its value (`REMOVED_VARIABLES` in
`apps/api/src/config/env.ts`). The secret catalog that the rotation status
reads (`packages/core/domain/src/security/secretCatalog.ts`) still lists it.

**Generation.** `openssl rand -base64 32` for `PLATFORM_ENCRYPTION_KEY`.

**Rotation procedure.** [T0A §3](./T0A_SECRETS_ROTATION_RUNBOOK.md#3-platform_encryption_key--special-consideration)
documents the special handling required (re-wrap of all DEKs, dual-key
validity windows, audit verification).

**Future architecture.** The current model holds the master key as a
plaintext environment variable on the runtime host. The migration to
KMS-backed envelope encryption (KEK in KMS, per-record DEKs) is
documented in [SECRETS_KMS_MIGRATION.md](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_KMS_MIGRATION.md).
The further evolution to per-tenant KEKs (and optionally true BYOK) is
documented as a feasibility study in
[SECRETS_BYOK_FEASIBILITY.md](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_BYOK_FEASIBILITY.md).
The KMS migration guide and the BYOK feasibility study were removed
from the repository on 2026-10-17; git history keeps them, and every
link to them in this document points at their last version.

---

## 3a. Keyed-MAC rings (append-only)

A separate top-level section rather than an entry under §3, and the distinction
is the whole point. A master key **wraps** data and rotates by **re-wrapping**
what it protected. A keyed-MAC ring **authenticates** data and can never
re-wrap anything: the plaintext it digested is deliberately gone by the time
rotation comes around. Filing this under "master keys" would tell a reader
exactly the thing the separate category exists to stop saying.

| Name                            | Format                                    | Used by                  | Protects                                                  | Rotation cadence  | Notes                                                                           |
| ------------------------------- | ----------------------------------------- | ------------------------ | --------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------- |
| `DELETION_NAME_DIGEST_KEY_RING` | JSON `{"<version>":"<64 lowercase hex>"}` | `DeletionRecordDegrader` | `DeletionRecord.nameDigest` — the degraded tombstone name | NIST 1 year (MAC) | **APPEND-ONLY.** An entry is never deleted and never edited; boot refuses a gap |

`DELETION_NAME_DIGEST_ACTIVE_VERSION` is the companion **pointer**: which
generation new digests are computed under. It carries no key material, is not a
secret, and is deliberately NOT in the secret catalogue.

**Generation.** `openssl rand -hex 32` — exactly 32 bytes, rendered as 64
lowercase hex characters. Uppercase hex is refused at boot: the ring is
compared and documented in one spelling, and accepting both would make two env
values that look different produce the same key.

**Write the value in SINGLE quotes**, in every `.env*` file:

```
DELETION_NAME_DIGEST_KEY_RING='{"1":"<64 lowercase hex>"}'
```

Not a style preference — these files have two readers that disagree, measured
rather than assumed. Bash SOURCES the root test env file before the integration
tier — `scripts/testing/battery.sh` does, and so does a developer's
`set -a; . ./.env.test; set +a` (`apps/api/scripts/run-tests.sh` reads no env
file and exits 2 when `DATABASE_URL` is empty) — while Node's
`process.loadEnvFile` reads it in vitest's `setupFiles`
(`apps/api/tests/setup-env.ts`) and in `apps/api/src/config/env.ts`. Bash strips the inner double quotes from an
unquoted `{"1":"…"}`, producing `{1:…}` — which is not JSON, so
the app refuses to boot with an error naming the RING rather than the quoting.
Escaped double quotes have the mirror defect: bash reads them correctly while
`process.loadEnvFile` stops at the first escaped quote and yields `{\` (measured
on Node 26.12.1 on 2026-10-25; dotenv kept the backslashes). Only the single-quoted
form survives both.

**Why entries are never deleted.** Every degraded row pins the generation it was
computed under, and that row's plaintext no longer exists — so the digest can
never be recomputed under a newer key. Delete a generation and every row pinned
to it becomes permanently unverifiable. The env schema enforces this
structurally: versions must be contiguous from 1, so a removed entry refuses
boot with an error naming the missing version.

### Rotation runbook

1. **Generate** a new generation: `openssl rand -hex 32`.
2. **Append** it to `DELETION_NAME_DIGEST_KEY_RING` under the next version
   number. Keep every existing entry byte-for-byte.
3. **Bump** `DELETION_NAME_DIGEST_ACTIVE_VERSION` to that number.
4. **Restart** the API so the ring is re-read and re-validated at boot.
5. **Verify**: newly degraded rows pin the new version, and a row degraded under
   an earlier generation still verifies under **its own** pin.

**What of this is actually tested, stated plainly.** Steps 2, 3 and 5 are
executed by `apps/api/tests/integration/deletionRecordDegradation.integration.test.ts`
("round-trips a rotation"), so the procedure above is not a prescription with no
runnable implementation. Steps 1 and 4 are operator actions — key generation and
a process restart — and are **not** test-covered.

Do **not** reuse §3's re-wrap procedure here. It does not apply (nothing is
re-wrapped), and the script it prescribes does not exist (filed as a backlog
row of its own).

---

## 4. Infrastructure secrets

Runtime infrastructure credentials loaded from `process.env`. All are
validated at boot by `env.ts`; missing required values cause fail-fast.

### 4.1 Database (PostgreSQL)

| Env var               | Required                      | Format                                              | Used by                      | Rotation cadence          | Notes                                                            |
| --------------------- | ----------------------------- | --------------------------------------------------- | ---------------------------- | ------------------------- | ---------------------------------------------------------------- |
| `DATABASE_URL`        | required                      | `postgresql://USER:PASS@HOST:PORT/DB?schema=public` | API, workers, Prisma migrate | NIST 1 year (DB password) | Embedded password is the credential; URL host/port may be public |
| `SHADOW_DATABASE_URL` | for `prisma migrate dev` only | Same shape                                          | Prisma migration tool        | Same as above             | Used only for shadow database during schema diffing              |

Rotation procedure: [T0A §2.1](./T0A_SECRETS_ROTATION_RUNBOOK.md#21-database-postgresql).

### 4.2 Cache and queue (Redis)

| Env var          | Required | Format                            | Used by                        | Rotation cadence             | Notes                                      |
| ---------------- | -------- | --------------------------------- | ------------------------------ | ---------------------------- | ------------------------------------------ |
| `REDIS_URL`      | optional | `redis://[USER]:[PASS]@HOST:PORT` | API cache port, BullMQ workers | NIST 1 year if password used | Preferred over the host/port/password trio |
| `REDIS_PASSWORD` | optional | string                            | API + workers                  | Same                         | Required only if Redis ACL is enabled      |

Rotation procedure: [T0A §2.9](./T0A_SECRETS_ROTATION_RUNBOOK.md#29-redis).

### 4.3 Authentication / sessions

Six independent JWT and cookie signing keys. Each must be at least 64
hex bytes (32 bytes of entropy). Generate with `openssl rand -hex 64`.

| Env var                    | Used by                   | Signs                              | Rotation cadence |
| -------------------------- | ------------------------- | ---------------------------------- | ---------------- |
| `JWT_ACCESS_SECRET`        | Customer access tokens    | Customer-facing JWT access tokens  | NIST 90 days     |
| `JWT_REFRESH_SECRET`       | Customer refresh tokens   | Customer-facing JWT refresh tokens | NIST 90 days     |
| `CUSTOMER_JWT_SECRET`      | Customer SDK / portal API | Customer programmatic JWTs         | NIST 90 days     |
| `ADMIN_JWT_ACCESS_SECRET`  | Admin app access tokens   | Admin-facing JWT access tokens     | NIST 90 days     |
| `ADMIN_JWT_REFRESH_SECRET` | Admin app refresh tokens  | Admin-facing JWT refresh tokens    | NIST 90 days     |
| `COOKIE_SECRET`            | Fastify `@fastify/cookie` | Signed-cookie integrity            | NIST 90 days     |

Rotation procedure: [T0A §2.2](./T0A_SECRETS_ROTATION_RUNBOOK.md#22-auth--jwt). All
six rotate independently; the typical pattern is staggered rotation
with a dual-key validity window so existing sessions stay valid until
their natural expiry.

### 4.4 Storage (S3 / MinIO / DigitalOcean Spaces)

| Env var                | Required                            | Used by         | Rotation cadence        | Notes                                                                                |
| ---------------------- | ----------------------------------- | --------------- | ----------------------- | ------------------------------------------------------------------------------------ |
| `S3_ACCESS_KEY_ID`     | both or neither (for `s3`, `local`) | Storage adapter | NIST 1 year (cloud IAM) | Static IAM credential                                                                |
| `S3_SECRET_ACCESS_KEY` | both or neither (for `s3`, `local`) | Storage adapter | NIST 1 year             | Static IAM credential — prefer instance role / OIDC where the deployment supports it |
| `DO_SPACES_KEY`        | conditional (`do-spaces`)           | Storage adapter | NIST 1 year             | Spaces access key id                                                                 |
| `DO_SPACES_SECRET`     | conditional (`do-spaces`)           | Storage adapter | NIST 1 year             | Spaces secret key                                                                    |

`s3` and the `STORAGE_PROVIDER=local` default both build the S3 adapter. For
both, the static key pair is both-or-neither: with neither
`S3_ACCESS_KEY_ID` nor `S3_SECRET_ACCESS_KEY` set, the AWS SDK default
credential chain applies — prefer an instance role or OIDC where the
deployment supports it — and half a pair is refused. `s3` also requires
`S3_BUCKET` and `S3_REGION`, which `local` defaults; `do-spaces` requires all
five `DO_SPACES_*` variables. A missing required variable stops the boot and
is named (`apps/api/src/infrastructure/storage/createStorageAdapter.ts`).
Rotation procedure: cloud-provider key rotation (AWS IAM or DigitalOcean
Spaces access keys); not in T0A because the credential is not
omni-post-controlled.

### 4.5 Logging and observability

No secrets in this category today. `LOG_LEVEL`, `METRICS_PORT`,
`TRACING_ENABLED`, and the OpenTelemetry config keys are non-secret
configuration. If a tracing collector or an external log sink with
authentication is added, it lands in §5.

---

## 5. Third-party customer credentials

Credentials issued by third-party services that omni-post calls outbound.
All are scoped to a single platform identity (one Stripe account, one
Resend account, etc.); per-tenant credentials live in §6.

### 5.1 AI providers

| Env var              | Used by                      | Rotation cadence      | Notes                                 |
| -------------------- | ---------------------------- | --------------------- | ------------------------------------- |
| `OPENAI_API_KEY`     | AI orchestrator (GPT models) | NIST 1 year (API key) | AI features auto-disable when missing |
| `PERPLEXITY_API_KEY` | AI orchestrator (Perplexity) | Same                  | Same                                  |
| `GEMINI_API_KEY`     | AI orchestrator (Gemini)     | Same                  | Same                                  |

Rotation procedure: [T0A §2.4](./T0A_SECRETS_ROTATION_RUNBOOK.md#24-ai-providers).
The `*_MODEL` companion variables (`OPENAI_MODEL`, etc.) are configuration,
not secrets.

### 5.2 Email (Resend)

| Env var          | Used by                       | Rotation cadence      | Notes                        |
| ---------------- | ----------------------------- | --------------------- | ---------------------------- |
| `RESEND_API_KEY` | Email service (transactional) | NIST 1 year (API key) | Outbound transactional email |

Rotation procedure: [T0A §2.6](./T0A_SECRETS_ROTATION_RUNBOOK.md#26-email-resend).
`RESEND_FROM_ADDRESS` is configuration, not a secret.

### 5.3 Analytics (GA4)

| Env var          | Used by                    | Rotation cadence | Notes                                          |
| ---------------- | -------------------------- | ---------------- | ---------------------------------------------- |
| `GA4_API_SECRET` | Measurement Protocol calls | NIST 1 year      | Server-to-server only; do not expose to client |

`GA4_MEASUREMENT_ID` and `GA4_ENDPOINT` are configuration, not secrets.

### 5.4 Payment

| Env var                 | Required when             | Used by                        | Rotation cadence |
| ----------------------- | ------------------------- | ------------------------------ | ---------------- |
| `STRIPE_SECRET_KEY`     | Accounts billed by Stripe | Billing service                | NIST 1 year      |
| `STRIPE_WEBHOOK_SECRET` | Accounts billed by Stripe | Webhook signature verification | NIST 1 year      |
| `PADDLE_API_KEY`        | Accounts billed by Paddle | Billing service                | NIST 1 year      |
| `PADDLE_WEBHOOK_SECRET` | Accounts billed by Paddle | Webhook signature verification | NIST 1 year      |

Rotation procedure: [T0A §2.5](./T0A_SECRETS_ROTATION_RUNBOOK.md#25-billing-stripe).
`PADDLE_SANDBOX` is a boolean flag, not a secret. An account is billed by the gateway stored on it (`Account.gatewayProvider`, Stripe by default), and each gateway's key and webhook secret are set together or not at all: with only one of the two the API refuses to boot (`createGatewayRegistry`, `apps/api/src/infrastructure/billing/GatewayAdapterRegistry.ts`).

### 5.5 Provider OAuth client secrets

Eight social platforms follow the same trio pattern:

```text
{PLATFORM}_CLIENT_ID       — public, identifies the omni-post OAuth app
{PLATFORM}_CLIENT_SECRET   — secret, proves the request comes from omni-post
{PLATFORM}_REDIRECT_URI    — public, OAuth callback URL
```

Only the `_CLIENT_SECRET` is a secret. The other two are configuration.

| Provider    | Secret env var            | Rotation cadence                                     | Notes                                    |
| ----------- | ------------------------- | ---------------------------------------------------- | ---------------------------------------- |
| Facebook    | `FACEBOOK_CLIENT_SECRET`  | Provider-controlled (re-issue via developer console) | App secret                               |
| Instagram   | `INSTAGRAM_CLIENT_SECRET` | Same                                                 | Shares Meta developer flow with Facebook |
| X / Twitter | `X_CLIENT_SECRET`         | Same                                                 | OAuth 2.0 client secret                  |
| LinkedIn    | `LINKEDIN_CLIENT_SECRET`  | Same                                                 | OAuth 2.0 client secret                  |
| TikTok      | `TIKTOK_CLIENT_SECRET`    | Same                                                 | TikTok Marketing API                     |
| YouTube     | `YOUTUBE_CLIENT_SECRET`   | Same                                                 | Google OAuth client (Cloud Console)      |
| Pinterest   | `PINTEREST_CLIENT_SECRET` | Same                                                 | OAuth 2.0 client secret                  |
| Snapchat    | `SNAPCHAT_CLIENT_SECRET`  | Same                                                 | Snapchat Marketing API                   |

Provider OAuth secrets are rotated by re-issuing the credential in the
provider's developer console and updating the env var. The per-tenant
OAuth tokens (which are derived from these client secrets via the user
consent flow) are stored encrypted in the database — see
[§6 Per-tenant secrets](#6-per-tenant-secrets-database-stored-encrypted).

### 5.6 CRM integrations

| Env var                   | Used by               | Notes                        |
| ------------------------- | --------------------- | ---------------------------- |
| `HUBSPOT_CLIENT_ID`       | HubSpot OAuth flow    | Public client identifier     |
| `HUBSPOT_REDIRECT_URI`    | HubSpot OAuth flow    | Public callback URL          |
| `SALESFORCE_CLIENT_ID`    | Salesforce OAuth flow | Public client identifier     |
| `SALESFORCE_REDIRECT_URI` | Salesforce OAuth flow | Public callback URL          |
| `SALESFORCE_SANDBOX`      | Salesforce OAuth flow | Boolean toggle, not a secret |

CRM OAuth client secrets, when present, follow the same per-provider
pattern as §5.5. Per-tenant CRM credentials, after consent, are stored
encrypted in the database — see [§6](#6-per-tenant-secrets-database-stored-encrypted).

---

## 6. Per-tenant secrets (database-stored, encrypted)

Per-tenant credentials and tokens stored in the database. Each row is
in one of five classes:

- **Class A** — symmetric encrypted with a KEK (rotation requires re-wrap)
- **Class B** — hashed (one-way, password-style; rotation = re-hash on update)
- **Class C** — stored in plaintext (a red flag for a credential; see [§6.5](#65-class-c--plaintext))
- **Class D** — HMAC / signing key for webhooks (shared with provider)
- **Class E** — temporary tokens (one-time use, short TTL)

### 6.1 Class A — KEK-encrypted

| Model.field                                              | KEK                       | Storage shape                                                                                        | Notes                                                                     |
| -------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `Channel.credentials`                                    | `PLATFORM_ENCRYPTION_KEY` | Envelope: `credentialsCiphertext` + `credentialsIv` + `credentialsAuthTag` + `credentialsKeyVersion` | Per-channel OAuth tokens / API secrets; AAD context binds to `channel.id` |
| `OidcConfiguration.clientSecret`                         | `PLATFORM_ENCRYPTION_KEY` | Envelope columns                                                                                     | Per-account OIDC client secret                                            |
| `ExternalNotificationConfig.webhookUrl`                  | `PLATFORM_ENCRYPTION_KEY` | Envelope columns                                                                                     | URLs may carry embedded auth tokens (Slack, Teams)                        |
| `PlatformCredential.encryptedValue` + `.iv` + `.authTag` | `PLATFORM_ENCRYPTION_KEY` | Envelope columns                                                                                     | Generic platform-credential blob                                          |
| `AccountCredential.encryptedValue` + `.iv` + `.authTag`  | `PLATFORM_ENCRYPTION_KEY` | Envelope columns                                                                                     | Per-account credential blob                                               |

`OAUTH_ENCRYPTION_KEY` encrypts none of these: no code reads it, the API refuses to boot while it is set, and the `ProviderConnection` model it was described as protecting is not in the schema (§3; `docs/reports/UNUSED_CODE_INVENTORY.md` §2.16). Per-channel OAuth tokens live in `Channel.credentials`.

Rotation = re-wrap with the new KEK version using the
`*KeyVersion` discriminator. Procedure in
[T0A §3](./T0A_SECRETS_ROTATION_RUNBOOK.md#3-platform_encryption_key--special-consideration)
and [T0A §10](./T0A_SECRETS_ROTATION_RUNBOOK.md#10-re-encryption-procedure-when-aad-changes)
(when AAD changes).

### 6.2 Class B — Hashed (one-way)

| Model.field                     | Algorithm | Parameters                        | Notes                                        |
| ------------------------------- | --------- | --------------------------------- | -------------------------------------------- |
| `AdminUser.passwordHash`        | Argon2id  | m=64 MiB, t=3, p=4, hashLength=32 | OWASP / RFC 9106 second-recommended          |
| `AdminUser.passwordHistory[]`   | Argon2id  | Same                              | Reuse-prevention history                     |
| `AdminUser.mfaBackupCodes[]`    | Argon2id  | Same                              | Plaintext shown once at generation           |
| `CustomerUser.passwordHash`     | Argon2id  | Same                              | Customer-facing                              |
| `AdminSession.refreshTokenHash` | SHA-256   | Single-pass                       | Looked up by hash; plaintext never persisted |
| `ApiKey.keyHash`                | SHA-256   | Single-pass                       | Same pattern as session refresh              |

Rotation is implicit: every successful login re-hashes via the
`needsRehash` path in
[apps/api/src/auth/passwordHashing.ts](../../apps/api/src/auth/passwordHashing.ts).
Argon2id parameters change in one place; user credentials transparently
upgrade on next login.

### 6.3 Class D — HMAC / webhook signing secrets

| Model.field                       | Generation                        | Use                                   | Notes                                    |
| --------------------------------- | --------------------------------- | ------------------------------------- | ---------------------------------------- |
| `WebhookSubscription.secretKey`   | `randomBytes(32).toString('hex')` | HMAC-SHA256 over webhook body         | Verified by no code (see WEBHOOK-INGEST) |
| `WebhookSubscription.verifyToken` | `randomBytes(16).toString('hex')` | Provider-specific origin verification | Checked by no code (see WEBHOOK-INGEST)  |

Since the inbound webhook pipeline left the tree on 2026-12-04, no code verifies either
secret. Its rebuild verifies the signature over the raw body, and the verify token where
the provider uses one, before it trusts a payload or resolves a tenant: the requirement is
in the plan row `WEBHOOK-INGEST` (`docs/product/plan/areas.md`). The rotation below still
runs on the stored rows from the admin's webhook section, which is decided to leave in a
change of its own.

Shared secrets — omni-post generates, the provider stores. Rotation
procedure: regenerate locally, push to provider via their API or UI,
update the `WebhookSubscription` row. Detailed rotation cadence in
[T0A §7](./T0A_SECRETS_ROTATION_RUNBOOK.md#7-canonical-cryptoperiods-nist-sp-800-57-part-1-rev-5).

### 6.4 Class E — Temporary tokens

| Model.field                     | Generation                        | TTL                         | Validation                                   |
| ------------------------------- | --------------------------------- | --------------------------- | -------------------------------------------- |
| `AdminUser.passwordResetToken`  | `crypto.randomUUID()`             | 1 hour                      | Plaintext lookup; UUID v4 = 122 bits entropy |
| `CustomerUser.emailVerifyToken` | None: no code writes it           | `emailVerifyExpiry`         | None: no code looks it up                    |
| `CustomerUser.resetToken`       | `randomBytes(32).toString('hex')` | 1 hour                      | Plaintext lookup; 256 bits entropy           |
| `CustomerUser.inviteToken`      | `crypto.randomUUID()`             | 7 days, `inviteTokenExpiry` | Plaintext lookup                             |

The code issues three of these tokens today: `AdminUser.passwordResetToken`,
`CustomerUser.resetToken` and `CustomerUser.inviteToken`. They are not
"rotated" in the traditional sense — they expire and are discarded. Their
lifecycle is: issued by API → emailed to user once → consumed (single-use)
→ marked used or expired. There is no graceful window because there is no
long-lived value.

`CustomerUser.emailVerifyToken` is a column only: the schema has it, the
repository maps it into the entity on read
(`apps/api/src/infrastructure/repositories/PrismaCustomerUserRepository.ts:503`),
and `CustomerUser.markEmailVerified()`
(`packages/core/domain/src/entities/CustomerUser.ts:383`) clears it in
memory, but only a unit test calls that method, the repository's save does
not write the column, and no code issues the token or looks it up. The
dead-code ledger, [`docs/reports/UNUSED_CODE_INVENTORY.md`](../reports/UNUSED_CODE_INVENTORY.md),
has no row for it.

### 6.5 Class C — plaintext

Read from `infra/prisma/schema.prisma` on 2026-10-17. This section replaces the database secrets inventory, [`docs/security/SECRETS_DATABASE_INVENTORY.md`](https://github.com/edwardricardo/omni-post/blob/1a48bbf357fff7553159ba90002455f47181bf56/docs/security/SECRETS_DATABASE_INVENTORY.md), which was removed from the repository that day (git history keeps it; the link is its last version); its classes A, B, D and E are the tables above, and its gap list is closed or stale.

None of the credentials that inventory flagged as plaintext is stored that way today: `Channel.credentials`, `OidcConfiguration.clientSecret` and `ExternalNotificationConfig.webhookUrl` are envelope columns (`credentialsCiphertext`, `clientSecretCiphertext`, `webhookUrlCiphertext`, each with its key version), and `AdminSession` keeps only `refreshTokenHash`. Three kinds of value are still stored as written:

- `SamlConfiguration.idpCertificate`, a public X.509 certificate, by design;
- `WebhookSubscription.secretKey` and `WebhookSubscription.verifyToken`, the shared secrets of §6.3;
- the temporary tokens of §6.4, which are looked up as stored.

---

## 7. CI/CD secrets

Two sections: the current location (where the CI/CD secrets live today)
and the target location (where they will live after deployment-time
secret delivery is in place per the architecture in
[SECRETS_PRODUCTION_ARCHITECTURE.md](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_PRODUCTION_ARCHITECTURE.md)).
That production secrets architecture document was removed from the
repository on 2026-10-17; git history keeps it, and every link to it in
this document points at its last version.

### 7.1 Current state

CI is GitHub Actions. CI-only secrets and variables are stored in the
repository's Settings → Secrets and variables → Actions. The workflows in
`.github/workflows/` read the secrets and the repository variables listed
below; one of the secrets, `GITHUB_TOKEN`, is minted by GitHub. The command
that derives the list is
`rg -o -I 'vars\.[A-Z_]+|secrets\.[A-Z_]+' .github/workflows/*.yml | sort -u`.

| Secret                    | Kind              | Read by                                                                                                                                                         | Notes                                                                                                                                                                                                             | Owner    |
| ------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `GITHUB_TOKEN`            | Automatic         | `production-ci.yml`, step "Log in to Container Registry"; the reminder steps of `error-sites-stall.yml`, `maturity-reminder.yml` and `patched-dependencies.yml` | Minted by GitHub for each run; its scope is the `permissions` declared where it is used: `packages: write` for the registry login of `production-ci.yml`, `issues: write` in each of the three reminder workflows | GitHub   |
| `DEPENDENCY_UPDATE_TOKEN` | Repository secret | `dependency-updates.yml`: the checkouts and `peter-evans/create-pull-request` of the security and minor update jobs, and the step "Create major update issue"   | Pushes the dependency branches and opens their pull requests and issues; narrowing its scope is the plan row L-621 CI-PAT-SCOPE ([cross-cutting.md](../product/plan/cross-cutting.md))                            | operator |
| `SLACK_WEBHOOK`           | Repository secret | `dependency-updates.yml`, step "Notify team about dependency updates", as `SLACK_WEBHOOK_URL`                                                                   | Incoming-webhook URL of the Slack channel that receives the security-update notice                                                                                                                                | operator |

| Variable                        | Read by                                                                       | Notes                                                                                                                         | Owner    |
| ------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------- |
| `ADMIN_NEXT_PUBLIC_SENTRY_DSN`  | `production-ci.yml`, job `container-security`, through `SENTRY_DSN_BUILD_ARG` | The admin portal's browser DSN, passed to the image build as `NEXT_PUBLIC_SENTRY_DSN`; public, so a variable and not a secret | operator |
| `CLIENT_NEXT_PUBLIC_SENTRY_DSN` | `production-ci.yml`, job `container-security`, through `SENTRY_DSN_BUILD_ARG` | The client portal's browser DSN, passed the same way                                                                          | operator |

Container registry: the publication of the images (`api`, `workers`,
`admin`, `client`) to `ghcr.io` logs in with `GITHUB_TOKEN`, as the
workflow's actor, in the job `container-security` of `production-ci.yml`.
The login and the push run on every event but a pull request, and the job
declares `packages: write` for them. No registry credential is stored in
the repository.

No workflow reads any other secret or variable, so no CI job holds an
application runtime secret or a credential for a live external service.

For each name, what happens when it is unset, how to set it and how to
verify it: the table of
[GitHub repository variables and secrets](../deployment/DEPLOYMENT_CHECKLIST.md#github-repository-variables-and-secrets)
in the deployment checklist. Where the two disagree, the workflow decides.
None of these secrets has a procedure in the
[rotation runbook](./T0A_SECRETS_ROTATION_RUNBOOK.md).

Pre-commit guards (`gitleaks`, `secretlint`) run via husky and block any
secret-shaped string in a commit. Configuration files for these tools
are themselves not secrets and live in the repository.

### 7.2 Target state

Nothing in the tree describes the target secrets architecture any more:
the production secrets architecture document that did was removed from
the repository on 2026-10-17, and its last version,
[SECRETS_PRODUCTION_ARCHITECTURE.md](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_PRODUCTION_ARCHITECTURE.md),
is the record. In short, the target removes static long-lived secrets
from CI configuration and has CI read them from one central secret
store, which that document compared across six delivery patterns
(External Secrets Operator, SOPS with age, dotenvx, Doppler, the
1Password CLI and HashiCorp Vault) without choosing one. CI would reach
the store via:

- GitHub OIDC trust to the cloud secret manager (no static tokens in CI)
- Or: a CI-side CLI (`doppler run`, `op run`, `vault read`) that
  fetches secrets at job time
- Container registry push uses short-lived OIDC-issued credentials

The contract for the target state: zero plaintext secret values in
workflow YAML; every secret used by CI traces back to the central
target store.

---

## 8. Local-dev only secrets (NEVER in production)

These secrets exist purely to bootstrap a working development environment.
They must never be reused in any non-development environment.

### 8.1 Docker Compose service credentials

Read by [docker-compose.yml](../../docker-compose.yml) to parametrise
the local Postgres, MinIO, and Grafana containers. They are not loaded
by the API or workers.

| Env var                      | Service            | Notes                          |
| ---------------------------- | ------------------ | ------------------------------ |
| `POSTGRES_USER`              | Postgres container | Default `postgres`             |
| `POSTGRES_PASSWORD`          | Postgres container | Replace before any non-dev use |
| `POSTGRES_DB`                | Postgres container | Default `omnipostdb`           |
| `MINIO_ROOT_USER`            | MinIO container    | Default `minioadmin`           |
| `MINIO_ROOT_PASSWORD`        | MinIO container    | Replace before any non-dev use |
| `GF_SECURITY_ADMIN_USER`     | Grafana container  | Default `admin`                |
| `GF_SECURITY_ADMIN_PASSWORD` | Grafana container  | Replace before any non-dev use |

Production deployments use managed Postgres / object storage / Grafana
and do not consume these variables.

### 8.2 Admin bootstrap seed

| Env var          | Used by     | Notes                                                                                                         |
| ---------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| `ADMIN_PASSWORD` | Seed script | Required by the development seed, which takes no default; `pnpm start:platform` generates it for a new `.env` |

The development seed reads `ADMIN_PASSWORD` on every run, and every run sets the
administrator's password to it, as intended: the seed brings a development
database to a known state. It reads no administrator e-mail: the administrator
it writes is the fixed address `admin@omnipost.local`, and `ADMIN_EMAIL` is a
name nothing reads. The seed runs only when `NODE_ENV` is `development` or
`test`, or is unset, and refuses any other value, `staging` and an empty value
included. It creates no administrator in production: how the first one comes
to exist there is the row "The first admin user" of the
[deployment checklist](../deployment/DEPLOYMENT_CHECKLIST.md).

### 8.3 Bcrypt rounds

| Env var         | Default | Notes                                                                          |
| --------------- | ------- | ------------------------------------------------------------------------------ |
| `BCRYPT_ROUNDS` | 10      | Legacy parameter; the canonical password hashing path uses Argon2id (see §6.2) |

---

## Appendix A — Rotation cadence summary

Cryptoperiods consolidated from NIST SP 800-57 Part 1 Rev 5. Detailed
schedule template in
[T0A §7](./T0A_SECRETS_ROTATION_RUNBOOK.md#7-canonical-cryptoperiods-nist-sp-800-57-part-1-rev-5).

| Category                                                                            | Cadence                        | Rotation method                                                           |
| ----------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------- |
| Symmetric encryption key (KEK) — `PLATFORM_ENCRYPTION_KEY`, with its prior versions | 1 year                         | Re-wrap of all dependent ciphertexts using the version discriminator      |
| JWT signing keys — `JWT_*_SECRET`, `ADMIN_JWT_*_SECRET`, `CUSTOMER_JWT_SECRET`      | 90 days                        | Dual-key validity window; existing tokens stay valid until natural expiry |
| Session / cookie secrets — `COOKIE_SECRET`                                          | 90 days                        | Same dual-key window                                                      |
| Database password (embedded in `DATABASE_URL`)                                      | 1 year                         | Roll the DB role password, update env var, restart                        |
| Redis password (`REDIS_PASSWORD`)                                                   | 1 year                         | Same as DB                                                                |
| Storage credentials (`S3_*`, `DO_SPACES_KEY`, `DO_SPACES_SECRET`)                   | 1 year (cloud IAM convention)  | Provider-side rotation                                                    |
| Third-party API keys (`OPENAI_*`, `RESEND_*`, `STRIPE_*`, etc.)                     | 1 year                         | Provider-side rotation; update env var                                    |
| Provider OAuth client secrets                                                       | Provider-controlled (re-issue) | Re-issue in provider console; update env var                              |
| Hashed values (Class B)                                                             | N/A (re-hash on update)        | Transparent rehash via `needsRehash`                                      |
| HMAC / webhook signing (Class D)                                                    | 1 year                         | Regenerate locally, push to provider, update DB row                       |
| Temporary tokens (Class E)                                                          | Per-token TTL (no rotation)    | Issued and consumed; never long-lived                                     |

---

## Appendix B — STRIDE per credential class

Map of the database-storage classes to STRIDE threats and the canonical
mitigations.

| Class                               | Primary STRIDE threats                   | Canonical mitigation                                                                                                         |
| ----------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **A** — KEK-encrypted               | Tampering, Information Disclosure        | AES-256-GCM with AAD-bound `EncryptionContext` defeats both for any attacker without the KEK                                 |
| **B** — Hashed (Argon2id / SHA-256) | Spoofing, brute-force credential testing | Argon2id parameters from RFC 9106 second-recommended (m=64 MiB, t=3, p=4); SHA-256 sufficient for high-entropy lookup tokens |
| **D** — HMAC / signing              | Tampering, Repudiation                   | HMAC-SHA256 over the canonical payload; signature verification before action; audit log of every verification outcome        |
| **E** — Temporary tokens            | Elevation of Privilege                   | High-entropy generation (`crypto.randomUUID` / `randomBytes`); short TTL; single-use semantics                               |
| **C** — Plaintext (red flag)        | All five                                 | Should not exist; what remains is listed in [§6.5](#65-class-c--plaintext)                                                   |

---

## Appendix C — Compliance framework mapping

Which controls each secret category supports under SOC2 / PCI-DSS /
GDPR / HIPAA. Detailed compliance interpretation lives in
[SECRETS_BYOK_FEASIBILITY.md §7](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_BYOK_FEASIBILITY.md#7-compliance-benefits)
for the per-tenant case.

| Secret category                 | SOC2 (Trust Services Criteria) | PCI-DSS v4.0.1                    | GDPR                          | HIPAA Security Rule                    |
| ------------------------------- | ------------------------------ | --------------------------------- | ----------------------------- | -------------------------------------- |
| Master keys (§3)                | CC6.1, CC6.7                   | Req. 3.5, 3.6                     | Art. 32                       | §164.312(a)(2)(iv), §164.312(e)(2)(ii) |
| User passwords (§6.2 Class B)   | CC6.6                          | Req. 8.3                          | Art. 32                       | §164.308(a)(5)                         |
| OAuth tokens (§6.1 Class A)     | CC6.1, CC6.7                   | Req. 3 (if cardholder data flows) | Art. 32                       | §164.312(d)                            |
| Webhook signing (§6.3 Class D)  | CC6.7, CC6.8                   | Req. 4                            | Art. 32                       | §164.312(c)(1)                         |
| Temporary tokens (§6.4 Class E) | CC6.6                          | Req. 8                            | Art. 32                       | §164.308(a)(5)                         |
| Third-party API keys (§5)       | CC6.1                          | Provider-dependent                | Art. 28 (processor)           | §164.314(a)                            |
| Audit logging of secret access  | CC7.2, CC7.3                   | Req. 10                           | Art. 33 (breach notification) | §164.312(b)                            |

The audit-log row is implemented via `AuditService.logCredentialDecrypt`
in [apps/api/src/security/EncryptionService.ts](../../apps/api/src/security/EncryptionService.ts);
see [T0A §9](./T0A_SECRETS_ROTATION_RUNBOOK.md#9-decryption-audit-trail)
for the request-scoped enrichment via AsyncLocalStorage.

---

## Appendix D — Emergency procedures

Compromise-response runbook. For each scenario: detection signals,
immediate steps, verification, communication.

### D.1 Master key compromise

Signal: `PLATFORM_ENCRYPTION_KEY` appears in
logs, git history, screenshots, error messages, or external dump.

Immediate steps:

1. Generate a new key (`openssl rand -base64 32`).
2. Add it as the new active version (bump `keyVersion`); keep the
   compromised key in the prior-version map for the duration of re-wrap.
3. Run the re-wrap campaign for every Class A column
   (procedure: [T0A §3](./T0A_SECRETS_ROTATION_RUNBOOK.md#3-platform_encryption_key--special-consideration)).
4. Verify via the audit log that no decrypt operations happened with
   the compromised key after rotation.
5. Drop the compromised key from env once verification is complete.

If the runtime model has migrated to KMS-backed envelope encryption
(see [SECRETS_KMS_MIGRATION.md](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_KMS_MIGRATION.md)): the
procedure simplifies to "rotate the KEK in the KMS and run re-wrap";
the wrapped DEKs change, the data ciphertext stays.

### D.2 Single secret leak (env var)

Signal: a secret env var value is grepped from logs, git history,
issue tracker, or external dump.

Immediate steps:

1. Rotate the secret at the source (provider console, database role
   alter, key generation).
2. Update the runtime configuration with the new value.
3. Verify the leaked value no longer authenticates anywhere
   (revocation at the provider; password change verification in DB).
4. Audit recent usage of the leaked secret if the source supports it
   (Stripe events log, GitHub audit log, etc.).
5. If the leak is in git history, run a history purge
   ([T0A §4](./T0A_SECRETS_ROTATION_RUNBOOK.md#4-git-history-purge)).

### D.3 Customer credential compromise (Class A column)

Signal: a row of `Channel.credentials` or equivalent encrypted column
is suspected exposed (database dump, backup leak, decrypted audit
trail anomaly).

Immediate steps:

1. Revoke the credential at the provider (re-issue via developer
   console or API).
2. Mark the affected channel as needing reauth in the database; the
   tenant is forced through the reconnect flow on next use.
3. Notify the tenant (compliance: GDPR Art. 33 if personal data is
   exposed, contractual notification per SLA).
4. Audit recent provider-side activity attributable to the compromised
   credential.

### D.4 Database breach

Signal: unauthorised access to the production database is suspected or
confirmed.

Immediate steps:

1. Assume every Class A column is exposed if the master key is on the
   same host (current model) or if the KMS key was accessible from the
   compromised principal (KMS model).
2. Activate the master-key rotation procedure (D.1) with re-wrap.
3. Force a global session invalidation (rotate JWT signing keys per
   §4.3 with the dual-key window).
4. Force every tenant to reconnect every provider channel (treat all
   `Channel.credentials` rows as compromised).
5. Engage the compliance / legal channel for breach notification.
6. Cross-reference [T0A §6](./T0A_SECRETS_ROTATION_RUNBOOK.md#6-verification-checklist-post-rotation)
   verification checklist.

### D.5 Provider OAuth client secret compromise

Signal: `{PLATFORM}_CLIENT_SECRET` value is leaked.

Immediate steps:

1. Re-issue the client secret in the provider's developer console.
2. Update the env var in the runtime store.
3. Existing per-tenant OAuth tokens (`Channel.credentials`) remain valid
   because they are independent of the client secret; the client secret
   is only used during initial consent and refresh-token exchange.
4. Watch for refresh-token failures over the next refresh cycle and
   force tenant re-consent for any that fail.

### D.6 Contact

Emergency contact list and escalation path: [T0A Annex A](./T0A_SECRETS_ROTATION_RUNBOOK.md#annex-a--emergency-contact).

---

## Appendix E — Adding a new secret

Checklist for any contributor introducing a new secret.

1. **Add to the env schema.** Server-only secrets go in the `server`
   block of [apps/api/src/config/env.ts](../../apps/api/src/config/env.ts)
   (or the equivalent in the Next.js app under `apps/admin/lib/env.ts`
   / `apps/client/lib/env.ts`). Never expose a secret to the browser
   bundle — fitness function #17 enforces this for the Next.js apps.
2. **Add to `.env.example`.** Use the marker convention (`required`,
   `optional`, `conditional: X`, `default: X`).
3. **Classify.** Decide which section of this document the new secret
   belongs to: master key (§3), infrastructure (§4), third-party (§5),
   per-tenant DB-stored (§6), CI/CD (§7), or local-dev only (§8).
4. **Add a row to this document.** Pick the relevant table and include
   the env var name (or DB column), format, consumer, rotation cadence,
   and notes.
5. **Add a rotation entry.** If rotation is non-trivial (anything beyond
   "re-issue at the provider and update env var"), add a section to
   [T0A_SECRETS_ROTATION_RUNBOOK.md](./T0A_SECRETS_ROTATION_RUNBOOK.md).
6. **Classify it in §6.** If the secret is stored in the database,
   assign Class A / B / C / D / E and add the row to the matching table of
   [§6](#6-per-tenant-secrets-database-stored-encrypted).
7. **Verify the pre-commit guards.** `secretlint` and `gitleaks` run
   automatically; confirm the new secret pattern is detected if a
   plaintext value is accidentally staged.
8. **Update fitness functions if needed.** New secret patterns may
   warrant a new regex in the fitness suite documented in `CLAUDE.md`.

---

## Appendix F — Cross-references

- **Production deployment delivery** (where secrets live in production
  runtimes, ESO / SOPS / dotenvx / Doppler / Vault) → [SECRETS_PRODUCTION_ARCHITECTURE.md](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_PRODUCTION_ARCHITECTURE.md)
- **KMS migration** (envelope encryption, KEK / DEK model, four KMS
  options, re-wrap procedure) → [SECRETS_KMS_MIGRATION.md](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_KMS_MIGRATION.md)
- **BYOK feasibility** (per-tenant key isolation, three levels L1 / L2 /
  L3, schema impact, compliance benefits, implementation phases) →
  [SECRETS_BYOK_FEASIBILITY.md](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/security/SECRETS_BYOK_FEASIBILITY.md)
- **Rotation procedures** (per-secret step-by-step, NIST cryptoperiods,
  Argon2id parameters, decryption audit trail) →
  [T0A_SECRETS_ROTATION_RUNBOOK.md](./T0A_SECRETS_ROTATION_RUNBOOK.md)
- **Architecture overview** (env layer, t3-env, Zod validation, fitness
  functions for env access) → [../architecture/secrets-and-env.md](../architecture/secrets-and-env.md)
