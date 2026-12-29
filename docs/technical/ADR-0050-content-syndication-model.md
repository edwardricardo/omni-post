# ADR-0050: Content syndication: one content piece with its publications per Channel, three entry doors, and copies the platform proposes and the Member confirms

- **Status**: Accepted
- **Date**: 2026-11-29
- **Decision-makers**: Product Owner ([GOVERNANCE.md](../GOVERNANCE.md))
- **Consulted**: —
- **Informed**: Maintainer
- **Supersedes**: —
- **Superseded by**: —
- **Amended**: 2026-12-26 — the content profile per Platform (`PlatformContentProfile`, §Context) left the tree in #1187; 2026-12-28 — which
  networks can be an origin by import, and how a post is chosen (§Amendment of 2026-12-28).
- **Related**: [ADR-0016](ADR-0016-channel-canonical-post-targeting.md) (one canonical post sent to
  Channels, the Platform taken from the Channel); [ADR-0028](ADR-0028-storage-configuration-and-media-access.md)
  and [ADR-0029](ADR-0029-media-upload-limits.md) (where the master file is kept and how large it
  may be); [ADR-0031](ADR-0031-domain-vocabulary.md) (Member, Channel, Platform; this record adds
  the words of syndication); [ADR-0044](ADR-0044-feature-ordered-plan.md) (the plan that holds the
  area this record opens)

## Context

1. **The request.** On 2026-11-29 the Product Owner asked whether the product has a clear concept
   of content syndication (translated): "Certainly syndication is the core of omni-post, but do we
   have that concept clear?" The answer was no: the concept is implicit and nothing decides it. A
   syndication model answers three questions: where a piece is born, what is sent (the same piece,
   an adapted one, or a derived one), and what triggers the sending.
2. **What the repository says**, read on `main` at `206907dcb` on 2026-11-29:
   - `docs/product` names neither syndication nor cross-posting. The plan's first mention is the
     item FACEBOOK-REEL-CROSS-POST-FAILS-SILENTLY of `docs/product/plan/areas.md`, found on the
     way and recorded with this decision.
   - The chain goes one way: a post is written in omni-post (F-14) and published to Channels (F-15,
     F-16).
   - Repurposing is promised by the marketing text ("Autonomous Post Repurposing")
     and read in the plan as AI-07 PARTIAL, AI-08 DEAD and SMELL-3, but its source must be an
     omni-post post: `RepurposeProposal.sourcePostId` (`infra/prisma/schema.prisma:3431-3451`, the
     relation at `:3446`). `Post` has no field that says it was born outside omni-post
     (`infra/prisma/schema.prisma:697-732`).
   - The pieces of a hub exist and are not proven to work: a content profile per Platform
     (`packages/core/domain/src/ai/PlatformContentProfile.ts:18`) and the `render` of each adapter
     (`packages/ports/src/ProviderAdapter.ts:131`), with defects read in the area A-PLATFORMS
     (DEF-181, DEF-182 and others). The adapter port reads analytics, comments and mentions, and
     never the account's own publications (`packages/ports/src/ProviderAdapter.ts:107-213`).
   - The chain has already decided the backbone: "a per-Channel record inside the Post is the only
     truth, and the post's status is derived from it" (`docs/product/plan/chain.md:595`, decided on
     2026-09-16 and confirmed on 2026-11-10).
3. **The research.** Four research passes on 2026-11-29, and a fifth that looked up the one
   compared product the first had missed, read primary sources only: the networks'
   developer documentation and developer terms, the vendors' own pages, standards bodies and the
   maintainers' writing. They asked what each of the 11 Platforms lets an application read of an
   account's own publications, what its terms say about republishing them, what competitors offer
   and how they sell it, and what is documented about the concept. The decisive sources are listed
   under [References](#references).

## Decision

Nine decisions. The first records the Product Owner's decisions; the rest build the model on them.

### 1. The Product Owner's decisions, 2026-11-29

- **D1.** Ideally the origin is omni-post; a publication made outside omni-post must also be able
  to serve as an origin.
- **D2.** omni-post is the tool, not the police: in the Product Owner's words (translated), "omnipost
  is the tool, not the police of what is allowed and what is not". What a Member may use on each
  network (mentions, calls to action, licensed audio, timing) is the Member's choice. The one part
  that is the tool's is each destination's hard limits (length, media count, format), without
  which the publication fails.
- **D3.** The sellable feature is any-to-any: any publication on any network is an origin for any
  other network, each destination with its nuances, besides the canonical post adapted to several
  networks.
- **D4.** Video clipping is part of this feature.
- **D5.** The proposal is written from a summary of the whole conversation, once it ends. This
  record and its plan area are that proposal.
- **D6.** Option B: the platform proposes and the Member confirms. Confirmation is one by one or in
  a batch; autopilot is an opt-in only, and only on a network whose terms allow it.
- **D7.** The feature is to set omni-post apart from its competitors. In the Product Owner's words
  (translated): "The idea is that it be a differentiator from the competition: offering what they
  offer is fine; offering more than them is what will give us a competitive advantage." SY-03 and
  SY-06, which none of the ten compared products offers whole, take the level of need of the part
  the competitors offer, counted by the plan's rule: for SY-03, picking from a ranked list of posts
  with drafts; for SY-06, results across networks without linked copies. What omni-post offers
  beyond that part is recorded as the differentiator.

### 2. Three entry doors

- **Create.** The piece is born in omni-post and is sent to the Channels (POSSE).
- **Import.** The piece is born on a network and becomes an origin in omni-post, which then sends
  it to the other Channels (PESOS, then POSSE). The entry degrades per network: an automatic read
  where the Platform's API and terms allow it, then a pasted link, then an uploaded master file. The
  door exists for every network; the research decides how automatic it is on each (the table under
  [References](#references)).
- **Derive.** The piece is born from the material of another piece.

A post that performs well is a trigger of a proposal (decision 6), not a fourth door.

### 3. Adapt, Derive and Create

- **Adapt**: the same material in another container, one copy per destination.
- **Derive**: new pieces made from the original's material, one original to many pieces.
- **Create**: the destination needs material the original lacks. It is outside syndication: a new
  piece is created.

Content syndicates well when its value does not depend on the context of its network, and it
travels from a rich format to lighter ones. This is the industry's experience, not a measurement.

| Family               | Platforms that receive it                                                                                                                                                                          | Adapt: the same material, to                                                                                   | Derive: new pieces                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Short text           | X, Bluesky, Threads, LinkedIn, Facebook, Telegram                                                                                                                                                  | each network's length, link and mention form; a cut text links to its original                                 | a quote image; a thread when it grows                                     |
| Thread               | X, by reply chaining; Bluesky and Threads once the Threading row is read (see Consequences)                                                                                                        | one long text where the length allows it (LinkedIn, Facebook, Telegram); a short post that links to the thread | a carousel of slides; short posts, one per idea                           |
| Long text            | LinkedIn (3,000 characters, and documents), Facebook, Telegram (4,096 characters)                                                                                                                  | a shortened version for X, Bluesky and Threads that links to the full original                                 | a thread; a carousel; quote images; short posts                           |
| Image and carousel   | one image: every Platform but YouTube; more than one item in a post: X, Instagram, Facebook, TikTok, LinkedIn, Telegram, Bluesky, Threads                                                          | each network's media count, aspect ratio and caption; a carousel cut to the network's maximum or split         | a text post from its content; single images                               |
| Short vertical video | Instagram and Facebook (Reels), YouTube (Shorts), TikTok, Snapchat (Stories; Spotlight for an allowlisted partner), Pinterest, Threads, X, LinkedIn, Telegram, Bluesky (through its video service) | each network's duration, ratio, cover and caption, rendered from the master file                               | still images; a text post from its words                                  |
| Long video           | YouTube, Facebook, LinkedIn (up to 30 minutes), Pinterest (up to 15 minutes), Telegram (50 MB through the cloud Bot API, 2,000 MB through a self-hosted one), X                                    | title, description and cover per network, from the master file                                                 | clips (decision 5); a thread, a long text or images from its content      |
| Ephemeral            | Instagram, Facebook and Snapchat stories                                                                                                                                                           | a vertical image or a short video, from the master file                                                        | none: it is a destination; a recorded live broadcast becomes a long video |

The per-network lists come from `docs/features/provider-capabilities.md`, which was read from the
adapters on 2026-10-17, corrected by the research: Bluesky takes video through its video service,
Snapchat publishes to Spotlight for an allowlisted partner, LinkedIn takes a video of 3 seconds to
30 minutes, and a Facebook profile is never a destination (only a Page is). Each list is verified
per network when the feature that uses it opens.

### 4. One content piece, its publications per Channel

- The content piece is the `Post`. Each per-Channel record the chain decided
  (`docs/product/plan/chain.md:595`) is one of its publications: the original's own, or a copy.
  The piece holds one original and its linked publications, and the post's status stays derived
  from them.
- Where the piece was born is an attribute of the piece: omni-post, or a network and the address
  of the original there. The attribute is additive: it adds a field to the piece, no aggregate,
  and changes no feature of the chain F-01 to F-19.
- A copy links back to its original where its network allows it, and the piece knows its copies.
  The way the link is carried (the caption, a first comment, a field of the network) is chosen per
  network when the feature that adapts opens (SY-01).

### 5. The master file at the centre

Every copy and every derived piece is produced from the master file the content piece holds. The
master is the original file: the one the Member holds and uploads, or one a network returns as the
original, as Telegram returns the posted file. A re-encoded or watermarked copy is never the
source. The networks' read APIs rarely give the original video: X returns playback variants, LinkedIn a 720p rendition, Bluesky an optimised
version of a video posted through its video service, and Instagram omits the media address of a
reel with licensed audio; YouTube's API has no download field and its policy forbids downloading,
and TikTok's read API returns links only. Telegram returns the posted file, and the data-portability
exports of YouTube and TikTok return the video only to users in the European Union and the United
Kingdom (YouTube adds Switzerland, TikTok the rest of the European Economic Area). The networks
also penalize visible watermarks and visibly recycled content.

### 6. The platform proposes, the Member confirms (option B)

- A proposal is a set of copies or derived pieces for other Channels. It is triggered by an import,
  by a publication, or by a post that performs well.
- The Member confirms each copy before it is published, one by one or in a batch. Nothing is
  published without that confirmation.
- Autopilot, publishing a proposal with no confirmation, is an opt-in of the Member, per network,
  offered only where the network's terms allow publishing without a person's action on each item.
  The developer terms of Pinterest, TikTok, LinkedIn, Meta, YouTube and X ask for a person's action
  on each publication or a consent before it: Meta asks for consent before publishing, and reading
  LinkedIn's ban on automated posting as an action on each item is an inference (References).

### 7. Vocabulary

| Word        | Meaning in the product                                                                                                  |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| original    | The publication every copy and derived piece comes from, wherever it was born                                           |
| copy        | A publication of the original on another network                                                                        |
| syndication | Sending an original to other networks as copies; also one such copy                                                     |
| POSSE       | "Publish (on your) Own Site, Syndicate Elsewhere": the original is born in omni-post (Create), then copied              |
| PESOS       | "Publish Elsewhere, Syndicate (to your) Own Site": the original is born on a network and recorded in omni-post (Import) |
| backfeed    | The interactions on the copies (comments, replies, reactions) brought back to the original                              |

Product language avoids "repurpose" and "reuse". In the networks' policies these words name
penalized conduct with other people's content: YouTube's "Reused content refers to channels that
repurpose content that's already on YouTube", and Facebook's "Unoriginal content reuses or
repurposes another creator's content repeatedly without crediting them". A feature that sells
publishing one's own content on other networks should not describe itself in the words that name
the conduct those networks penalize.

### 8. Any-to-any is one importer and one renderer per Platform

Each Platform has one renderer, which turns a content piece into that Platform's publication (the
`render` of the adapter port, `packages/ports/src/ProviderAdapter.ts:131`), and one importer, which
turns that Platform's publication into a content piece by its API where the API and the terms allow
it, else by its link or an uploaded file. Any origin reaches any destination through the content
piece: 11 importers and 11 renderers, 22 translations, instead of 11 x 10 = 110 translations
between pairs of networks. The renderers are the ones creation uses, so the canonical post adapted
to several Channels and any-to-any are one feature with two doors. Each Platform feature's done
includes its renderer and, where the API and the terms allow it, its importer.

### 9. The plan

The chain F-01 to F-19 does not change. The area A-SYNDICATION of `docs/product/plan/areas.md`
holds six features: SY-01 Adapt, SY-02 Import, SY-03 Proposals tray, SY-04 Derive: clipping, SY-05
Derive: text and image, and SY-06 Per-content results and backfeed. Building waits for its place in
the route, after the chain. SY-03 absorbs AI-07, AI-08 and SMELL-3, the performance trigger, and
SY-01 takes the several Channels that F-15 and F-16 leave for later.

## Rationale

- **One piece with linked publications.** Netnews draws the line: an article "crossposted" to
  several newsgroups is one article, while posting "the same text as part of each of several
  articles" is something else (RFC 5536). One identity is what lets the product show the results of
  one content across its copies and bring back the interactions on each. The competitor research
  found almost nobody who links copies to their origin in one metric, and nobody who detects a
  high performer and proposes versions for other networks on its own.
- **Option B.** The developer terms of Pinterest, TikTok, LinkedIn, Meta, YouTube and X ask for a
  person's action on each publication or a consent before it, and the competitors who adapt per
  network all start from a person's request: "The speed is AI. The judgment is yours." (Agorapulse's page for its assistant). An
  opt-in autopilot per network keeps the speed where a network allows it and the person where it
  does not.
- **The master file.** The networks seldom give the original video and penalize what looks
  recycled, so a copy made from a network's re-encoded rendition is worse and riskier than one made
  from the original file.
- **22, not 110.** A change to one Platform touches its importer and its renderer, not the 20
  translations that would name it, and creation reuses every renderer.
- **The vocabulary.** The IndieWeb words (POSSE, PESOS, backfeed) and the plain words original and
  copy describe the model exactly and carry no penalty in any network's policy.

## Alternatives Considered

- **Autopilot by default.** Not taken. Pinterest requires that "the end user must choose each Pin
  to be published"; TikTok requires an express consent, a preview and a privacy level picked by
  hand before each upload; LinkedIn's API terms forbid using its APIs "to automate posting on the
  LinkedIn Services"; Meta requires consent "before publishing content"; YouTube requires that the
  user "expressly consent" to an action before its execution; X requires to "Obtain permission to
  post the content". It stays available as an opt-in, per network, where the terms allow it.
- **Pairwise translations, 11 x 10.** Not taken. 110 translations to write and keep instead of 22,
  each Platform change touching 20 of them, and none shared with creation.
- **A syndication record beside the post.** Not taken. The chain's per-Channel record is already
  the publication, and an origin attribute on the piece completes it without a second truth.
- **Copies made from a re-encoded or watermarked copy a network returns.** Not taken: the master is
  the original file (decision 5).

## Consequences

- The plan gains the area A-SYNDICATION. The "several Channels" that F-15 and F-16 leave for later
  point to SY-01, and the chain does not otherwise change.
- AI-07 and AI-08 stay in their area under their ids, absorbed by SY-03, and SMELL-3 moves to the
  new area. The repurposing code that exists (detection and the list of proposals) is SY-03's
  starting point; its source widens from an omni-post post to any content piece. Whether its
  `Repurpose` names change is decided when SY-03 opens.
- Each Platform feature of A-PLATFORMS includes its renderer and, where allowed, its importer in its
  done.
- Whether X can be an origin waits for the legal reading of its Developer Agreement, which forbids
  to "distribute, redistribute, syndicate" Licensed Material and has no exception for the user's own
  posts. The research reads Pinterest as an origin by link or upload only, since its guidelines
  forbid storing what the API returns and creating new content from Pins.
- The developer terms were read through a fetch tool that returns extracts, and their clauses are
  quoted as returned. A legal reading of each clause is pending: plan item
  SYNDICATION-TERMS-LEGAL-READING.
- `docs/features/provider-capabilities.md` declares Bluesky without video, against the research,
  and its Threading row needs a reading of what the project means by threading: plan item
  PROVIDER-CAPABILITIES-CONTRADICTS-RESEARCH.
- The marketing and investor documents promised "autonomous" repurposing in the words this record
  avoids: plan item MARKETING-PROMISES-REPURPOSING-WORDING. Amended on 2026-12-04: those documents
  left the tree by the Product Owner's decision of 2026-12-03, and the plan item closed with them
  (read on 2026-12-04 in the change and the plan).
- Each new feature's level of need comes from the plan's rule over the competitor research, counted
  against the ten compared products: SY-01 Mandatory (10 of 10, a core job), SY-02 Interesting (2), SY-04
  Interesting (1), SY-05 Nice to have (4). By D7, SY-03 takes the level of its part offered by 4 of
  10 (Nice to have) and SY-06 that of its part offered by 5 (Necessary). Each count, with its
  products and pages, is in the area A-SYNDICATION.

## Amendment of 2026-12-28: the origins each network allows, and who confirms

The Product Owner's decisions of 2026-12-28, after the terms and the documentation of the twelve networks were read.
D3, decisions 3, 5, 6 and 8 and the table under [References](#references) stay above as they were decided. What
changes:

1. **Any network is still an origin, by one of two doors.** By import: Facebook, Bluesky, Telegram, Instagram (with
   the prior permission of Meta), X, Threads and Google Business (the three with the permission of the owner of the
   account; what is read from Google Business is kept 30 days at most), and YouTube, of which only the texts are imported. By the uploaded original file, with the link kept
   as a reference: TikTok, Pinterest, LinkedIn and Snapchat. This replaces, in that table, every entry of those
   four other than the upload: the automatic origin of a LinkedIn page and of a member in the European Economic Area,
   the text of TikTok by polling, the automatic origin of Snapchat for an allowlisted partner, and Pinterest by its
   link. What is published from the product is copied to any network,
   because its original is already here.
2. **For a video the original file is asked for almost always**, since what a network returns is encoded again;
   Telegram returns the file that was posted.
3. **The import starts from the list of posts of the customer's own connected accounts.** Pasting a link only looks
   for the post in that list. A post of an account that is not connected is not copied.
4. **Confirming.** The screen shows every final post and one button approves the whole. On Pinterest each Pin has its
   own box, born unmarked, with no "select all". A post whose text or media changes after the approval is approved
   again, only that one.
5. **Google Business joins the networks of the table**, which had eleven.

The work is in the plan rows of area A-SYNDICATION. Asked of LinkedIn and Snapchat in writing: whether their limit
holds for the customer's own posts too.

## Legal impact

`none — a decision record and plan rows; no personal data, cookie or storage key, OAuth scope,
recipient, retention period, acceptance record or controller role changes. The features it plans
will read the networks' publications with new read scopes and store them: each records its legal
facts when it opens`

## Support impact

`none — no page under docs/support/ describes a path this record changes; each feature it plans
writes its page when it opens`

## Deployment impact

`none — no repository variable or secret, runtime variable, external account or post-deployment
check is added, changed or retired`

## Revisit if

- The legal reading finds that a clause forbids a door on a network: that network's entry changes
  and this record is amended.
- A network's terms change on publishing without a person's action on each item: the networks
  where the autopilot is offered change.
- A network's API starts returning the original media file: the master file may be taken from it.
- The Product Owner decides the autopilot by default.

## Risks and Mitigations

| Risk                                                       | Mitigation                                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A network reads a copy as unoriginal and reduces its reach | Copies come from the master file and link to the original where the network allows it |
| A clause read from an extract means something else         | The legal reading is a plan item; a feature checks it for its network when it opens   |
| A network withdraws read access an importer relies on      | Import degrades to a link and then to an uploaded file, so the door stays open        |
| The per-network lists of the family table are out of date  | They are verified per network when each feature opens                                 |
| Autopilot publishes on a network whose terms forbid it     | It is an opt-in, offered per network only where the terms allow it                    |

## References

- [areas.md](../product/plan/areas.md), the area A-SYNDICATION and the items it names;
  [chain.md](../product/plan/chain.md), the decision of F-16 at line 566
- `docs/features/provider-capabilities.md`, the capabilities matrix

Primary sources, each accessed on 2026-11-29; a page's own date is given where it shows one. The
developer terms were read through a fetch tool that returns extracts, and a legal reading is pending.

| Platform              | Entry as an origin, by the research                                                | Decisive sources                                                                                                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X                     | Automatic and paid; the terms decide whether it can be an origin                   | https://docs.x.com/x-api/posts/timelines/introduction.md; https://docs.x.com/developer-terms/agreement.md (last updated 2026-04-27), III.A(d); https://docs.x.com/developer-terms/policy.md                                                                          |
| Bluesky               | Automatic                                                                          | https://github.com/bluesky-social/atproto/blob/main/packages/api/lexicons/app/bsky/feed/getAuthorFeed.json; https://github.com/bluesky-social/bsky-docs/blob/main/docs/tutorials/video.mdx; https://bsky.social/about/support/tos                                    |
| Facebook Page         | Automatic                                                                          | https://developers.facebook.com/docs/graph-api/reference/page/feed; https://developers.facebook.com/terms/dfc_platform_terms/ (last updated 2026-02-03), 3.c.ii.3; https://developers.facebook.com/devpolicy/, 1.7                                                   |
| Facebook profile      | By link; never a destination                                                       | https://developers.facebook.com/docs/permissions; https://developers.facebook.com/blog/post/2018/07/31/platform-update-publish-permission/                                                                                                                           |
| Instagram             | Automatic by polling; an upload when the media address is omitted                  | https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media.md; https://developers.facebook.com/devpolicy/, 6.2                                                                                                                       |
| Threads               | Automatic                                                                          | https://developers.facebook.com/documentation/threads/retrieve-and-discover-posts/retrieve-posts.md; https://developers.facebook.com/documentation/threads/webhooks.md                                                                                               |
| LinkedIn organization | Automatic, for a vetted application                                                | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api; https://www.linkedin.com/legal/l/api-terms-of-use, 3.1(9) and 3.1(26); https://learn.microsoft.com/en-us/linkedin/marketing/restricted-use-cases                         |
| LinkedIn member       | By upload or link; automatic only for members in the European Economic Area        | https://learn.microsoft.com/en-us/linkedin/shared/authentication/getting-access; https://learn.microsoft.com/en-us/linkedin/dma/member-data-portability/member-data-portability-3rd-party/; https://learn.microsoft.com/en-us/linkedin/marketing/developer-ai-policy |
| YouTube               | Detection and text automatic; the video by upload                                  | https://developers.google.com/youtube/terms/developer-policies, III.E.1, III.E.3.b, III.E.3.d and III.E.4.h                                                                                                                                                          |
| TikTok                | Detection and text by polling; the video by upload                                 | https://www.tiktok.com/legal/page/global/tik-tok-developer-terms-of-service/en (last modified 2025-12-26); https://developers.tiktok.com/doc/content-sharing-guidelines (last updated 2026-08-04)                                                                    |
| Pinterest             | By link or upload                                                                  | https://policy.pinterest.com/en/developer-guidelines                                                                                                                                                                                                                 |
| Telegram              | Automatic from the moment a bot joins the channel; earlier posts by link or upload | https://telegram.org/tos/bot-developers; https://core.telegram.org/api/terms, 1.5; https://telegram.org/tos/content-licensing                                                                                                                                        |
| Snapchat              | Automatic only for an allowlisted partner; otherwise by upload                     | https://www.snap.com/terms/business-services (effective 2024-09-30), 2(a) and 2(b); https://www.snap.com/terms/developer (effective 2025-01-31)                                                                                                                      |

The concept and the vocabulary:

- POSSE, PESOS, syndication and backfeed: https://indieweb.org/POSSE, https://indieweb.org/PESOS,
  https://indieweb.org/syndication, https://indieweb.org/backfeed
- Crossposting as one article with many destinations: RFC 5536,
  https://www.rfc-editor.org/rfc/rfc5536.txt
- "Repurpose" and "reuse" in the networks' policies: https://support.google.com/youtube/answer/1311392
  (YouTube, 2025-07-15), https://creators.facebook.com/blog/combating-unoriginal-content (Facebook,
  2025-07-14)
- Originality and watermarks: https://creators.instagram.com/recommendations-and-originality
  (Instagram, 2024-04-30), https://about.fb.com/news/2026/03/rewarding-original-creators-on-facebook/
  (Facebook, 2026-03-13)

The market: the counts behind each new feature's level of need, against the ten compared products
(Metricool, Sendible, Agorapulse, Hootsuite, Sprout Social, Buffer, Vista Social, Loomly, Predis.ai,
ContentStudio). A cell counts when a vendor page read in full shows the feature; a search snippet
and an answer the research left unclear do not.

- A version of one post per network (SY-01), 10: Buffer (https://buffer.com/ai-assistant), Hootsuite
  (https://www.hootsuite.com/whats-new/repeat-whats-working-in-analytics), Agorapulse
  (https://support.agorapulse.com/en/articles/15972276-how-to-repurpose-content-with-archie),
  Metricool (https://help.metricool.com/en/article/content-planning-full-guide-faqs-cs7alr), Vista
  Social (https://vistasocial.com/insights/content-reuse/), Predis.ai
  (https://predis.ai/features/social-media-scheduler/), Sprout Social
  (https://sproutsocial.com/product-updates/2025-q3/), ContentStudio
  (https://contentstudio.io/composer), Sendible (https://www.sendible.com/features/compose-box) and
  Loomly (https://www.loomly.com/blog/introducing-loomlys-next-generation-post-builder).
- Import of a publication made outside the tool (SY-02), 2: Metricool (the help page above) and
  ContentStudio (https://docs.contentstudio.io/article/1199-video-clipping).
- Picking from a ranked list of posts with drafts, the part of SY-03, 4: Hootsuite (the page above
  and https://blog.hootsuite.com/ai-content-creation-tools/), Agorapulse (the help page above),
  Metricool (https://newsletter.metricool.com/p/4-tricks-to-create-content-with-less-effort), Vista
  Social (the page above). Proposals made on its own: none.
- Clipping (SY-04), 1: ContentStudio (the clipping page above).
- Derived pieces of another family (SY-05), 4: Buffer (the page above), Metricool (the newsletter
  above), Agorapulse (https://www.agorapulse.com/solutions/archie-ai-content-repurposing-tool/),
  Predis.ai (https://predis.ai/use-cases/twitter-carousel-maker/).
- Results across networks without linked copies, the part of SY-06, 5: Buffer
  (https://buffer.com/pricing), Hootsuite (https://www.hootsuite.com/whats-new/cross-network-posts-table),
  Agorapulse (https://www.agorapulse.com/pricing/), ContentStudio (https://contentstudio.io/pricing),
  Predis.ai (https://predis.ai/ai-social-media-manager/). Results per content across copies linked
  to their origin: none.
