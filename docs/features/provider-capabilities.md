# Provider Capabilities Reference

Last updated: 2026-03-27

## Supported Providers

OmniPost's catalog of Platforms (`packages/shared/src/providers/providerConfig.ts`) holds 11 social media providers. Each provider adapter implements the `ProviderAdapter` interface from `@ports/core`. TikTok, whose catalog status is `coming_soon`, is not offered: it has no adapter, no connect flow and no publishing, and its capabilities are the plan's to define when the Platform is built (the plan row of the TikTok Platform, in the area of the Platforms).

## Capabilities Matrix

Read from each adapter on 2026-10-17: Publish, Schedule, Analytics, Comments, Replies, Threading and Mentions are its `capabilities` flags; Images, Videos and GIFs its `limits.allowedMedia`; Stories, Reels/Shorts, Carousel (more than one media item in one post), Hashtags, Links and Polls its publish path. Unknown means nothing in the provider's package decides the cell. The Mentions row was read again on 2026-12-04: Instagram and Facebook declare `mentions: false` and have no method that reads a mention, since the inbound webhook pipeline and its mention fetch left the tree, by the Product Owner's decision of that day; X and Bluesky declare `mentions: true` and implement `searchMentions`. No production code reads an adapter's `mentions` flag: the mention search picks its providers by whether the adapter implements `searchMentions` (`apps/api/src/providers/providerRegistry.ts:89-93`, searched with `rg` on 2026-12-04). Both APIs give mentions, as the plan row WEBHOOK-INGEST records. TikTok is not offered and has no adapter to read, so it has no column.

| Capability       | X       | Instagram | Facebook   | YouTube | LinkedIn | Telegram | Snapchat | Pinterest | Bluesky | Threads |
| ---------------- | ------- | --------- | ---------- | ------- | -------- | -------- | -------- | --------- | ------- | ------- |
| **Publish**      | Yes     | Yes       | Yes        | Yes     | Yes      | Yes      | Yes      | Yes       | Yes     | Yes     |
| **Schedule**     | Yes     | No        | Yes        | Yes     | Yes      | No       | No       | Yes       | No      | No      |
| **Analytics**    | Yes     | Yes       | Yes        | Yes     | Yes      | Yes      | Yes      | Yes       | No      | Yes     |
| **Comments**     | Yes     | Yes       | Yes        | Yes     | Yes      | No       | No       | No        | No      | Yes     |
| **Replies**      | Yes     | Yes       | Yes        | Yes     | Yes      | No       | No       | No        | No      | Yes     |
| **Threading**    | Yes     | Yes       | No         | No      | No       | No       | No       | No        | No      | No      |
| **Images**       | Yes     | Yes       | Yes        | No      | Yes      | Yes      | Yes      | Yes       | Yes     | Yes     |
| **Videos**       | Yes     | Yes       | Yes        | Yes     | Yes      | Yes      | Yes      | Yes       | No      | Yes     |
| **GIFs**         | Yes     | No        | No         | No      | No       | No       | No       | No        | No      | No      |
| **Stories**      | No      | Yes       | Yes        | No      | No       | No       | Yes      | No        | No      | No      |
| **Reels/Shorts** | No      | Yes       | Yes        | Yes     | No       | No       | No       | No        | No      | No      |
| **Carousel**     | Yes     | Yes       | Yes        | No      | Yes      | Yes      | No       | No        | Yes     | Yes     |
| **Hashtags**     | Unknown | Yes       | Yes        | Unknown | Unknown  | Unknown  | Unknown  | Unknown   | Unknown | Yes     |
| **Mentions**     | Yes     | No        | No         | No      | No       | No       | No       | No        | Yes     | No      |
| **Links**        | Unknown | Unknown   | Unknown    | Unknown | Unknown  | Unknown  | Unknown  | Unknown   | Yes     | Unknown |
| **Polls**        | Yes     | No        | In stories | No      | Yes      | Yes      | No       | No        | No      | No      |

## Per-Provider Details

### X (Twitter)

- **Auth**: OAuth 2.0 PKCE (S256)
- **Max characters**: 280
- **Max images**: 4
- **Max video duration**: Unknown (the adapter declares none)
- **Polls**: Up to 4 options, 5min–7day duration
- **Quote tweets**: Supported via `quote_tweet_id`
- **Thread publishing**: Multi-tweet threads with reply chaining
- **Rate limits**: 100 posts per 15 minutes per user ([X API rate limits](https://docs.x.com/x-api/fundamentals/rate-limits))
- **Webhook events**: none; no inbound receiver exists (the plan row WEBHOOK-INGEST)

### Instagram

- **Auth**: OAuth 2.0 through `api.instagram.com/oauth/authorize`; the adapter takes `accessToken` and `userId`
- **Max characters**: 2,200
- **Max images**: 20 (carousel; `maxMediaPerPost`)
- **Max video duration**: Unknown (the adapter declares none)
- **Content types**: Feed post, Story, Reel, Carousel
- **Comments**: Read via `GET /{media-id}/comments`, reply via `POST /{comment-id}/replies`
- **Thread publishing**: Carousel posts with multiple images
- **Webhook events**: none; no inbound receiver exists (the plan row WEBHOOK-INGEST)
- **Mentions**: not ingested (`mentions: false`); the API gives a professional account its mentions only by the webhook field `mentions`, read through `mentioned_media` or `mentioned_comment`

### Facebook

- **Auth**: Facebook Login / Pages API
- **Max characters**: 63,206
- **Max images**: 10
- **Max video duration**: Unknown (the adapter declares none)
- **Content types**: Post, Story, Reel
- **Scheduling**: Native via `scheduled_publish_time` parameter
- **Comments**: Read via `GET /{post-id}/comments`, reply via `POST /{comment-id}/comments`
- **Webhook events**: none; no inbound receiver exists (the plan row WEBHOOK-INGEST)
- **Mentions**: not ingested (`mentions: false`); the API gives them by the Page webhook field `mention` and on demand through `GET /{page-id}/tagged`

### YouTube

- **Auth**: Google OAuth 2.0
- **Max characters**: 5,000 (description)
- **Max video duration**: Unknown; a 9:16 video of at most 60 seconds is published as a Short
- **Content types**: Video, Short, Live Stream
- **Comments**: Read via `commentThreads.list`, reply via `comments.insert`
- **Analytics**: Views, likes, comments, shares, watch time, subscribers gained
- **Quota**: 100 uploads per day per project ([`videos.insert`](https://developers.google.com/youtube/v3/docs/videos/insert)); a channel's own daily upload limit is separate and has no published number
- **Webhook events**: none; no inbound receiver exists (the plan row WEBHOOK-INGEST)

### TikTok

- **Status**: Not offered. The catalog holds TikTok as `coming_soon`; there is no adapter, no connect flow and no publishing, and its capabilities are the plan's to define when the Platform is built (the plan row of the TikTok Platform, in the area of the Platforms)

### LinkedIn

- **Auth**: LinkedIn OAuth 2.0 (3-legged)
- **Max characters**: 3,000
- **Max images**: 9 (multi-image; `maxMediaPerPost`)
- **Max video duration**: Unknown (the adapter declares none)
- **Content types**: Text post, Image post, Multi-image, Video, Document (PDF), Poll
- **Polls**: Up to 4 options, 1–14 day duration
- **Documents**: PDF carousel via document upload API
- **Comments**: Read via `GET /socialActions/{activityUrn}/comments`, reply with `parentComment`
- **Webhook events**: none; no inbound receiver exists (the plan row WEBHOOK-INGEST)

### Telegram

- **Auth**: Bot API token
- **Max characters**: 4,096
- **Max images**: 10 (media group)
- **Max video duration**: Unknown (the adapter declares none)
- **Content types**: Text, Photo, Video, Poll, Media group; documents and audio are not on the publish path
- **Polls**: Quiz and regular polls via `sendPoll`
- **Inline keyboards**: `reply_markup` support on all send methods
- **Limitations**: no comments or replies (`comments: false`, `replies: false`); analytics come through `fetchAnalytics`
- **Webhook events**: none; no inbound receiver exists (the plan row WEBHOOK-INGEST)

### Snapchat

- **Auth**: Snapchat Login Kit (OAuth 2.0)
- **Max characters**: 250
- **Max images**: 1
- **Max video duration**: 60 seconds
- **Content types**: Story (single image or video)
- **Limitations**: Very limited public API for organic content
  - No comments/replies API
  - No DMs API
  - No Spotlight (requires partner access)
  - No polls, scheduling, or carousels
- **Analytics**: Creative status and basic story metrics
- **Webhook events**: none; no inbound receiver exists (the plan row WEBHOOK-INGEST)

### Pinterest

- **Auth**: Pinterest OAuth 2.0
- **Max characters**: 500 (pin description)
- **Max images**: 1 per pin
- **Max video duration**: 15 minutes
- **Content types**: Pin (image or video)
- **Board management**: Create boards and board sections
- **Analytics**: Pin impressions, saves, clicks, outbound clicks
- **Limitations**: No webhooks API, no comments API, Idea Pins deprecated (2024)

### Bluesky

- **Auth**: AT Protocol app password (`identifier`, `appPassword`); no OAuth
- **Max characters**: 300, checked as JavaScript string length
- **Max images**: 4
- **Max video duration**: no video (`allowedMedia: ["image"]`)
- **Content types**: Post, with up to 4 images
- **Threading**: No (`threading: false`, `maxPostsPerThread: 1`)
- **Comments/Replies**: No (`comments: false`, `replies: false`)
- **Mentions**: ingested through `searchMentions`; in a post, the facets `detectFacets` finds, minus any mention whose handle did not resolve (an empty DID, which the lexicon rejects), dropped before posting as the official app does
- **Links**: link facets from `detectFacets` (`linkCards: true`); no external card embed is built
- **Hashtags**: hashtag and cashtag tag facets from `detectFacets` are published (`#omnipost` as tag `omnipost`, `$aapl` as tag `$AAPL`), pinned by `packages/providers/bluesky/tests/BlueskyClient.sdk.test.ts`
- **Limitations**: No analytics API, no scheduling API, no polls, no stories
- **Webhook events**: none; there is no webhook processor and no firehose client

### Threads

- **Auth**: OAuth per the adapter's metadata (`accessToken` and `userId` credentials); the API's connect flow does not implement it
- **Max characters**: 500
- **Max media per post**: 10 images or videos; more than one is published as a carousel
- **Aspect ratios**: 1:1, 4:5, 9:16, 16:9
- **Max hashtags**: 30
- **Content types**: Text, image, video, carousel
- **Threading**: No (`threadingSupported: false`)
- **Comments/Replies**: `getComments` and `postReply`
- **Analytics**: `fetchAnalytics`
- **Limitations**: no scheduling (`schedule: false`), no mention ingestion (`mentions: false`), no webhook processor

## Authentication Requirements

| Provider  | Auth Type                                           | Required Scopes                                                                              |
| --------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| X         | OAuth 2.0 PKCE                                      | `tweet.read`, `tweet.write`, `users.read`                                                    |
| Instagram | OAuth 2.0 (`api.instagram.com`)                     | `instagram_basic`, `instagram_content_publish`                                               |
| Facebook  | Facebook Login                                      | `pages_manage_posts`, `pages_read_engagement`                                                |
| YouTube   | Google OAuth 2.0                                    | `youtube.upload`, `youtube.readonly`                                                         |
| TikTok    | Not offered                                         | Not offered                                                                                  |
| LinkedIn  | OAuth 2.0                                           | `w_member_social`, `w_organization_social`, `openid`, `profile`                              |
| Telegram  | Bot Token                                           | N/A (bot token is the auth)                                                                  |
| Snapchat  | OAuth 2.0                                           | `snapchat-marketing-api`, `snapchat-profile-api`                                             |
| Pinterest | OAuth 2.0                                           | `boards:read`, `pins:read`, `pins:write`, `user_accounts:read`                               |
| Bluesky   | AT Protocol                                         | N/A (`identifier` and `appPassword`)                                                         |
| Threads   | OAuth; the API's connect flow does not implement it | `threads_basic`, `threads_content_publish`, `threads_read_replies`, `threads_manage_replies` |

## Rate Limits

No adapter declares a limit and nothing in the product counts what a Channel published against one. The table holds what each provider's official documentation states for publishing from one account, read on 2026-12-26. TikTok is not offered and has no adapter, so it has no row; Snapchat's documentation was not read.

| Provider  | Per account                                                | Does the API tell what is left?                                                                                                                           |
| --------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X         | 100 posts per 15 minutes                                   | Yes, in the `x-rate-limit-*` headers of each answer                                                                                                       |
| Instagram | 100 or 50 posts per 24 hours; the guide states both        | Yes, [`content_publishing_limit`](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit) |
| Threads   | 250 posts per 24 hours                                     | Yes, `threads_publishing_limit` ([overview](https://developers.facebook.com/docs/threads/overview))                                                       |
| Bluesky   | 1,666 records created per hour, 11,666 per day             | In the headers of many of its services ([rate limits](https://github.com/bluesky-social/bsky-docs/blob/main/docs/advanced-guides/rate-limits.md))         |
| LinkedIn  | 150 requests per day per member                            | No ([Share on LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin))                                   |
| YouTube   | A daily upload limit, with no number                       | No; the refusal is `uploadLimitExceeded` ([errors](https://developers.google.com/youtube/v3/docs/errors))                                                 |
| Telegram  | One message per second in a chat, 20 per minute in a group | No ([FAQ](https://core.telegram.org/bots/faq))                                                                                                            |
| Facebook  | No number of posts stated                                  | No; the headers report calls, not posts ([rate limiting](https://developers.facebook.com/docs/graph-api/overview/rate-limiting))                          |
| Pinterest | No number of pins stated                                   | No; the headers report requests ([rate limits](https://developers.pinterest.com/docs/reference/rate-limits/))                                             |

## Webhook Processors

No provider has a webhook processor. The eight that existed, with the inbound pipeline they belonged to, left the tree on 2026-12-04, since no route received an event and they checked each delivery against a secret of each subscription, where Meta signs with the secret of the receiving application; the receiver is written again from zero in the plan row WEBHOOK-INGEST, which holds the header, algorithm and secret each Platform signs with as requirements to confirm against its documentation.

## The adapter interface

Read from the code on 2026-10-17. This section and the next two replace the provider system page, [`docs/architecture/PROVIDERS.md`](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/architecture/PROVIDERS.md), which was removed from the repository that day (git history keeps it; the link is its last version).

Each adapter is a class in `packages/providers/<name>/src/<Name>Adapter.ts` that implements `ProviderAdapter` from `@ports/core` (`packages/ports/src/ProviderAdapter.ts`), built by a `create<Name>Adapter` factory. The port holds `id`, `limits` (`ProviderLimits`: `maxChars`, `maxMediaPerPost` and `allowedMedia` required, the rest optional) and `capabilities` (`publish`, `schedule`, `analytics`, `comments`, `replies`, `threading`, `mentions`), and three required methods:

- `validateCredentials(credentials)`, which fails with `AUTH_INVALID` or `AUTH_EXPIRED`;
- `render(canonical)`, a pure transformation with no I/O;
- `publish(input, credentials)`, which fails with a `PublishError` (`packages/shared/src/types.ts`): `RATE_LIMIT`, `NETWORK`, `AUTH`, `VALIDATION`, `THREAD_INTERRUPTED` or `PARENT_TWEET_FAILED`.

The optional methods are `planThread` and `publishThread`, `fetchAnalytics`, `getComments`, `postReply` and `searchMentions`. An adapter never fetches credentials: the caller passes them to every call that needs them. Adapters compose the stateless helpers of `packages/providers/shared/src/helpers.ts` (credential checks, media upload with retry, HTTP status to `PublishError`) instead of inheriting from a base class. `apps/api/src/providers/providerAdapter.interface.ts` holds no interface: it re-exports `ProviderId` for the provider OAuth modules.

## Circuit breaker

Every provider package but Bluesky and Threads calls its provider through `ExternalApiCircuitBreaker` (`packages/adapters/external-apis/src/circuitBreaker.ts`). Its defaults, `DEFAULT_EXTERNAL_API_OPTIONS`, are a 10-second timeout, opening at 50% errors, a 30-second reset, and 3 retries with exponential backoff from 1 to 30 seconds with jitter; its states are `CLOSED`, `OPEN` and `HALF_OPEN`. It has no fallback by default: a failed write surfaces its error instead of a synthetic receipt, which fitness #25 holds. A read that may degrade opts in with `ANALYTICS_CB_OPTIONS` or `METADATA_CB_OPTIONS`, which serve the last cached response (30 minutes and 1 hour) and fail when there is none.

## Adding a provider

1. Add its value to the `Provider` enum of `infra/prisma/schema.prisma`, with a migration.
2. Add its metadata to `PROVIDER_CONFIGS` (`packages/shared/src/providers/providerConfig.ts`); the API's registry (`getProvidersWithAdapters`) lists a provider only when it is there.
3. Create `packages/providers/<name>/` with the adapter class and its factory. An existing adapter is the model to copy.
4. Route the provider's HTTP calls through `ExternalApiCircuitBreaker`.
5. Register the adapter where adapters are built: `createBuiltInAdapters` in `packages/providers/built-in/src/builtInAdapters.ts`, with the new package in that package's manifest and build references. The API's registry (`apps/api/src/providers/providerRegistry.ts`) and the two workers (`apps/workers/src/publishWorker.ts`, `apps/workers/src/mentionIngestWorker.ts`) build their adapters from it, so no composition root lists a provider. Each worker passes its own logger; the API's registry passes none, so its adapters build a logger of their own (plan row `LOGGER-FACTORY-PKGS`).
6. Give the package a `vitest.config.ts` and a `test` script, as `docs/development/TESTING_INFRASTRUCTURE.md` "How to extend" says; a contract test follows its section 6.
7. Classify the new OAuth scopes: `pnpm check:legal` (fitness #45) reads the provider adapters and fails on an unclassified scope.
