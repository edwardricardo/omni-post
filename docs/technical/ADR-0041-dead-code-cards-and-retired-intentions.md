# ADR-0041: Dead-code decision cards — what each card retires, where each retired intention lives, and the product questions the mapping raised

- **Status**: Accepted
- **Date**: 2026-10-05 (cards C1 to C7 and C10, and the condition every deletion meets); 2026-10-06
  (the product questions PREG-1 to PREG-11)
- **Decision-makers**: Product Owner and Maintainer, held by one person ([GOVERNANCE.md](../GOVERNANCE.md)): the
  Maintainer for what each card retires, the Product Owner for the condition that keeps each
  intention, for card C10 and for the product questions
- **Consulted**: —
- **Informed**: —
- **Supersedes**: —
- **Superseded by**: —
- **Related**: [UNUSED_CODE_INVENTORY.md](../reports/UNUSED_CODE_INVENTORY.md) (the inventory the
  cards decide on); [the plan](../product/PLAN.md) (the deletion units DC-1 to
  DC-14 that carry these decisions out); [ADR-0034](ADR-0034-credential-model.md) decision 11 (the
  customer `ApiKey` slice, deleted by DC-13); [ADR-0029](ADR-0029-media-upload-limits.md) (type, size,
  format and duration of uploads; no ADR named malware scanning before PREG-7)

## Context

1. **Twelve cards on one inventory.** On 2026-10-05 the Product Owner and the Maintainer reviewed
   twelve decision cards on `docs/reports/UNUSED_CODE_INVENTORY.md`, re-measured that day on `main`
   `f47f9670`. The Maintainer decided C1 to C7 and the Product Owner C10 that day; C8, C9, C11 and
   C12 had their intention mapped and wait for the confirmation of both roles.
2. **The mapping.** Two read-only mappings extracted the intentions from the code itself (headers,
   exported types, Prisma fields) and crossed them with the planning documents of that day,
   `ADMIN_CUSTOMER_PARITY.md`, the normalization roadmap ([its last version](https://github.com/edwardricardo/omni-post/blob/3758be3ee3d4274bcc01582b437080732f50d11d/docs/architecture/NORMALIZATION_ROADMAP.md))
   and the ADRs: 178 capabilities. Of the 54 of
   C8 to C10, 17 already had a row, 14 had a nearby row that did not name them, 3 fall under "Never"
   and 20 had no row. Of the 124 of C1 to C7, C11 and C12, 53 are already met by live code, 17 had a
   row, 22 a partial row, 5 are declined by the canon and 27 had no row (14 with a drafted row and 13
   waiting for a product question).
3. **The state of the engine, measured in execution on 2026-10-05.** Until `8710327d` no channel
   published, because the workers did not decrypt the credentials the API writes (DEF-29; its PR 1
   merged that day as #429). Since that merge only Bluesky publishes, because the OAuth flow stores
   three generic fields and each adapter requires fields of its own network (DEF-36, whose redesign
   the Product Owner placed on 2026-10-05 as CRED-14 of the plan). Analytics
   ingestion persists nothing for any network (DEF-32). The provider code card C8 retires was never
   part of that engine: it is its unbuilt second half (deep analytics, in-network moderation, direct
   messages, stories, media processing, trends).
4. **The only live code that goes**, measured: the mislabelled HTTP series of `PerformanceMonitor`
   and its Redis write per request, which the metrics plugin replaces in the same change (DC-1); the
   Redis list of `recordLoginAttempt`, which nobody reads (DC-2); and the Redis `KEYS` over the whole
   keyspace on every post command, against a cache that is switched off (DC-5). In C8, the edit of
   `TikTokAdapter.ts` removes a hashtag path that does nothing as deployed and a promoted-content stub
   that only throws `NOT_IMPLEMENTED`: no behaviour change.
5. **Findings.** Crossing the cards and checking their leads found DEF-30 to DEF-38, defects of the
   code that runs, recorded in the plan. F5 and F6 (DEF-34 and DEF-35) amend the premise of
   C6 that ApiMetrics is a fed source; that is why the plan adds OBS-1 to OBS-4.
6. **The credential model.** On 2026-10-06, with the credential model (ADR-0034),
   the Maintainer also decided to delete the customer `ApiKey` slice, which adds the unit DC-13.

## Decision

1. **The condition before any deletion** (Product Owner, 2026-10-05). Every intention of the code is
   crossed with the plan, so the idea is safe and only its correct, up-to-date implementation
   is left to do. In the Product Owner's words: "What I want to keep is the essence of what was being
   attempted." The mapping, with the rows it added to the rest of the plan, completes the
   cross: each intention is served by cited live code, by a row of the plan or by an open question,
   which is never decided by omission.
2. **The cards.** Under the audit taxonomy (PLANNED, INFRASTRUCTURE_READY, LEGACY, DEAD_CODE), C1 to C7 are DEAD_CODE, confirmed by the
   Maintainer; C8, C9, C11 and C12 have their intention mapped and wait for the confirmation of the
   Product Owner and the Maintainer; C10 is PLANNED and is finished as BILL-30. No
   deletion unit starts before these decisions are on `main`, and the units of C8, C9, C11 and C12
   also wait for that explicit approval, given in the plan. Line counts are source / test,
   as the cards measured them; row IDs refer to the plan.

   | Card                                                    | What is retired                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Decision                                                                                                                                               | Where each intention lives                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
   | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | C1 — `PerformanceMonitor` and hooks that never run      | `apps/api/src/monitoring/performanceMonitor.ts` (532) and its two root hooks in `index.ts`; the metrics plugin is wrapped with `fastify-plugin` in the same change; ~550 / 752                                                                                                                                                                                                                                                                                                                                                                                                                                                        | A, 2026-10-05                                                                                                                                          | HTTP series of the metrics plugin (same change); OBS-1, OBS-2, OBS-3; §4.2.c; DEF-30 (the audit half); DEF-34                                                                                                                                                                                                                                                                                                                                                                                     |
   | C2 — security theatre on the request path               | in `auth/rbacMiddleware.ts`, `roleBasedRateLimit`, `auditPermissionAccess`, `debugPermissions` and `requireContextPermission`; `recordLoginAttempt` with its prefix and its two calls; the OpenAPI scheme `X-API-Key`; ~150 / ~225. Staying: `requirePermission` (live), `requireAllPermissions` and `requireOwnershipOrPermission` (for N-AUTH-3), and the 7 `config.rateLimit` blocks with `@fastify/rate-limit` and their test (atomic in AUTH-RL-1)                                                                                                                                                                               | A, 2026-10-05                                                                                                                                          | AUTH-RL-1 (closes L-26); DEF-30; N-AUTH-3, N-SEC-3.b; AUTH-AUDIT-1; live code: `GET /auth/permissions`, `RedisBruteForceAdapter` and `AuditLog`; PREG-1                                                                                                                                                                                                                                                                                                                                           |
   | C3 — security configuration declared and never applied  | the 6 non-password keys of `adminAuthConfig` that nothing reads, with their types; `OAUTH_ENCRYPTION_KEY` (schema, examples, catalogue, fixtures and its seeded row, by data migration); `BCRYPT_ROUNDS`, `ADMIN_EMAIL` and `REDIS_POOL_SIZE`; `validation/secureSchemas.ts` except `SecurityValidatedSchemas.password`. Staying: the 7 `passwordPolicy.*` keys and `PasswordSchema`, which N-SEC-6 decides                                                                                                                                                                                                                           | A′, 2026-10-05                                                                                                                                         | N-SEC-5.b; SEC-KEK-1; SEC-SSRF-1; N-SEC-6; AUTH-RL-1; live code: `RedisBruteForceAdapter`, `AdminUser.maxConcurrentSessions`, Argon2id, `security/inputValidation.ts` and API-TYPES-1                                                                                                                                                                                                                                                                                                             |
   | C4 — dead modules presented as the live defence         | `security/enhancedValidator.ts` (584), `security/credentialManager.ts` (450), `security/auditLogger.ts` (710), `monitoring/rateLimitingDashboard.ts` (550), `middleware/correlationMiddleware.ts` (128) and `packages/observability/opentelemetry/src/correlationTracking.ts` (521); 2943 / ~4140. `security/fileUploadValidator.ts` (653) stays for STOR-9                                                                                                                                                                                                                                                                           | A, 2026-10-05                                                                                                                                          | AUTH-OBS-1; AUTH-RL-1 (closes FN-010/FN-027); OBS-2, OBS-3; OBS-6; STOR-8, STOR-9; GDPR-3; live code: `security/inputValidation.ts`, `audit/auditService.ts` with its retention, and `request.id` (ADR-0013); PUBAPI-1 (PREG-1), PREG-5, PREG-7, PREG-8                                                                                                                                                                                                                                           |
   | C5 — parallel event and query infrastructure            | `apps/api/src/infrastructure/integration-events/` (10 files, 1027) with its tokens; the query half of the CQRS bus (`PostQueryGetList.ts`, `PostQuerySearchAnalytics.ts`, `PostQueryHandlers.ts`) and its cache; both `withCacheKey`, `generateCacheKey`, `invalidateQueryCache` and the 5 `invalidateCaches`; ~1780 / ~3330                                                                                                                                                                                                                                                                                                          | A, 2026-10-05                                                                                                                                          | N-COR-13 (made precise); live code: the outbox relay and `IntegrationEventDeliveryHandler`, the routes that call `@core` queries (ADR-0033) and `CachePort`                                                                                                                                                                                                                                                                                                                                       |
   | C6 — observability instruments with no data             | `@monitoring/circuit-breaker` (413) and its 3 consumers, `CircuitBreakerHealthChecker`, 8 of the 9 methods of `BusinessKPITracker` with its 12 instruments, `apps/api/src/health/healthMetrics.ts`, `AnalyticsInstrumentation`, the portals' telemetry and 3 accessors; ~1100 / ~920                                                                                                                                                                                                                                                                                                                                                  | A, 2026-10-05; amended by F5 and F6                                                                                                                    | OBS-1, OBS-4; BI-KPI-1; AUTH-OBS-1; DEF-34, DEF-35; BILL-19 (MRR); F2-API-4; FN-025; live code: the breaker of `external-apis` and Sentry in both portals; PREG-5                                                                                                                                                                                                                                                                                                                                 |
   | C7 — inert schema                                       | one migration: `AdminLoginAttempt`, `AdminUserPermission` and `AdminRoleHistory` with their inverse relations in `AdminUser`; `ContentVersion.approvedAt` with its index and its twin `approvedBy` (F7); `TemplateComponent.isReusable` with its index; `OutboxInbox`; ~80 schema lines and 17 indexes. `ConsentRecord` stays: LEGAL-1 decides it                                                                                                                                                                                                                                                                                     | A, 2026-10-05                                                                                                                                          | AUTH-AUDIT-1; LEGAL-1 (made precise); live code: `AuditLog` (`LOGIN_FAILURE`, `USER_LOGIN`, `USER_ROLE_UPDATED`), the approval aggregate, `TemplateComponentUsage` and the idempotent consumers; PREG-2, PREG-3, PREG-4, PREG-6                                                                                                                                                                                                                                                                   |
   | C8 — provider and media features never published        | six groups of `packages/providers/facebook/src` (5654, no tests); 4108 lines of TikTok in 12 files, with edits in `TikTokAdapter.ts` and `apiClient.ts`; the Instagram UI (3373) with the tables `InstagramStoryProject` and `InstagramStory`; `apps/api/src/video/` (2287) with the tables `VideoProcessingJob` and `VideoSegment`; 15 422 source and 194 schema / 10 406 test                                                                                                                                                                                                                                                       | intention mapped; waits for the approval of the Product Owner and the Maintainer (recommendation: B, delete everything that never ran)                 | F2-API-12 to F2-API-17, F2-WRK-4, F2-WRK-5, F2-CLI-6 to F2-CLI-8 and the amendment of F2-WRK-3 (the areas A-ANALYTICS, A-CONTENT and A-ENGAGE); F3-API-10 to F3-API-12, F3-WRK-4, F3-CLI-4 and the amendments of F3-API-7, F3-API-8, F3-API-3 and F1-CLI-5 (the areas A-ANALYTICS, A-CONTENT and A-PLATFORMS); "Never" (PLAN.md §What the product does not build); STOR-6, STOR-7, STOR-9; DEF-31, DEF-33; already covered: F2-API-4, F2-API-6, STOR-8, STOR-11, `OAUTH-REFRESH-UNWIRED`; PREG-11 |
   | C9 — templates, versioning and editors                  | the twin `/dashboard/content/templates` (1318), the versioning of `packages/ui` (1995), `TipTapContentEditor` and `ValidationContentEditor` (641) and the tables `TemplateCommit` and `TemplateCollaboration`; `/dashboard/templates` stays and enters the menu; 3954 source and 40 schema (93 if A/B is retired), no tests                                                                                                                                                                                                                                                                                                           | intention mapped; waits for the approval of the Product Owner and the Maintainer (recommendation: A, with the A/B decision inside TEMPLATE-AB-MEASURE) | CONTENT-VERSION-UI and TEMPLATE-AB-MEASURE; TEMPLATE-COLLAB; the amendment of F2-API-3; live code: `/dashboard/templates`, `VariableInserter.tsx`, `TemplateVersion`, `TipTapEditor.tsx` and `ClientContentEditor.tsx`                                                                                                                                                                                                                                                                            |
   | C10 — referral program                                  | nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | A (finish it), 2026-10-05                                                                                                                              | BILL-30, after the payment decisions; its deletion inventory is void                                                                                                                                                                                                                                                                                                                                                                                                                              |
   | C11 — backend and packages with no consumer nor promise | `posts/optimizedPostsRoutes.ts`, `analytics/engagementPredictor*.ts` (4), `infrastructure/billing/paymentAdapterFactory.ts` (already decided by BILL-5), `content/SyncScheduler.ts`, `packages/adapters/db-prisma/src/cached.ts`, `providers/instagram/src/schedulingService.ts`, `providerConstraintValidator.ts`, `providerCapabilityManager.ts`, 10 of the 12 exports of `packages/api-common/src/schemas.ts` (`IdSchema` stays), 4 of the 7 helpers of `providers/shared/src/helpers.ts`, `playlistAnalyticsHelpers.ts` and the 6 events of `Campaign.ts`; `InMemoryTokenBucketRateLimiter` moves to the tests; ~4650 / ~3150     | intention mapped; waits for the approval of the Product Owner and the Maintainer (recommendation: A)                                                   | PROVIDER-CAPS-DRIFT (SMELL-23); BILL-5; N-COR-13 (campaign events); ARCH-20; FN-009, FN-023, FN-025; the canon declines the per-network scheduler and the accessors (ARCHITECTURE_CANON §Dependency Injection); live code: `postRoutes` with `autoCachePlugin`, `PredictOptimalTimingUseCase`, `SyncEngineBase`, `CachePort`, the saga with `publishWorker`, the client's per-network limits and `providerConfig.ts`; PREG-9                                                                      |
   | C12 — frontend and configuration leftovers              | in `apps/client`, `analyticsClient.ts` and 5 facade methods, `addPostMedia`, `createPostThread` and `getPostThread`, `useSagaStatus` and `useStartPostPublishingSaga`, and the menu link to `/dashboard/queue`; in `apps/admin`, `assignPermission` and `revokePermission` of `rbacClient`, `authClient.ts`, `healthClient.ts`, `getAccountProjects`, the RBAC read trio, `notificationStore.ts`, `useContentLibrary.ts` and the page `/security/rbac`; the job `cleanup-preview-environments`, `.markdownlint.json`, `zod-to-json-schema` (`@fastify/websocket` already left, see DC-12); ~550 + ~70 of configuration + 1 dependency | intention mapped; waits for the approval of the Product Owner and the Maintainer (recommendation: A)                                                   | FE-BE-CONTRACT-BREAKS; SMELL-45/46; F2-CLI-3; F2-CLI-5; SETTINGS-HUB, which the settings link points to instead of being deleted; N-AUTH-1; K8S-1; live code: `setRolePermissions`, the login Server Action, `/health/*`, `/auth/permissions`, `RbacManager`, Prettier with lychee, and `fastify-type-provider-zod`; PREG-10                                                                                                                                                                      |

3. **The ledger: retired code → intention → where it lives**, as recorded at
   `32e38081`; "live" names code that already serves the intention.

   | Retired code (card)                                                       | Intention                                                                                                                               | Where it lives                                                                                                          |
   | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
   | `monitoring/performanceMonitor.ts` (C1)                                   | latency, errors and percentiles per endpoint; alerts; health; dashboard                                                                 | HTTP series of the metrics plugin (same change); DEF-34; OBS-1; §4.2.c; OBS-2; OBS-3                                    |
   | hook `auditPlugin` (C1; left the tree, #1130)                             | an audit row per authenticated request                                                                                                  | DEF-30, the requirement to build it from zero                                                                           |
   | `roleBasedRateLimit` (C2)                                                 | quotas per role                                                                                                                         | AUTH-RL-1 (closes L-26)                                                                                                 |
   | `auditPermissionAccess` (C2)                                              | audit of permission checks                                                                                                              | DEF-30                                                                                                                  |
   | `requireContextPermission` (C2)                                           | permission per context or project                                                                                                       | N-AUTH-3, N-SEC-3.b                                                                                                     |
   | `debugPermissions` (C2)                                                   | see the effective permissions                                                                                                           | live: `GET /auth/permissions`                                                                                           |
   | `recordLoginAttempt` (C2)                                                 | record of login attempts                                                                                                                | live: `RedisBruteForceAdapter` and `AuditLog`; AUTH-AUDIT-1 (customer)                                                  |
   | OpenAPI scheme `X-API-Key` (C2)                                           | machine authentication by key                                                                                                           | PUBAPI-1 and PUBAPI-2 (PREG-1); F2-API-9; DEF-7                                                                         |
   | 6 keys of `adminAuthConfig` (C3)                                          | lockout, login quota, sessions, MFA per role                                                                                            | live: brute force and `maxConcurrentSessions`; AUTH-RL-1; N-SEC-5.b                                                     |
   | `OAUTH_ENCRYPTION_KEY` (C3)                                               | a key-encryption key of its own for the OAuth tokens                                                                                    | SEC-KEK-1                                                                                                               |
   | `secureSchemas.ts` except the password (C3)                               | a Zod security catalogue; restricted URLs                                                                                               | live: `inputValidation.ts`; API-TYPES-1; SEC-SSRF-1                                                                     |
   | `BCRYPT_ROUNDS`, `ADMIN_EMAIL`, `REDIS_POOL_SIZE` (C3)                    | hash cost, seed admin, Redis pool                                                                                                       | live: Argon2id, `seed.ts:787` and `setupServices.ts:626-643`; L-546                                                     |
   | `security/enhancedValidator.ts` (C4)                                      | injection detection and sanitizing                                                                                                      | live: `inputValidation.ts` and `api_security_threats_total`                                                             |
   | `security/credentialManager.ts` (C4)                                      | key life cycle; scheduled rotation; grace window                                                                                        | PUBAPI-1 (PREG-1: expiry chosen at creation and a 7-day overlap on rotation)                                            |
   | `security/auditLogger.ts` (C4)                                            | audit with real-time alerts and retention                                                                                               | live: `auditService` and its retention; AUTH-OBS-1; GDPR-3                                                              |
   | `monitoring/rateLimitingDashboard.ts` (C4)                                | telemetry, alerts and dashboard of the limiter                                                                                          | AUTH-RL-1; OBS-2; §4.2.c (closes FN-010/FN-027)                                                                         |
   | `middleware/correlationMiddleware.ts`, `correlationTracking.ts` (C4)      | correlation id; tenant in the spans; user journeys                                                                                      | live: `request.id` (ADR-0013); OBS-3; PROD-ANALYTICS-1 (PREG-5)                                                         |
   | `security/fileUploadValidator.ts` (C4; not retired, moves to STOR-9)      | real signature, size, dimensions, anti-malware                                                                                          | STOR-8 (with dimensions), STOR-9, STOR-10, STOR-11; STOR-14 (PREG-7)                                                    |
   | `infrastructure/integration-events/` (C5)                                 | publishing and consuming, schema registry, upcasting                                                                                    | live: outbox and `IntegrationEventDeliveryHandler`; N-COR-13 (made precise)                                             |
   | query half of CQRS, its cache, `withCacheKey` and `generateCacheKey` (C5) | cached reads                                                                                                                            | live: routes that call `@core` (ADR-0033) and `CachePort`                                                               |
   | `@monitoring/circuit-breaker`, `CircuitBreakerHealthChecker` (C6)         | breaker state and alerts                                                                                                                | live: the breaker of `external-apis`; OBS-4                                                                             |
   | `BusinessKPITracker`, every method (C6)                                   | business KPIs, publications, sessions, quality, retention, system health                                                                | BILL-19 (MRR); BI-KPI-1; AUTH-OBS-1; F2-API-4; FN-025; PROD-ANALYTICS-1 (PREG-5); DEF-35; OBS-1; F2-API-12              |
   | `health/healthMetrics.ts` (C6)                                            | system health as metrics                                                                                                                | OBS-1                                                                                                                   |
   | `AnalyticsInstrumentation`, span helpers, portals' telemetry (C6)         | product analytics; telemetry; the account on a span                                                                                     | PROD-ANALYTICS-1 (PREG-5); OBS-3; live: Sentry                                                                          |
   | `AdminLoginAttempt` (C7)                                                  | login forensics                                                                                                                         | live: `AuditLog` and brute force; AUTH-AUDIT-1; AUTH-RISK-1 (PREG-2)                                                    |
   | `AdminUserPermission` (C7)                                                | per-administrator permissions with expiry                                                                                               | SUPPORT-ACCESS-1, BREAKGLASS-1, ADM-JIT-1 (PREG-3)                                                                      |
   | `AdminRoleHistory` (C7)                                                   | role history                                                                                                                            | live: `USER_ROLE_UPDATED`                                                                                               |
   | `ContentVersion.approvedAt` and `approvedBy` (C7)                         | date and author of a version's approval                                                                                                 | live at post level (approvals); APPROVAL-1 (PREG-4)                                                                     |
   | `TemplateComponent.isReusable` (C7)                                       | reusable component                                                                                                                      | live: `TemplateComponentUsage`                                                                                          |
   | `OutboxInbox` (C7)                                                        | consumer idempotency                                                                                                                    | live: idempotent consumers; the canon is corrected in DC-7                                                              |
   | `facebook/src/features/community.ts` and `communityTypes.ts` (C8)         | read and answer comments; moderate in the network; direct messages; message templates; response metrics                                 | live: the adapter's comments and replies; F2-WRK-3 (amended), F2-WRK-5, F2-API-16, F2-CLI-7, F2-API-15                  |
   | `facebook/src/features/events.ts` and `eventTypes.ts` (C8)                | Facebook events                                                                                                                         | "Never" (Facebook events, PLAN.md §What the product does not build; PREG-11)                                            |
   | `facebook/src/features/shop*.ts` (C8)                                     | shop, catalogue and product tagging                                                                                                     | "Never" (shop and catalogue in the networks, PLAN.md §What the product does not build)                                  |
   | `facebook/src/analytics/insights*.ts` (C8)                                | audience, performance per post and of video, peak and drop alerts, competitors                                                          | F2-API-12, F2-WRK-4, F2-API-13, F2-API-14, F2-API-6; live: best time                                                    |
   | `facebook/src/analytics/marketing*.ts` (C8)                               | ad reports, attribution and reach estimates; ad recommendations                                                                         | F3-API-7 and F3-API-8 (amended); "Never" (full ad management)                                                           |
   | `facebook/src/media/videoProcessor*.ts` (C8)                              | transcode, trim, subtitles, covers, templates per placement                                                                             | F3-WRK-4, F3-API-11, F3-API-12, F1-CLI-5 (amended)                                                                      |
   | `tiktok/src/authService.ts` (C8)                                          | Login Kit v2; revoke the token                                                                                                          | live: the OAuth of `providerOAuthConfigs.ts` and `OAUTH-REFRESH-UNWIRED` (TikTok v2); DEF-33                            |
   | `tiktok/src/videoProcessor*.ts` (C8)                                      | specification compliance, optimization and video templates                                                                              | STOR-8, STOR-11; F3-WRK-4; F1-CLI-5 (amended)                                                                           |
   | `tiktok/src/contentAnalyticsClient.ts` (C8)                               | video and profile metrics, competitors, hashtags                                                                                        | F2-API-12, F2-WRK-4, F2-API-13, F2-API-6                                                                                |
   | `tiktok/src/researchApiClient.ts` (C8)                                    | native trends, content gaps and viral patterns                                                                                          | F3-API-3 (amended)                                                                                                      |
   | `tiktok/src/marketingApiClient.ts` (C8)                                   | ad, audience and creative reports; promotion                                                                                            | F3-API-7 and F3-API-8 (amended)                                                                                         |
   | `tiktok/src/hashtag*.ts` (C8)                                             | hashtag strategy and recommendations; branded challenges                                                                                | F2-API-17, F2-CLI-8; "Never" (branded hashtag challenges)                                                               |
   | Instagram UI with `InstagramStoryProject` and `InstagramStory` (C8)       | story editor and scheduling, interactive elements and story metrics; validation and thumbnails on upload; video splitting               | F3-API-10, F3-CLI-4, F2-API-12, F3-WRK-4, STOR-11; DEF-31                                                               |
   | `apps/api/src/video/` with `VideoProcessingJob` and `VideoSegment` (C8)   | transcoding, resumable chunked upload, covers and cover variants                                                                        | F3-WRK-4, STOR-9 (amended), F3-API-12                                                                                   |
   | the twin `ContentTemplates.tsx` and `components/content/templates/` (C9)  | template library, variables and automations                                                                                             | live: `/dashboard/templates` and `VariableInserter.tsx`; F2-API-3 (amended)                                             |
   | versioning of `packages/ui` (C9)                                          | version history of a post                                                                                                               | CONTENT-VERSION-UI                                                                                                      |
   | `TipTapContentEditor`, `ValidationContentEditor` (C9)                     | rich text; per-network validation while writing                                                                                         | live: `TipTapEditor.tsx`; the composer shows no per-network result: COMPOSER-SHOWS-NO-PER-NETWORK-VALIDATION-RESULT     |
   | `TemplateCommit` (C9)                                                     | Git-style template versions                                                                                                             | live: `TemplateVersion`                                                                                                 |
   | `TemplateCollaboration` (C9)                                              | collaborators per template                                                                                                              | TEMPLATE-COLLAB                                                                                                         |
   | `TemplateUsageEvent`, `TemplateAnalytics` (C9)                            | template usage and A/B results                                                                                                          | TEMPLATE-AB-MEASURE; the tables left although A/B testing stays                                                         |
   | nothing (C10 is not deleted)                                              | referral code, attribution, conversion and reward                                                                                       | BILL-30                                                                                                                 |
   | C11, if the Product Owner and the Maintainer approve the card             | fast endpoints, prediction, synchronization, repository cache, per-network scheduler, validators, helpers, playlists, campaign events   | mostly live; SMELL-23; FN-023, FN-025; N-COR-13; the canon declines the per-network scheduler and the accessors; PREG-9 |
   | C12, if the Product Owner and the Maintainer approve the card             | facade clients, saga hooks, links, loose permissions, notifications and content in Admin, preview cleanup, markdownlint, one dependency | FE-BE-CONTRACT-BREAKS; SMELL-45/46; F2-CLI-3; F2-CLI-5; SETTINGS-HUB; N-AUTH-1; K8S-1; ADM-NOTIF-1 (PREG-10)            |

4. **The product questions** (Product Owner, 2026-10-06, recorded in #433): the 13 capabilities with
   no row that depended on a product decision, grouped in ten questions, plus card C8's proposal for
   the "Never" line. None was decided by omission: PREG-4 and PREG-9 were decided directly, and the
   other nine after researching what the category leaders do and what standards and regulators ask
   for (Rationale 4).
   - **PREG-1 — which credential authenticates the public API** (option A). Scoped API keys now, on
     the live `IntegrationApiKey` pattern: an expiry chosen at creation, rotation with an overlap of
     up to 7 days, and immediate revocation; and OAuth 2.1 for third-party applications once a
     consumer exists. The scheduled rotation is replaced by the expiry at creation, the grace window
     is the overlap, and the per-key limits are the quota of stage 2 of AUTH-RL-1. → PUBAPI-1 and
     PUBAPI-2; the customer `ApiKey` slice is deleted with DC-13 (decision D4 of the
     credential model).
   - **PREG-2 — risk-based login** (option B). A known-device cookie, email verification of a new
     device, a notice of every new sign-in, and MFA that the account owner can require for the whole team,
     with no risk-scoring engine. → AUTH-RISK-1.
   - **PREG-3 — per-administrator permissions with expiry** (option B). The roles stay, and time
     bounds apply where they protect something: a support grant to a tenant's data, and watched
     emergency accounts, with just-in-time elevation recorded for later. → SUPPORT-ACCESS-1,
     BREAKGLASS-1 and ADM-JIT-1.
   - **PREG-4 — whether an edit after approval reopens the approval.** An edit after the approval
     requires a new approval; the approval is bound to the version of the content. The Product Owner
     decided it without market research (engram 1309). → APPROVAL-1.
   - **PREG-5 — product analytics** (option B). Product events of our own, emitted from the server
     (feature adoption, journeys, usage retention), with no SDK in the browser, and cookieless
     analytics on the marketing site; the legal basis is set in LEGAL-1 and LEGAL-3 before the first
     event. → PROD-ANALYTICS-1.
   - **PREG-6 — consent capture** (option B). Consent is decided inside the legal flow: LEGAL-1 first
     inventories the purposes and their legal bases; the acceptance of the terms, the privacy notice
     and the DPA is recorded per version as contractual evidence, not as consent; and `ConsentRecord`
     stays only if a purpose based on consent exists. → LEGAL-5.
   - **PREG-7 — malware scanning and quarantine of uploads.** Option B as the default behaviour —
     ClamAV over the uploaded documents inside `verifyUpload`, and images re-encoded without
     metadata — plus a neutral scanning port with the cloud adapters written now, "the same way as the
     KMS" (decision D3 of the credential model): a switch validated at boot, ClamAV as the real
     adapter in docker-compose, and the AWS and Azure adapters written from their official
     documentation, marked uncertified until their first live run. Never the public VirusTotal API,
     whose terms forbid commercial use. → STOR-14 and STOR-15.
   - **PREG-8 — an emergency mode of the limiter** (option B). There is no emergency mode of the
     limiter inside the application, which goes to the "Never" line; the answer to an
     attack is an edge runbook (WAF, or the CDN's under-attack mode, once one exists) plus the
     per-route switch and the shadow launch inside AUTH-RL-1. → AUTH-RL-1 and the
     "Never" line ([PLAN.md](../product/PLAN.md) §What the product does not build).
   - **PREG-9 — recommending networks for a piece of content, and optimizing YouTube playlists.** Yes,
     both, at low priority, as differentiation work. The Product Owner decided it without market research (engram
     1309). → F3-API-13
     and F3-API-14.
   - **PREG-10 — Admin surfaces** (option B): a notification centre (already open as question 4 of
     `ADMIN_CUSTOMER_PARITY.md` §7) and a content library over the tenants' posts (a cross-tenant
     read through `withSystemContext` with audit, question 6 of the same section). Admin gains a
     notification centre, and there is no cross-tenant content library: staff see a tenant's content
     only with the support grant of PREG-3. → ADM-NOTIF-1 and SUPPORT-ACCESS-1
     (both in the area A-ADMIN-OPS); it closes questions 4 and 6 of `ADMIN_CUSTOMER_PARITY.md` §7.
   - **PREG-11 — card C8's "Never" proposal for Facebook events** (create, edit, cancel, invite and
     manage attendance) (option A). Facebook events go to the "Never (unless the ICP pivots)" line,
     with its review condition. → the "Never" line.

   The questions as they were asked, with the facts each one stood on:
   - PREG-1: the customer `ApiKey` slice stores per key `permissions`, `rateLimit` and a
     `rotationSchedule` in cron format (`schema.prisma:1060-1065`) that nothing applies (F9: the API
     accepts and stores `rotationSchedule`, `apiKeyRoutes.ts:39,137`); the live machine path is
     `IntegrationApiKey` (`zap_`/`mak_`) for Zapier and Make; the canon of the public API and of MCP is
     OAuth 2.1 (PUBAPI-2). It asked for the credential and, with it, the
     scheduled rotation, a grace window on rotation and the per-key limits. Card C2 had already sent
     the `ApiKey` slice (~869 lines) to the product-pass gate.
   - PREG-2: risk scoring, geolocation and new-device detection; today there are counters, lockout, a
     CAPTCHA signal and audit.
   - PREG-3: time-bound elevation and emergency access beyond the roles; customers already have a
     per-project permission planned, administrators only roles.
   - PREG-4: an approval bound to a version; `ContentVersion.approvedBy` is inert too (F7).
   - PREG-5: feature adoption, user journeys and usage retention, and on which legal basis or consent;
     it relates to LEGAL-1 and LEGAL-3 (a new SDK and new cookies).
   - PREG-6: `ConsentRecord` is kept; decided inside LEGAL-1.
   - PREG-7: no ADR named it; ADR-0029 covers type, size, format and duration.
   - PREG-8: global hardening under attack; low priority.
   - PREG-9: low priority.
   - PREG-11: the Meta events API is restricted (to check in the provider's documentation); the plan
     had no row for events in any direction, and `facebook/src/features/event*.ts` was the only
     intention of C8 with no owner, decided together with that card's approval.

5. **Still open outside this mapping, unchanged:** FN-023 and FN-025 (engagement prediction and the
   AI quality fields), the quota figures per role or plan that stage 2 of AUTH-RL-1
   needs (`docs/features/auth-rate-limit-integrity/design.md:379`), and the KPI set of BI-KPI-1.

## Rationale

1. **The essence is kept, the code is not.** The condition of decision 1 is the Product Owner's
   reason for the whole set: the idea stays safe, so only its correct, up-to-date implementation is
   left to do, and the code that attempted it can go.
2. **C8 never ran.** The provider code it retires was never part of the publishing engine: it is the
   engine's unbuilt second half, and its intention stays in the rows of the plan (Context 3). The
   recommendation for C8 is to delete everything that never ran.
3. **What C6 measured was not fed.** F5 and F6 showed that ApiMetrics is not a fed source, so the
   alerts and panels of §4.2.b are built on series some source feeds (OBS-1 to OBS-4).
4. **The product questions follow the market canon and the regulators**, researched for nine of them
   (`preg-market-canon.md`):
   - PREG-1: two tiers coexist — revocable keys of the account owner for their own scripts (Buffer, Agorapulse,
     Metricool, Planable) and OAuth with an authorization code for third-party applications (Buffer,
     with PKCE required; Hootsuite; Sprout Social); no leader rotates a customer's keys on a calendar,
     and Stripe keeps a rotated key for up to 7 days (Stripe's API key documentation).
   - PREG-2: Buffer, Hootsuite and Later verify an unknown device or location by email and notify
     every new sign-in; Sprout Social requires two-step verification for everyone and Agorapulse lets
     the account owner require it; a numeric risk score is an enterprise add-on of identity providers (Auth0
     Adaptive MFA), and NIST SP 800-63B-4 treats risk signals as optional and notices of account
     events as mandatory (§4.6).
   - PREG-3: the cloud uses just-in-time elevation with expiry, justification, approval, MFA and
     audit (Microsoft Entra PIM, Google Privileged Access Manager, AWS; NIST SP 800-53 AC-2(2) and
     AC-6) and watched emergency accounts (Microsoft), while the category leaders only publish least
     privilege and periodic access reviews (Hootsuite).
   - PREG-5: the leaders that declare their providers use third-party client-side product analytics
     behind cookie consent (Sprout Social's subprocessor list names FullStory, Intercom, Mixpanel,
     Pendo and Segment), and the regulators place under art. 5(3) of ePrivacy the client code that
     sends data processed on the device to the server (EDPB, guidelines 2/2023, ¶53); the option
     chosen is the strictest variant, not the market median.
   - PREG-6: Hootsuite and Sprout Social incorporate their DPA into the terms by reference, and the
     GDPR asks for consent to be recorded only where it is the legal basis and never in the same
     click as the acceptance of the terms (art. 7(4); EDPB, guidelines 05/2020, ¶81 and ¶108).
   - PREG-7: upload platforms scan by default (Uploadcare with ClamAV, Filestack; an add-on in
     Cloudinary), AWS and Azure scan on upload (GuardDuty Malware Protection for S3, Defender for
     Storage), and OWASP's file upload cheat sheet asks for antivirus or CDR on documents and for
     re-encoding images, while no category leader documents it.
   - PREG-8: the attack mode lives at the edge (Cloudflare calls "I'm Under Attack" one of the last
     resorts; Sprout Social uses Cloudflare and AWS WAF), and inside the application the canon is to
     shed load by criticality with switches (Stripe, "Scaling your API with rate limiters"; Google
     SRE, "Handling Overload"), while the leaders only expose a content pause, which OmniPost already
     has as crisis mode.
   - PREG-10: operator consoles have an alert centre (Google Workspace) and per-user notice
     preferences (Stripe), and no reference platform gives staff permanent access to customer content
     (Microsoft Customer Lockbox, approved, 4 h at most and audited; Google Access Transparency;
     Hootsuite, whose support enters only to resolve a ticket; GDPR, arts. 28, 29 and 32(4)).
   - PREG-11: in Graph API v26.0, consulted on 2026-10-06, creating, updating or deleting an event
     answers "You can't perform this operation on this endpoint", reading a page's events is reserved
     to Facebook Marketing Partners and no permission manages page events, and Buffer's list of
     Facebook post types does not include events.

## Alternatives Considered

- **Delete the inventory without crossing the intentions.** Rejected by decision 1: the essence of
  what the code attempted would be lost with it.
- **C10, delete the referral program.** Rejected: it is finished as BILL-30, and its deletion
  inventory is void.
- **C3, option A** of the card (`dead-code-decisions.md`,
  `/root/.claude/omnipost-tools/research-2026-10-05/`, outside the repository; the plan records only
  the A′ decision, as DC-3): delete every unread declaration, the 7 `passwordPolicy.*` keys and
  `PasswordSchema` among them. Replaced by A′, which keeps those for N-SEC-6 to decide.
- **PREG-1, scheduled rotation by calendar.** Replaced by the expiry chosen at creation (Rationale 4).
- **PREG-2, a risk-scoring engine.** Rejected: notices and device verification instead.
- **PREG-5, third-party client-side product analytics behind cookie consent**, the market median.
  Rejected for the strictest variant.
- **PREG-7, the public VirusTotal API.** Never: its terms forbid commercial use.
- **PREG-8, an in-application emergency mode of the limiter.** Rejected: it goes to the "Never" line.
- **PREG-10, a cross-tenant content library in Admin.** Rejected: staff see a tenant's content only
  with the support grant of PREG-3.
- **C11, a per-network scheduler and accessors.** Declined by the canon (
  ARCHITECTURE_CANON §Dependency Injection).

## Consequences

**Positive**

- Each retired intention has one named home: live code, a row of the plan or an open question.
- The deletion units DC-1 to DC-14 of the plan carry out these decisions; each updates its
  rows of `docs/reports/UNUSED_CODE_INVENTORY.md` in the same pull request.

**Negative / costs**

- The four cards that waited for an approval (C8, C9, C11 and C12) are decided: C12 left with #1126,
  C9 with #1128, and the code of C8 and C11 that DC-8 and DC-11 still held with #1130.

## Amendment of 2026-12-03: code no production file uses leaves the tree

1. **The rule.** By the Maintainer's decision of 2026-12-03, code that no production file uses
   leaves the tree and is written again when it is needed, with its intention kept in a row of
   the plan.
2. **What no longer holds.** The clauses of this ADR that keep unreached code for a later feature
   no longer hold.
3. **`PasswordSchema`.** It left on 2026-12-03 with the other schemas of `packages/api-common`
   that nothing read. Its policy, at least 8 characters, one uppercase letter and one digit, is
   in the row N-SEC-6, which the customer password policy starts from.
4. **The other kept items.** They leave in their own pull requests. Of card C11, the engagement
   predictor (`analytics/engagementPredictor*.ts` and the types module only they imported),
   `providerConstraintValidator.ts` and `providerCapabilityManager.ts` left with #1057. Of card
   C4, `security/auditLogger.ts` left with #1059, its intentions in DEF-30, AUTH-OBS-1 and GDPR-3,
   and so did `security/fileUploadValidator.ts`, which this record kept for STOR-9: its intention
   is in STOR-9 and its dimension cap in STOR-8. Of card C3, `validation/secureSchemas.ts` left
   whole with #1059, `SecurityValidatedSchemas.password` included, and with it the dependency
   `validator`: its password policy is in the row N-SEC-6 and its restricted URLs in SEC-SSRF-1.
   `auth/oauth/OAuthTokenRefresher.ts`, on no card, left with #1059 too, its intention in
   OAUTH-REFRESH-UNWIRED. On no card either, the generated API types
   (`packages/shared/src/api-generated/`), their generator (`scripts/generate-api-types.ts` with
   `openapi-ts.config.ts`), the script `generate:api-types` and the dependency
   `@hey-api/openapi-ts` left with #1060, and a committed route table, `apps/api/route-table.json`,
   took the one use a test made of them: the intention of a typed client is in API-TYPES-1 and
   API-TYPES-2. Of card C4, `monitoring/rateLimitingDashboard.ts` left with #1062, its intentions
   in AUTH-RL-1, OBS-2 and OBS-6, and so did `middleware/correlationMiddleware.ts`, its intention
   in CORRELATION-ID-HOOKS-CONTRADICT-DECISION-2-10, where the live `request.id` serves it. Of card
   C6, `health/healthMetrics.ts` left with #1062, its intention in OBS-1. Of card C11,
   `content/SyncScheduler.ts` left with #1062, its intention in DC-11. The `SyncEngine` that held
   the scheduler's streams, its two event handlers and its content-change consumer
   (`content/SyncEngineImpl.ts:31-42,63-83,95-134` at commit `3bb2d5f98`), and whose
   `initialize`, which starts them, no production file called (`content/SyncEngineBase.ts:68-87`
   at the same commit), left with #1123 with the rest of the content directory (the entry "On
   no card, the content directory" below), its intention in SY-03 and SY-06. The scheduler's
   metrics per channel had no live counterpart in it: the engine kept a placeholder count per
   channel and its metric reads answered defaults (`content/SyncEngineImpl.ts:438-461` at the
   same commit), the gap DEF-179 held, which closed with it. Of the same card,
   `InMemoryTokenBucketRateLimiter` moved to the test helpers. On no card, two re-exports,
   `infrastructure/container/index.ts` and `lib/templates/templateEngine.ts`, left with #1062, and
   their suites import the modules they re-exported.
   Of card C9, `TipTapContentEditor` left with #1061, and with it the six `@tiptap/*`
   declarations of `packages/ui`: its intention is in DC-9, and the live rich-text editor is the
   client's `TipTapEditor.tsx`. On no card, the storage adapters `storage-gcs` and `storage-azure`
   left with #1061, their intention in STOR-4, which writes them again; `storage-cloudinary`,
   whose removal ADR-0028 decided, left with them and closed STOR-1; and the dependencies
   `@google-cloud/storage`, `@azure/storage-blob` and `cloudinary` went with their packages. On no
   card either, the CRM adapters `crm-hubspot` and `crm-salesforce` left with #1061, their
   intention in CRM-ADAPTERS-WIRE; the scopes the CRM authorize routes still request and the tokens
   the connect route is written to store are in CRM-CONSENT-ASKS-FOR-SCOPES-NOTHING-USES.
   Of card C11, `posts/optimizedPostsRoutes.ts` left with #1064, and with it what only it reached:
   `posts/postsService.ts`, `database/DatabaseOptimizer.ts`, the token `PostsService`,
   `BaseRouteHandler.parsePagination` and `PaginationQuerySchema` of
   `packages/api-common/src/schemas.ts`. Their intentions are in DC-11: the live `GET /posts`
   serves the post list and its paging, and the row names as gaps the account's figures by status,
   a warm-up by account and the database optimization, whose SQL functions and views no migration
   defined. Of card C5, the query half of the CQRS bus left with #1064: the three handler files,
   `registerQueryHandler`, `executeQuery` and the query cache, `withCacheKey` (one in
   `apps/api/src/cqrs/CQRSBus.ts`, one in `packages/shared/src/cqrs.ts`), `generateCacheKey`,
   `invalidateQueryCache` and the five `invalidateCaches` calls of
   `apps/api/src/cqrs/PostCommandHandlers.ts`, with
   `PostQueryRepository.search`, which only a handler of that half called. Its intention is in
   DC-5, where the live routes that call the `@core` queries, the text search of `listByProject`
   and the response cache over `CachePort` are cited, with that cache's gaps. On no card,
   `utils/schemaUtils.ts` left with #1064; the live Zod type provider does what it stood in for
   (SCHEMA-UTILS-NO-CALLER).
   Of card C8, `apps/api/src/video/` left whole with #1065, with its twelve suites and three test
   helpers and the variables only it read, `FFMPEG_PATH`, `FFPROBE_PATH`, `THUMBNAIL_TEMP_DIR` and
   `VIDEO_TEMP_DIR`: the upload pipeline, its intention in STOR-9; the video processor, its
   intention in F3-WRK-4, on which F3-API-10 draws; the thumbnail generator, its intention in
   F3-API-12. No live code lets a Member upload a video in chunks, transcode it or get its covers,
   so C-14 has no code behind it; the one `ffmpeg` run that production reaches is the Instagram
   provider's, on a Reel it publishes (DEF-180). The tables `VideoProcessingJob` and
   `VideoSegment` left with #1130, by part (e) of DC-8 (below). Of card C11,
   `infrastructure/billing/paymentAdapterFactory.ts` left with #1065, and with it
   `PAYMENT_PROVIDER`, the variable only it read: the live gateway registry
   (`infrastructure/billing/GatewayAdapterRegistry.ts`) builds the same two adapters for the
   gateway each account stores, and BILL-5 keeps the direction: billing is to read the
   configuration saved in Admin, and the gateway variables are to leave. Of card C5, the
   integration events left on 2026-12-04: the BullMQ publisher and consumer, the event and port
   types, the analytics and webhook handlers, `ComposedEventDispatcher` and `EventUpcaster`, with
   their five suites, the container option, registrations and tokens only they needed, and
   `QUEUE_NAMES.INTEGRATION_EVENTS` with its tile in the administrator's queue panel. Their
   intentions are in DC-5 and N-COR-13: the outbox relay with `IntegrationEventDeliveryHandler` is
   the road the live code gives an event to the subscriptions, with the gap that
   INTEGRATION-DELIVERY-FIRES-IN-THE-TRANSACTION-NOT-FROM-THE-RELAY reads, and N-COR-13 holds the
   retry, the upcaster and a registered schema for every dispatched type. `EventSchemaRegistry`
   stays as N-COR-13's base by the Product Owner's decision of 2026-12-04, so nothing else of
   card C5 is left to leave.

   The removal of 2026-12-04, 2026-12-05, 2026-12-10, 2026-12-11, 2026-12-12 and 2026-12-13, by
   card:
   - **Card C8, Facebook.** The six groups of `packages/providers/facebook/src` left, 17 files and
     5654 lines that no source file imported. `analytics/insights*.ts` has its intention in
     F2-API-12 and F2-API-14, beside the live Page read of `FacebookAdapter.fetchAnalytics`;
     `analytics/marketing*.ts` in F3-API-7; `media/videoProcessor*.ts`, which transcoded nothing,
     in F3-WRK-4 and F3-API-12; `features/community.ts` and its types in F2-WRK-5 and F2-WRK-3,
     beside the adapter's live comments and replies. `features/events.ts` and the shop files keep
     no intention: Facebook events and catalogue management are on the list of what the product
     does not build, and tagging products in an Instagram post is AP-36 since the Product Owner's
     decision of 2026-12-04 (INSTAGRAM-PRODUCT-TAGS-AT-SCHEDULING). `features/reels.ts` and
     `features/stories.ts` stay: the adapter publishes through them.
   - **Card C11, Instagram.** `providers/instagram/src/schedulingService.ts` left with its three
     test files and the package's dependency on `@adapters/queue-bullmq`, its intention in DC-11:
     the publish saga's pivot and the publish worker schedule every Platform's posts, and
     cancelling a scheduled job is DEF-79's.
   - **What only that service read in the queue adapter.** `getResilienceMetrics`, the type
     `ResilienceMetrics` and the collector that fed them left the same day, their intention also
     in DC-11, where nothing else counts the queue adapter's calls or reports its breakers' state
     as a number; and `QueuePort.remove` with the adapter's implementation, its intention in
     DEF-79, which removes a cancelled post's job (QUEUEPORT-REMOVE-NO-LIVE-CALLER).
   - **On no card, what else only the removed code read.** The Instagram media processor's story
     split and thumbnail, their intentions in F3-WRK-4 and F3-API-12 (STOR-6), and the Facebook
     client's `getPageInfo` with six types, its intention in F2-API-12.
   - **Card C11, YouTube.** `providers/youtube/src/playlistAnalyticsHelpers.ts` left after the
     Product Owner closed playlist optimization (F3-API-14), and on no card the eight methods of
     the playlist manager that nothing called left with it; `addVideoToPlaylist` stays for AP-35
     (YOUTUBE-PLAYLIST-CHOSEN-AT-PUBLISH).
   - **The factory.** `AppError.validationFailed` left with them, whose only calls they held
     (APP-ERROR-SUBCLASSES-CONSTRUCTED-BY-NO-PRODUCTION-CODE).
   - **Card C12, the portals.** The client's hooks `useSagaStatus` and `useStartPostPublishingSaga`
     left on 2026-12-04, with `SAGA_TERMINAL_STATUSES` of
     `apps/client/lib/api/clients/sagaClient.ts`, which only they read: the live poller
     `runSagaAndAwaitTerminal` of that file starts the saga and waits for its end, and the state of
     a publication shown live while it runs is in PUBLICATION-STATE-SHOWN-LIVE-FOR-ONE-CHANNEL and
     PUBLICATION-PROGRESS-PER-CHANNEL (SMELL-46). So did the administrator's
     `lib/stores/notificationStore.ts`, a re-export of the shared store that only its own suite
     imported: the suite stays in `apps/admin` and imports
     `packages/shared/src/stores/notificationStore.ts`, `apps/admin` no longer declares `zustand`,
     and the administrator's notification center is in ADM-NOTIF-1. Of the same card,
     `useContentLibrary.ts` stayed with its suite in that removal: the suite imports it by the
     portal's own alias `@/`, which the record gate did not resolve then, so the gate refused the
     deletion of its blocks and no mutation record could measure it. The gate resolves a portal's
     alias since 2026-12-04 (RECORD-COVERAGE-DOES-NOT-RESOLVE-A-PORTAL-ALIAS), and the hook left with its
     suite on 2026-12-12 with #1126. The rest of the card left with it, by the Maintainer's decision
     of 2026-12-11 (decision D133): the customer portal's analytics client with its five facade
     methods, `addPostMedia`, `createPostThread` and `getPostThread`, and the menu link to
     `/dashboard/queue`; the administration portal's `authClient.ts`, `healthClient.ts`,
     `getAccountProjects`, `getPermissions`, `getRole`, `checkPermissions`, `assignPermission` and
     `revokePermission`, and the page `/security/rbac`; `.markdownlint.json` and the `knip.json`
     rule that ignored `useAuditStats.ts`. With them left sixteen uncalled members of the two API
     facades that the card had not listed (fourteen of the customer portal's `ApiClient`, with
     `healthClient.ts`, `channelsClient.ts` and `aiClient.ts`, and `audit.getStats` and
     `security.mfa.regenerateBackupCodes` of the administration portal's); DEF-141 holds the idea
     of the AI client. The menu link to `/dashboard/settings` stays for
     SETTINGS-HUB. Plan row DC-12 holds when and why each was written, what it was meant to do and
     what does it today.
   - **On no card, the shared template types and a script.**
     `packages/shared/src/templates/types.ts`, which nothing imported and whose six type names the
     template engine's module declares and exports, three of them with different members
     (SHARED-TEMPLATE-TYPES-DUPLICATE), and `apps/client/screenshot-apps.mjs`, which nothing ran
     (PORTAL-SCREENSHOT-SCRIPT), left on 2026-12-04.
   - **On no card, the content calendar use case.**
     `packages/core/ai/src/GenerateContentCalendarUseCase.ts` left on 2026-12-04 with its suite and
     its container token, which no container ever bound, after the Product Owner decided on
     2026-12-03 that it is not the base of the AI content calendar: its intention, and the scope
     that decision gave the feature, are in AI-CALENDAR-CLOSED-LOOP. The report-sharing use cases
     and the notification e-mail service, which nothing resolves (searched on 2026-12-04), stay by
     the plan's fit.
   - **On no card, the core barrels.** The `src/index.ts` barrels of 25 core packages left on
     2026-12-04 with the `.` entries of their manifests and their exact aliases, by the Maintainer's
     decision of 2026-12-03: no production file imported them, and every consumer reaches a file
     through the package's `./*` export (CORE-PACKAGE-BARRELS-NO-READER).
   - **On no card, the AI timing prediction.** `PredictOptimalTimingUseCase`, which the table of
     card C11 names among the live code, left on 2026-12-04 by the Product Owner's decision of
     2026-12-03 that AI-05 folds into the best times of A-SCHEDULING-13, with
     `POST /ai/predict-timing`, its token, its five types of `@core/ml` and its tests, and with what
     only it read: `getTimeSeriesData` and `TimeSeriesRow` of the analytics read port. Its read of
     the history named no post and fell back to industry hours every time; its intention is in
     AI-TIMING-PREDICTION-READS-NO-HISTORY, and the live best times are
     `GET /analytics/optimal-times`, shown on the `optimal` tab of the scheduling page. The AI
     analytics page lost its performance tab with it, by the Product Owner's decision of 2026-12-04:
     it opens on the ROI forecast and links to that tab, which the scheduling page opens from the
     link's URL.
   - **On no card, the trend-analysis facade.** `trendRoutes.ts`, `trendAnalysisService.ts`,
     `TrendReportBuilder.ts` and `trendTypes.ts` of `apps/api/src/trends/` left on 2026-12-04 with
     the five `/trends/*` analysis routes, their four test files and the API's declaration of
     `@adapters/external-apis`, by the Product Owner's decision of 2026-12-03: they answered empty
     lists or the same invented figures for every tenant (DEF-12, DEF-184, ARCH-19). Their intention
     is AI-16, rebuilt from zero over the pipeline of the trend radar, whose route
     `GET /trends/radar` stays.
   - **On no card, the cache health route.** `GET /cache/health` left on 2026-12-04 with
     `healthCheck` and `CacheHealth` of the cache administration port, by the Product Owner's
     decision of 2026-12-04, as a duplicate of the cache check that `GET /health/dependency/:name`
     runs; capability 24 of A-ADMIN-OPS keeps the cache's own reads and actions, and DEF-24 holds
     the warm-up that loads nothing.
   - **On no card, five audit routes.** The per-administrator, per-resource and own-entries views,
     the hand-written entry and the purge of `apps/api/src/audit/auditRoutes.ts` left on 2026-12-04
     with `getUserLogs`, `getResourceLogs` and `cleanup` of `AuditService` and their tests, by the
     Product Owner's decision of 2026-12-04: the entry took its actor from the request, and the
     purge wrote no audit entry of its own. Their intention is in
     AUDIT-TRAIL-EXTRAS-NAME-ANY-ACTOR-AND-PURGE-UNAUDITED: the live list with its filters and the
     retention sweep of `DataRetentionService` hold the need.
   - **On no card, the project summary.** The handler of `GET /analytics/project/:projectId`, which
     nothing called and which summed at most 100 rows, left on 2026-12-04 with its rate-limit rule,
     under the Maintainer's rule that what nothing uses leaves; the Workspace summary of
     A-ANALYTICS-06 is the dashboard query's (ARCH-4).
   - **On no card, the inbound webhook pipeline.** The 16 files of `apps/api/src/webhooks/` that
     received, verified and processed the Platforms' webhook events left on 2026-12-04 by the
     Maintainer's decision of 2026-12-03, with their 30 suites and five test helpers, the queues
     `webhook-processing` and `webhook-dead-letter`, the shared type `WebhookEventType` of
     `packages/shared/src/types.ts` and the API's declarations of `xml2js` and `@types/xml2js`,
     which stay in the lockfile through `@node-saml/node-saml` (_read on 2026-12-24:_ they left the
     lockfile with SAML). Twelve of them were written with the
     first commit of the tree on 2026-03-08 (`5603d6be8`), the LinkedIn, Snapchat and Telegram
     processors on 2026-03-10 (`8fe977e59`) and the mention enqueue contract,
     `mentionFetchEnqueue.ts`, on 2026-05-22 with the mention-ingest worker (`bb5e6dc08`), read in
     `git log`; nothing registered a route for them or constructed their manager, and nothing
     reached does the same today. Their intention is in WEBHOOK-INGEST, which writes the receiver
     again from zero and holds their signature checks and their tenant resolution as requirements,
     and the rows of their own defects close with them (DEF-152). The administrator's webhook
     section, the secret rotation, the realtime broadcaster and the four tables leave by the same
     decision in a change of their own.
   - **On no card, the mention fetch only the pipeline fed.** The fetch branch of the mentions
     worker, `fetchMentionById` of the provider port with its Facebook and Instagram implementations
     and their two suites, and `getMentionById` of the two API clients, written on 2026-05-22 with
     the mention-ingest worker to read in full a mention a webhook announced, left on 2026-12-04 by
     the Maintainer's decision of 2026-12-03: the pipeline was their only producer, and the mention
     search of X and Bluesky does not do the same. Their intention is in WEBHOOK-INGEST, with what
     each API gives; Facebook and Instagram declare `mentions: false` by the Product Owner's
     decision of 2026-12-04 until code fulfils it, and the mention's Channel column, which nothing
     writes since, leaves with `Mention.source` (MENTION-CHANNEL-COLUMN-NO-WRITER).
   - **On no card, the administrator's webhook dashboard.** The ten routes under
     `/webhooks/dashboard`, with `webhookDashboardRoutes.ts` and `webhookDashboardService.ts` of
     `apps/api/src/webhooks/`, the portal's `/webhooks` page with its five components and its hooks,
     and the suites of all of them left on 2026-12-05 by the Maintainer's decision of 2026-12-03, in
     a change of their own after the inbound pipeline. They were written with the first commit of
     the tree on 2026-03-08 (`5603d6be8`), and the page's hooks moved to TanStack Query on
     2026-04-29 (`f8c4c6790`), read in `git log`, to show an administrator the metrics, the events,
     the dead letters with their retry and a live stream of what the pipeline stored. Nothing
     reached does the same today: no code writes a row of the three tables they read since the
     pipeline left (searched with `rg` at the tip), so every figure and list was empty. Their
     intention is in WEBHOOK-INGEST, where capabilities 11 and 12 of A-ADMIN-OPS rebuild the views
     over the new receiver by the Product Owner's decision of 2026-12-03, and where two defects are
     named that the rebuild must not repeat: eight of the ten routes read the tables with the
     administrator's own id as the account, and the dead-letter retry marked its row resolved while
     the enqueue it announced was a comment. DEF-174, whose subscription form had no route to write
     to, closed with them.
   - **On no card, the realtime broadcaster.** `realtimeWebhookBroadcaster.ts`, with the stream
     route that read it and its suites and their helper, left on 2026-12-05 by the same decision. It
     was written with the first commit of the tree on 2026-03-08 (`5603d6be8`) to deliver each
     webhook event to the connected dashboards over WebSocket and Redis pub/sub, and it delivered
     nothing: no code registered a WebSocket connection, and the stream asked for events by the
     administrator's id, a key the events do not carry. Nothing reached does the same today. Its
     intention is in WEBHOOK-INGEST, whose rebuilt view keys a subscription by the account of the
     event, refuses a project the viewer may not read, caps the connections of one administrator and
     sends the security headers, which are the rows that closed with it: DEF-21,
     BROADCAST-GATED-ON-WEBSOCKETS, REALTIME-BROADCASTER-UNCHECKED-PROJECT-IDS and
     WEBHOOK-STREAM-NO-CONNECTION-CAP.
   - **On no card, the webhook secret rotation.** `POST /admin/webhooks/{id}/rotate-secret` with its
     route plugin, its use case and repository, the portal's `/security/webhooks` page and hook, and
     the permission `webhooks:rotate_secret` left on 2026-12-05 by the same decision. They were
     written on 2026-05-06 (`a3243e5f0`), read in `git log`, to let an administrator replace the
     secret of one webhook subscription while the verifier accepted both for a window of 1 to 168
     hours. Nothing reached does the same today. The Product Owner closed the capability on
     2026-12-03 (capability 22 of A-ADMIN-OPS): rotating the application's secret is an ordinary
     credential rotation, and the grace window is item (6) of WEBHOOK-INGEST's hardening. The stored
     rows of the permission are deleted by the migration of the webhook schema, by the Maintainer's
     decision of 2026-12-03, and are dropped when a role's permissions are read until then.
   - **On no card, the dead-letter archival and its package.** `DlqArchivalService`, its port
     `WebhookDeadLetterArchivalPort`, the repository that implemented it and the daily task
     `dlq-archival` of the API left on 2026-12-05 with the package `@core/webhooks`, which held only
     that service and the rotation use case, with the workspace dependency on it and its three
     `tsconfig` entries. The service was written on 2026-04-11 (`99556848e`) and moved into the
     package on 2026-05-28 (`7f49e69cf`), read in `git log`, to soft-archive the resolved dead
     letters of the pipeline after 90 days and to warn of the unresolved ones older than 30. Nothing
     reached does the same today, since the table it swept has no writer; the dead letter of the
     rebuilt receiver, with its archival, is item (3) of WEBHOOK-INGEST's hardening, and DEF-18,
     which the service's failures hid, closed with it.
   - **On no card, the stacked bar chart of the administrator's portal.**
     `apps/admin/components/charts/StackedBarChart.tsx` left on 2026-12-05 because its one reader
     was the dashboard's metrics component (searched with `rg` over the code, the scripts and the
     workflows: the barrel's export alone). It was written on 2026-04-09 (`632981730`), read in `git
log`, with the portal's other Recharts charts, and nothing reached does the same; no plan row
     names it. The three charts that remain share a block of tooltip styles that it also held
     (ADMIN-CHARTS-REPEAT-THE-TOOLTIP-STYLES).
   - **On no card, the dependencies.** `ws` and `@types/ws` of `apps/api`, with the catalog entry
     `ws`, left on 2026-12-05: the broadcaster was the one file that imported them, and the Product
     Owner decided on 2026-11-13 that they leave with the unit that rebuilds the delivery; `ws`
     stays in the lockfile through the dependencies of other packages, at the floor the dependency
     audit record holds. `date-fns` of the administrator's portal left with its two readers, the
     timeline and the dead-letter components of the dashboard; `packages/ui`, `packages/shared` and
     `apps/client` still declare it.
   - **On no card, the webhook permission and what the outbox routes took.** `webhook:manage` left
     the catalog on 2026-12-05 with the dashboard's routes, its other users. By the Maintainer's
     decision of 2026-12-04 the three outbox dead-letter routes that it guarded take the system
     permissions by the convention of the cache and saga routes: `system:monitor` for the list and
     `system:configure` for the retry and the resolve, and the portal draws the two buttons only for
     a viewer who holds `system:configure`. The list sends only the seven fields the page shows, by
     the decision of the Product Owner and the Maintainer of the same day, and the dashboard's quick
     action titled "System Logs" leads to `/logs` while the help page gained an outbox section, by
     the Product Owner's. OUTBOX-ROUTES-GATED-BY-THE-WEBHOOKS-PERMISSION and
     OUTBOX-ADMIN-GUARDED-BY-THE-WEBHOOK-PERMISSION closed with it. The question it left, whether
     the seeded `ADMIN` role should also retry and resolve, was closed by the Maintainer's
     decision of 2026-12-08 in SEEDED-ADMIN-CANNOT-RETRY-OR-RESOLVE-OUTBOX-DEAD-LETTERS: the role
     holds `system:monitor` and not `system:configure`, so it lists and cannot retry or resolve.
   - **On no card, the CRM.** The CRM left on 2026-12-10 with #1122, by the Product Owner's
     decisions of 2026-12-03 (decision D31) and 2026-12-10 (decision D125): its seven routes, the
     package `@core/crm`, its repositories and domain types, the five environment variables of the
     two CRM applications, the four tables with the column `SocialMessage.crmContactId`, the
     contact lookup of the inbox triage, and the customer portal's settings page, hook, badge and
     two integration cards. With them, the five CRM scopes left the scopes classification, HubSpot
     and Salesforce the subprocessors classification, and their two rows the deployment checklist.
     All of it but the two cards and the badge was written with the CRM integration on 2026-03-29
     (`069155c5d` for the entity, the repository ports, the Prisma repositories and the container
     setup; `7515aa186`, the same day, for the rest), the portal's settings on 2026-03-30
     (`8256614ff`) and the triage lookup on
     2026-03-30 (`9e6fb6fab`), read in `git log`, to connect a HubSpot or Salesforce account, sync
     its contacts, log publishing activity to it and name the CRM contact behind an inbox message.
     The two cards were written on 2026-03-30 (`12b29d24d`) with the portal's integration
     marketplace, a static registry of nine integrations that the integrations page lists by
     category, to offer HubSpot and Salesforce among them, each leading to the CRM settings page.
     The badge was written on 2026-05-20 (`73dc80fba`), when the inbox client took the server's
     message fields as they are and began to show the AI triage's result on each message, to mark
     a message the triage had linked to a CRM contact. Both were read with `git log -S`. Nothing
     reached does the same today: no route received the code a CRM sends back, the sync route answered 501, and nothing wrote a
     contact, so the lookup found none. Their intention is in CRM-ADAPTERS-WIRE, reshaped by the
     Product Owner's decision of 2026-12-03 (decision D66) into the link of the person behind an
     inbox message to a CRM contact, lead or case, by a key that names one record and with the
     connection's tokens on the encryption seam; the rows of their own defects closed with them:
     DEF-40, CRED-15b, CRM-ROUTES-READ-AN-ACCOUNT-SLOT-NOTHING-WRITES and
     CRM-CONSENT-ASKS-FOR-SCOPES-NOTHING-USES.
   - **On no card, the content directory.** The content sync engine, the version backend and the
     platform transform left on 2026-12-10 with #1123, by the Product Owner's decisions of
     2026-12-03 (decisions D35 and D36) and the Maintainer's of 2026-12-10 (decision D126): the
     directories `apps/api/src/content/` and `apps/api/src/orchestration/`, the shared module only
     they imported (`packages/shared/src/orchestration.ts`), eighteen routes under `/content`, three
     tokens with their registrations, and their suites; the table `ContentVersion` with its enum
     `VersionChangeType`, by a migration of its own, which the post aggregate, its mapper and the
     post repository no longer read or delete, so card C7's `ContentVersion.approvedAt` and
     `approvedBy` leave with their table; and `validateContentForLimits` of `@providers/shared`,
     whose one caller was the transform. `GET /content/media-performance`, an analytics route,
     stays. They were written with the first commit of the tree on 2026-03-08 (`5603d6be8`), and
     the helper on 2026-05-03 with the stateless provider adapters (`1a48bbf35`), read in
     `git log`, to keep a post's content in sync between the channels of two Platforms, to keep a
     history of its versions with branches and merges, and to adapt, recommend, render and compare
     its text for each Platform. Nothing reached does the same today: no production file called the
     engine's `initialize`, so its streams and its tasks never ran (DEF-179), the version store kept
     its versions in Redis and the cache and wrote no row of the table, and no portal called a
     route of the directory. Their intention is in rows of the plan: the copies of a post on other
     networks in SY-03 and SY-06, the version history with compare and restore and without
     branches and merges in CONTENT-VERSION-UI, which writes it again from zero (C-29), the
     adaptation to each Platform in SY-01, which publishing's renderers serve, and the
     recommendation in F3-API-13; the rows of their own defects closed with them: DEF-179, DEF-189,
     CONTENT-TRANSFORM-ROUTES-NO-CALLER, BRANCH-CACHE-WRITE-IS-READ-BY-NOTHING and
     CONTENT-LIMITS-SUGGESTIONS-NO-READER. The event `PostContentUpdated` keeps its
     `contentVersionId`, an id that names no stored version
     (POST-UPDATED-CARRIES-A-CONTENT-VERSION-ID-THAT-NAMES-NO-VERSION).
   - **On no card, the customer API key slice.** The five API operations (`GET /api-keys`,
     `POST /api-keys`, `POST /api-keys/:id/rotate`, `DELETE /api-keys/:id` and
     `POST /admin/api-keys/:id/rotate`), the package `@core/apiKeys` with its port and
     repository, the administrator's page `/security/apikeys` with its hook and client, the permission
     `apikeys:admin_rotate` and the table `ApiKey` with its guard entry and its row-security policy
     left on 2026-12-11 with #1125, by the Maintainer's decisions of 2026-10-06 (decision D4 of
     ADR-0034) and 2026-12-11 (decision D130). The slice was written with the first commit of the
     tree on 2026-03-08 (`5603d6be8`), and the administrator's rotation route, page and permission
     on 2026-05-06 (`b485a0a04`), read in `git log`, to let a customer issue, list, rotate and
     revoke scoped keys for its own scripts, with a rotation schedule, and an administrator rotate
     the key of any account. Nothing reached does the same today: no request was authenticated by a
     key (`ValidateApiKeyUseCase` had no caller), the list and create routes answered 401 because
     their handler read `request.user` where the middleware writes `request.customerUser`, the
     administrator's rotation route bound no tenant or system context, and no link led to the
     administrator's page. Their intention is in PUBAPI-1 and PUBAPI-2, as ADR-0034 decision 11
     states: scoped keys on the `IntegrationApiKey` pattern, and OAuth 2.1 for third-party
     applications. The migration `20261211000000_remove_customer_api_key_schema` also deleted the
     stored grants of the permission, and the tenant guard set went from 55 models to 54.
     `IntegrationApiKey` stays.
   - **Card C2, the request path.** `roleBasedRateLimit`, `auditPermissionAccess`,
     `debugPermissions` and `requireContextPermission` of `apps/api/src/auth/rbacMiddleware.ts`,
     `recordLoginAttempt` of `apps/api/src/auth/redisSessionHelpers.ts` with its key prefix and its
     two calls in the administrators' sign-in (`AuthServiceCore.login`), and the `X-API-Key`
     security scheme of the OpenAPI document left on 2026-12-11 with #1125, by this record's card
     and the Maintainer's decision of 2026-12-11 (decision D131) that the row rides in the pull
     request of the customer `ApiKey` slice. The functions and the list were written with the first
     commit of the tree on 2026-03-08 (`5603d6be8`) and the scheme on 2026-03-09 (`0e343c6b0`),
     read in `git log`, to limit a request by the caller's role, to audit and log permission checks,
     to check a permission in the context of a project, to record each sign-in attempt for auditing
     and rate limiting, and to declare a key as a way to authenticate. Nothing reached does the same
     today: nothing called the four functions, nothing read the list, and no route referenced a
     security scheme; a failed sign-in at `POST /auth/login` is throttled by the HTTP limiter's
     rule for that route (`apps/api/src/security/httpRateLimitPreHandler.ts`) and audited by the
     sign-in's own `AuditLog` rows. _Read on 2026-12-24:_ `POST /auth/login` left with its service.
     The one sign-in of the administrators, `POST /admin/auth/login`, carries a request limit of its
     own, and `BruteForceProtectionPort` counts its failed attempts. `requirePermission` stays. `requireAllPermissions` and
     `requireOwnershipOrPermission`, which the card had kept for N-AUTH-3, left with the same pull
     request by the Maintainer's decision of 2026-12-11 (decision D139), with
     `RbacService.hasPermission`, which only the second of them called. The three were written
     with the first commit of the tree, to ask a route for every one of several permissions and
     to let the owner of a resource through; nothing called the two guards, and their intention
     is in N-AUTH-3.
   - **Card C3, the administrators' authentication configuration.** The keys
     `security.maxLoginAttempts`, `lockoutDurationMinutes`, `maxConcurrentSessions` and
     `requireMfaForRole`, and the block `rateLimit` with its two keys, of
     `apps/api/src/admin/auth/adminAuthConfig.ts`, with their types, left on 2026-12-11 with
     #1125, by card C3 and the Maintainer's decisions of 2026-12-11 (decisions D131 and D132),
     and the row of `BCRYPT_ROUNDS` left `docs/security/SECRETS.md`. They were written with the
     first commit of the tree on 2026-03-08 (`5603d6be8`), read in `git log`, to set the lockout,
     the cap on concurrent sessions, the roles that must use a second factor and the rate limit of
     the administrators' sign-in. Nothing reached does the same today: nothing read them. The
     lockout in force is the brute-force port's, the cap is `AdminUser.maxConcurrentSessions`, the
     sign-in rate limit is the `rateLimit` of `adminAuthRoutes.ts`, and the requirement of a
     mandatory second factor is in N-SEC-5.b. The fields of the same names on `SecuritySettings`
     and `AdminUser`, the eight `passwordPolicy.*` keys, which the card's text counts as seven,
     and the catalog entry `OAUTH_ENCRYPTION_KEY`, which a live query reads, stay.
   - **Card C7, the inert schema.** The tables `AdminUserPermission`, `AdminRoleHistory`,
     `AdminLoginAttempt` and `OutboxInbox` and the column `TemplateComponent.isReusable` with its
     index left on 2026-12-11 with #1125, by the migration
     `20261211010000_remove_unread_admin_tables_outbox_inbox_and_reusable_flag`, by this record's
     card and the Maintainer's decision of 2026-12-11 (decision D132). The first three and the
     column were written with the first commit of the tree on 2026-03-08 (`5603d6be8`) and the
     outbox inbox on 2026-04-30 (`65cf43ac4`), read in `git log`, to hold the permissions of one
     administrator with an expiry, the history of an administrator's role changes, the forensics
     of sign-in attempts, the deliveries a consumer had already processed and the mark of a
     reusable template component. Nothing reached does the same today: nothing wrote or read the
     five. Their intentions are in SUPPORT-ACCESS-1, BREAKGLASS-1 and ADM-JIT-1 for the
     permissions, AUTH-AUDIT-1 for the attempts, the live `USER_ROLE_UPDATED` audit action for the
     role history, the idempotent consumers for the deliveries and `TemplateComponentUsage` for the
     components. None of the four tables was in the tenant guard set.
   - **Card C9, the templates, the versioning and the editors.** The twin templates page of the
     customer portal (`/dashboard/content/templates`, its page, `ContentTemplates.tsx`, the thirteen
     files of `apps/client/components/content/templates/` and the message namespace `content`), the
     versioning interface of `packages/ui` (nine files, with the dependency `date-fns` of that
     package), `ValidationContentEditor`, the per-network validation of the shared editor that
     nothing showed (five render options of `ContentEditorCore`, `customValidator`,
     `onValidationChange`, the computation of `validationResults` and `validateContentForProvider`
     of `contentEditorTypes.ts`) and the tables `TemplateCommit`, `TemplateCollaboration`,
     `TemplateUsageEvent` and `TemplateAnalytics` with the enums `TemplatePermission`,
     `TemplateCollaboratorRole` and `TemplateUsageAction` left on 2026-12-12 with #1128, the
     tables by the migration `20261212000000_remove_unread_template_tables`, by this record's card
     and the decisions of the Product Owner and the Maintainer of 2026-12-11 (decisions D135 and
     D136) and of 2026-12-12 (decision D140). All of it was written with the first commit of the
     tree on 2026-03-08 (`5603d6be8`), read in `git log`, to list, fill and automate templates from
     a second page, to show a version history, to show the validation result of each network while
     writing, and to keep Git-style versions, collaborators, usage events and analytics of a
     template. Nothing reached does the same today: no link, redirect or menu entry led to the page,
     which passed no project id and so asked the route for the project `default`, a value the API
     validates as a UUID, and whose list of automations was always empty; no file imported the
     versioning interface or `ValidationContentEditor`; the live composer computed the per-network
     validation on every change and passed no panel to show it; and nothing read or wrote the four
     tables. The menu gains no link to `/dashboard/templates`, by the decision of 2026-12-11. The
     live composer shows what it showed. Their intentions are in the live `/dashboard/templates`
     and `VariableInserter.tsx` for the library and the variables, in F2-API-3 for the
     automations, which decides against an automation engine of its own, in CONTENT-VERSION-UI for
     the version history, in COMPOSER-SHOWS-NO-PER-NETWORK-VALIDATION-RESULT for the validation
     result of each network, in the live `TemplateVersion` for the versions of a template, in
     TEMPLATE-COLLAB for the collaborators, and in TEMPLATE-AB-MEASURE for the usage and the A/B
     results. The two usage and analytics tables left although A/B testing stays: the model
     `ABTest`, its service, its five routes, the client's A/B interface and
     `apps/api/src/templates/templateAnalytics.ts` are as they were, and the results, usage and
     analytics of a test answer 501. The function `validateContentForProvider` of
     `packages/shared/src/providers/providerConfig.ts`, which the client's provider registry calls,
     is another function of the same name and stays. None of the four tables was in the tenant guard
     set, and the entries `TemplateCollaboration.userId` and `TemplateCommit.author` left the
     `personal-data` inventory with them. The migration destroys the rows the four tables held,
     which cannot be rebuilt.
   - **Card C1, the performance monitor, and the audit hook.** The monitor
     `apps/api/src/monitoring/performanceMonitor.ts`, its test files and its root hooks left on
     2026-12-13 with #1130, by this record's card and the decision of the Product Owner and the
     Maintainer of 2026-12-12 (decision D142, option B), and the metrics plugin was wrapped with
     `fastify-plugin` and repaired in the same commit: it labels a request by its route pattern, or
     `unmatched`, never by `request.url`, takes the time from `reply.elapsedTime`, counts an error
     once and sets no correlation id (`apps/api/src/middleware/metricsMiddleware.ts`, held by
     `apps/api/tests/unit/metricsPlugin.composed.test.ts`), and `X-Response-Time` takes the same
     time (`apps/api/src/security/securityHeaders.ts`). The duplicate family `api_endpoint_*` left,
     and so did the plugin's caller-less helpers, the gauge `api_correlation_requests_active` with
     the correlation-id helpers of `apps/api/src/metrics/apiMetrics.ts`, and the declaration of
     `uuid` in `apps/api/package.json`, whose last import they held; the panels of
     `grafana/dashboards/api-performance.json` that read the family read `api_http_*`. The
     per-request audit hook `apps/api/src/audit/auditMiddleware.ts`, with its suite, its import and
     its registration, left with the same pull request by the decision of 2026-12-12 (decision
     D143, option B), which amends the line of the ledger that kept it to be repaired separately:
     DEF-30 is the requirement to build that hook from zero, and DEF-176 is folded into it. Both
     were written with the first commit of the tree on 2026-03-08 (`5603d6be8`), read in `git log`:
     the monitor for latency, errors and percentiles per endpoint, alerts and health, the hook for
     an audit row per authenticated request. Only the monitor ran: it was the only
     producer of the HTTP series, with a latency near 0 s, an in-flight gauge that read 0 and the
     raw URL as the route label, and its alerts only logged; the hook, added in a child plugin
     without `fastify-plugin`, reached no route. Today the repaired plugin serves the HTTP series,
     and no audit row is written per request. The intentions of the monitor are in OBS-1, OBS-2,
     OBS-3, OBS-6, DEF-34 and DEF-35, and that of the hook in DEF-30.
   - **Card C4, the correlation tracking module.**
     `packages/observability/opentelemetry/src/correlationTracking.ts` left on 2026-12-13 with
     #1130, with its barrel line and the dependency `@observability/background-scheduler` of
     `@observability/opentelemetry`, which only it needed, by this record's card, which the
     Maintainer decided on 2026-10-05; the decision of the Product Owner and the Maintainer of
     2026-12-12 (decision D141) joined it to this pull request. It was written with the first commit
     of the tree on 2026-03-08 (`5603d6be8`), read in `git log`, to carry a correlation id, put the
     tenant in the spans and follow user journeys. Nothing but its barrel line reached it, and the
     tenant it would have put on a span came from a header the client sent. The live correlation
     id is `request.id` (ADR-0013); the account on a span is OBS-3 and the journeys are
     PROD-ANALYTICS-1.
   - **Card C6, the observability instruments with no data.** The package
     `@monitoring/circuit-breaker` with its consumers, `CircuitBreakerHealthChecker`, the whole of
     `packages/observability/opentelemetry/src/businessMetrics.ts` with the workers' calls of
     `trackContentPublication`, the tracker's member of the workers' telemetry and its mocks,
     `AnalyticsInstrumentation` with its singleton and its counters, the span helpers
     `addBusinessContext` and `createChildSpan`, the portal factories `createClientTelemetry` and
     `createAdminTelemetry`, and the accessors `getCircuitBreakerMonitor`,
     `getExternalApiCircuitBreaker` and `getHealthCheckManager` left on 2026-12-13 with #1130, by
     this record's card and the decision of the Product Owner and the Maintainer of 2026-12-12
     (decision D141, option B), on its condition that a row of each feature states the idea and
     how it worked before the item leaves. They were written with the first commit of the tree on
     2026-03-08 (`5603d6be8`), read in `git log`, to report the breakers' state and alert on it, to
     measure business KPIs, publications, sessions, content quality and system health, and to give
     the portals product analytics and telemetry. Little of it ran: nothing fed the
     monitor; of the tracker's methods only `trackContentPublication` had a caller, and its series
     left through an exporter on port 9464 that `prometheus/prometheus.yml` does not scrape; the
     instrumentation, the span helpers and the portal factories had no caller. The breaker the
     providers use stays in `packages/adapters/external-apis/src/circuitBreaker.ts` with its own
     series, and the workers count publications per network in `worker_publish_success_total` and
     `worker_publish_errors_total`. The intentions are in OBS-4 for the breakers, DEF-35 for the
     publications, OBS-1 for system health, F2-API-12 for the content performance score, BI-KPI-1,
     BILL-19 and AUTH-OBS-1 for the KPIs and the sessions, OBS-3 for the account on a span and
     PROD-ANALYTICS-1 for product analytics.
   - **Card C8, TikTok, the Instagram interface and the four tables.** They left on 2026-12-13 with
     #1130, by this record's card and the decision of the Product Owner and the Maintainer of
     2026-12-11 (decision D138, option A): the TikTok files that only the `require()` accessors of
     `packages/providers/tiktok/src/apiClient.ts` reached, accessors that throw in an ES-module
     package (`authService.ts`, `contentAnalyticsClient.ts` and the video processor's files), and
     the hashtag manager with its types, the marketing client and the research client, which
     `TikTokAdapter.ts` used only through optional factories production never passed, all with
     their suites; the Instagram interface of the customer portal
     (`apps/client/components/instagram/`, the pages `/dashboard/instagram/stories` and
     `/dashboard/instagram/upload`, the message namespace `instagram` and the client's dependency
     on `@providers/instagram`), which no menu linked and which called no backend route; and the
     tables `InstagramStoryProject`, `InstagramStory`, `VideoProcessingJob` and `VideoSegment` with
     the enums `StoryProjectStatus`, `StoryStatus`, `VideoProcessingStatus` and `SegmentStatus`, by
     the migration `20261212010000_remove_unused_instagram_story_and_video_tables`. The TikTok
     files were written with the first commit of the tree on 2026-03-08 (`5603d6be8`) and the
     Instagram interface from 2026-03-30 (`597bccc6a`), read in `git log`, to sign in with Login
     Kit v2 and revoke a token, read video, profile, competitor and hashtag analytics, process
     video, build a hashtag strategy, read native trends and ad reports, and edit, schedule and
     upload stories and video. Nothing reached them: no live path called the TikTok clients, no menu
     linked the interface, and nothing read or wrote the four tables. What ran that day: the OAuth
     of `apps/api/src/auth/providerOAuthConfigs.ts` connected a TikTok account, and `TikTokAdapter`
     read user-level analytics and published a post's body as written; the adapter, its
     `createPromotedContent` and the error that member raised left with the rest of the TikTok
     provider with #1131 (the amendment of 2026-12-13, below). The Instagram provider publishes a
     Reel with the type `VideoMetadata`, which stays. The intentions are in the rows the ledger of
     decision 3 names for each item, with F3-API-3 for the research client.
     `instagramStoryProject` and `videoProcessingJob` left the tenant guard set, which
     `apps/api/tests/unit/security/tenantGuard.test.ts` holds at 52 models; the other two tables
     were not in it. The migration destroys the rows the four tables held, which cannot be rebuilt.
   - **Card C11, the provider helpers and the repository cache.** `uploadMediaWithRetry`,
     `uploadMediaBatch`, `validateApiResponse` and `generateProviderPreview` of
     `packages/providers/shared/src/helpers.ts`, with the types only they used and their cases of
     the suite, `packages/adapters/db-prisma/src/cached.ts` with its suite, the dependency `ioredis`
     of `@adapters/db-prisma`, which only `cached.ts` imported, and `getDatabaseHealthMetrics`,
     which only `cached.ts` read, left on 2026-12-13 with #1130, by this record's card and the
     decision of the Product Owner and the Maintainer of 2026-12-11 (decision D137, option A).
     `cached.ts` was written with the first commit of the tree on 2026-03-08 (`5603d6be8`) and the
     helpers by 2026-05-03, when `helpers.ts` was written (`1a48bbf35`), read in `git log`, to
     retry a media upload and upload a batch, to check a provider's response, to build a post's
     preview, and to cache the reads of the repository port in Redis. Only their suites called
     them; the adapters parse their responses with Zod, and a provider client's upload is retried
     by the external-API circuit breaker it is sent through.
     The intentions are in PLATFORM-MEDIA-UPLOAD-RETRY, written before the helpers left, in
     PER-PLATFORM-POST-PREVIEW for the preview, and in DEF-108 for the cache, which opened a Redis
     connection of its own against the caching canon.
   - **On no card, the account subscription creation, the raw SQL audit and the codemods.** They
     left on 2026-12-13 with #1130, each in a commit of its own, by the decision of the Product
     Owner and the Maintainer of 2026-12-13 (decision D144, option B), under the rule of the
     amendment of 2026-12-03: `CreateAccountSubscriptionUseCase` of `packages/core/billing` with
     its adapter `PrismaCreateSubscriptionRepository`, its registration, its token, its barrel
     entry and its cases of the suite, which keeps the cases of `ChangeAccountSubscriptionUseCase`
     under that name; `scripts/audit-raw-sql.ts` with its key of `knip-baseline.json`; and the
     codemods of `scripts/migrations/`, with the `knip.json` entry that ignored the folder. The use
     case was written on 2026-04-07 (`7b510bb0e`) to create the subscription of an account that had
     none, the script on 2026-05-12 (`0c4d1fc2e`) to compare what each raw SQL statement names with
     the migrations and the schema, and the codemods on 2026-06-15 and 2026-06-16 (`3ce950d93`,
     `24cc6c032`, `205a80952`) for the transpile-only build, read in `git log`. Nothing resolved
     the use case: registration writes each new Organization's subscription and
     `ChangeAccountSubscriptionUseCase` changes one (_read on 2026-12-24:_ that use case left with
     its two routes, and plan row ADMINISTRATOR-PLAN-CHANGE-STAYS-IN-THE-DATABASE holds the
     requirement). Nothing ran the script and nothing live does
     its job, so RAW-SQL-NOT-CHECKED-AGAINST-THE-MIGRATED-SCHEMA is the requirement to build that
     check from zero. The results of the one-off codemods are in the tree; the generators
     `gen-build-projects.mjs` and `gen-vitest-source-resolution.mjs` no longer reproduced the
     committed files and have no replacement, so NEW-PACKAGE-BUILD-FILES-KEPT-BY-HAND holds the
     requirement of a generator for a new package, and ADR-0017 no longer tells the reader to run
     them.

## Amendment of 2026-12-13: what does not serve is torn down, and its intention stays in a plan row

1. **The rule.** By the rule the Product Owner and the Maintainer stated on 2026-12-13, what does
   not serve is torn down and is not put to a decision: its idea and its intention are written
   into its plan row, and it is built again, correctly, in the phase the plan gives it. It widens
   the rule of 2026-12-03, which covered code no production file uses: the TikTok client below
   was used by production and served nothing. A decision is still asked for what a removal leaves
   behind: stored data or a migration, the fate of a document, or a thing that still has a
   reader; decision D148 below is one.
2. **The TikTok provider.** It left on 2026-12-13 with #1131, by the decisions of the Product
   Owner and the Maintainer of that day D147 (option A) and D148 (option 1). The client of
   `packages/providers/tiktok/src/apiClient.ts`, written with the first commit of the tree on
   2026-03-08 (`5603d6be8`), was read that day against TikTok's documentation and matched no
   documented call: every documented success carries `error.code: "ok"` and the client raised on
   any `error.code`; the user information call is documented as a GET with `fields` in the query
   and the client posted a body; the upload is documented as a PUT of raw bytes with
   `Content-Range` and the client sent a multipart body; and the client confirmed each upload
   with a POST to `/v2/post/publish/`, which the documentation does not have. Its suite held 47
   cases against its own mocks. The package left whole, with its suites and its three
   registrations (`apps/api/src/providers/providerRegistry.ts`, `apps/workers/src/publishWorker.ts`
   and `apps/workers/src/mentionIngestWorker.ts`), and with it `axios` and `form-data`, which only
   it declared. Nothing connects a TikTok account or publishes to one: the OAuth configuration,
   the acceptance of `TIKTOK` when a channel is created, the variables `TIKTOK_CLIENT_ID`,
   `TIKTOK_CLIENT_SECRET` and `TIKTOK_REDIRECT_URI` with their entry of the secret catalog, the
   administrators' credential group and its connection test, the composer preview and the
   customer portal's rules, the seeded bundles and the plan options left with it.
3. **What stays.** TikTok stays in the catalog of Platforms as one not yet offered: its entry of
   `PROVIDER_CONFIGS` (`packages/shared/src/providers/providerConfig.ts`) has the status
   `coming_soon`, and the values `TIKTOK` of the enum `Provider` and `SOCIAL_TIKTOK` of the enum
   `CredentialGroup` stay in the schema, with no migration. Every other catalog that names TikTok
   as a member (limits, colors, costs, AI profiles, template rules, trend sets, the inbox filter
   and the k6 load tests) stays as it is.
4. **Where the intention lives.** The plan row of the TikTok Platform, in the area of the
   Platforms, holds its idea, its intention, the history of the package and the facts of TikTok's
   documentation with their source, for the Platform's turn. The entry of card C8 in the
   amendment of 2026-12-03, which said the OAuth connects a TikTok account and that
   `TikTokAdapter.createPromotedContent` and its error stay, reads what ran until this amendment.
5. **Legal and deployment impact.** No connect flow requests TikTok's scopes `user.info.basic` and
   `video.upload`, and the OAuth scopes inventory lists the two the catalog still names for TikTok,
   `video.publish` and `video.upload`, as unused. The `axios` row of the subprocessors inventory,
   the one dependency that reached TikTok, left with the package.
   `docs/deployment/DEPLOYMENT_CHECKLIST.md`: the TikTok row of §"Social network apps" names no
   operator app and no variable.

## Legal impact

- **Personal data**: recording these decisions changes no inventory row. DC-7 removed the models
  `AdminLoginAttempt`, `AdminUserPermission` and `AdminRoleHistory`, whose personal fields the
  `personal-data` inventory listed, with #1125, and their entries left the inventory with them,
  as did those of `ApiKey`, which that pull request removed, and DC-9 removed the models
  `TemplateCollaboration` and `TemplateCommit`, whose personal fields the inventory listed, with
  #1128, and their entries left the inventory with them; DC-8 removed `InstagramStoryProject`,
  whose `name` and `timezone` the inventory classified as not personal, with #1130, and their
  entries left it with them;
  `ConsentRecord` stays until LEGAL-5 decides it (PREG-6).
- **Cookies and browser storage**: none — PREG-5 chooses product events emitted from the server with
  no browser SDK, and cookieless analytics on the marketing site.
- **OAuth permissions**: none — the cards retire no connect flow, and C8's edit of `TikTokAdapter.ts`
  changes no behaviour (Context 4).
- **Recipients**: none — no recipient is added or removed by these decisions; if a cloud scanner is
  activated under PREG-7, LEGAL-1 registers it as a processor (STOR-14).
- **Retention and deletion**: no retention period changes, and the cards change no erasure path:
  when they were decided the ledger kept `audit/auditService.ts` and its retention as live code
  (C4). The removal of 2026-12-04 took out one erasure path, the administrators' purge of the
  audit log through `AuditService.cleanup`; the audit log's retention is the daily sweep of
  `DataRetentionService`, whose period it leaves as it was.
- **Consent and acceptance evidence**: PREG-6 records the acceptance of the terms, the privacy notice
  and the DPA per version as contractual evidence, separate from any consent (LEGAL-5); PREG-5's legal
  basis is set in LEGAL-1 and LEGAL-3 before the first event.
- **Controller or processor role**: none — no processing changes hands.

The section records facts for the register; it is not legal advice.

## Support impact

`docs/support/outbox-dead-letter.md — updated: the permissions of the three routes, who sees the two
actions, the fields the list sends, the menu entry, the quick action and the help section`, in the
pull request of the removal of the webhook dashboard surface, whose paths that page lists; none for
the other decisions of this record but one: no other page lists the paths they touch. The
exception is `docs/support/first-administrator.md`, which lists
`apps/api/src/auth/authServiceCore.ts`, a file #1125 edited to remove the two calls of
`recordLoginAttempt` from the administrators' sign-in; no sentence of that page describes what
the calls did, so it is not updated. `docs/support/classification/non-features.json — removed:
the entries of the three candidates of the customer API key slice`, in the same pull request.

## Deployment impact

- `docs/deployment/DEPLOYMENT_CHECKLIST.md — removed: OAUTH_ENCRYPTION_KEY`, in the pull request of
  DC-3, which deletes the variable (card C3; ADR-0034 decision 13 records the same removal).
- PREG-7: `none — this ADR records decisions already taken; the ClamAV service and its scanner switch (PREG-7) get their DEPLOYMENT_CHECKLIST rows in the unit that implements them (STOR-14), per CLAUDE.md's deployment documentation flow`

## Revisit if

- The deletion units of the cards C8 and C11, approved on 2026-12-11, ran with #1130 (DC-8 and
  DC-11). C12's deletion unit is #1126 and C9's unit is #1128.
- A third-party consumer of the public API exists: the OAuth 2.1 tier of PREG-1 is built then.

## Risks and Mitigations

| Risk                                        | Mitigation                                                                                                                             |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| A deletion drops an intention nobody mapped | Decision 1: every intention is served by live code, a row or an open question first                                                    |
| Live behaviour changes with a deletion      | Context 4: the HTTP series are replaced, the Redis list is unread, and the Redis `KEYS` call runs against a cache that is switched off |
| An undecided card is deleted early          | Its unit waits for explicit approval in the plan                                                                                       |
| A product question is decided by omission   | Decision 4: each question was decided explicitly, nine of them after research                                                          |

## References

- [UNUSED_CODE_INVENTORY.md](../reports/UNUSED_CODE_INVENTORY.md): the inventory the cards decide on
- The cards `dead-code-decisions.md` and the mappings `c8-c10-intent-coverage.md` and
  `c1-c7-c11-c12-intent-coverage.md` (`/root/.claude/omnipost-tools/research-2026-10-05/`, outside
  the repository; engram 1269, 1271, 1273, 1275 to 1278, 1280, 1289 to 1292, 1294 and 1295), measured
  on `main` `f47f9670`; the checks in execution on `20c4e9ea`
- The product-question research `preg-market-canon.md`
  (`/root/.claude/omnipost-tools/research-2026-10-06/`, outside the repository; engram 1309, 1314 and
  1317 to 1325)
