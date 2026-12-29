# The plan

OmniPost is, in the Product Owner's words of 2026-11-25, "a manager, creator and planner of content
for social networks". Its scope is everything the networks' APIs allow to a product like ours, by hand and with AI;
whatever the AI model or its provider, "the functionalities must be the same". By the decisions of 2026-12-28 the
functions stay the same and the models that serve each one do not: a task shows only the models that can do it, and
nothing read from Snapchat goes to an outside AI
([With AI and without it](#with-ai-and-without-it)).

This is the one plan for the whole product and, in the Product Owner's words, "the non-negotiable
guide" of what the product is. It holds everything the product must do, ordered by dependency: for
each application, what is built, in which order, and when it is finished. Nothing is built that the
plan does not hold. What it does not contemplate is added to it first, with its
[level of need](#the-level-of-need) and its place.

Every status comes from reading the code, on the date its record gives, and at `main` `a72e0525` on 2026-11-10
where it gives none; nothing was run. A feature's record is read again against the code when the feature opens.

The rules of `CLAUDE.md` send
cross-cutting work and out-of-scope findings here ([ADR-0044](../technical/ADR-0044-feature-ordered-plan.md)).

## How it is organised

| File                                           | What it holds                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------------- |
| [plan/chain.md](plan/chain.md)                 | Features F-01 to F-19, full records                                              |
| [plan/areas.md](plan/areas.md)                 | Ten areas outside the chain, one line per feature until their turn               |
| [plan/cross-cutting.md](plan/cross-cutting.md) | Work of no feature: CI, gates, dependencies, the test system, the security slice |
| [plan/off-the-map.md](plan/off-the-map.md)     | Rows the code already shows as done, closed                                      |

## How the plan is queried

The plan's files are read by one parser, run on demand and never stored: every feature and every item is a record
with its id, file, line, title, owner, who, today, need, dependencies, state, evidence, done condition, tags and
mentions. `pnpm plan:show <id>` prints one record, `pnpm plan:list` lists records by kind, file and any field (`--json`,
`--count`), and `pnpm plan:check` fails while a line of these files fits no shape or a part of their structure is
missing. A comparison, a copy, a count or a
filter over the plan runs on these records, and a reader is given the rows it must judge, never a whole file. The
parser is `scripts/plan/plan-records.mjs`. It walks each chain record with the walker the plan-closure check walks a
closed feature's record with, so a line that check refuses fails `pnpm plan:check` too.

## The level of need

Every feature carries one level, in its `Need` field or column.

| Level         | Meaning                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------ |
| Mandatory     | There is no product without it: its absence rules the product out.                         |
| Necessary     | Buyers ask for it. Its absence is a serious objection to buying.                           |
| Commonplace   | Every product has it. Doing it well wins no buyer; doing it badly loses one.               |
| Nice to have  | It adds real value: it keeps customers or raises what they pay. Its absence loses no sale. |
| Interesting   | It is emerging: a bet on a need not yet proven.                                            |
| Waste of time | It returns little or lies outside the product's focus. It does not enter the plan.         |

A rule gives the level. It counts how many of ten competing products offer the feature, in a
comparison of May 2026 repeated on 2026-11-26 with a source and a date for every finding. From 2026-12-28 the
counts are made over the ten of the comparison of 2026-12-27: Buffer, Hootsuite, Later, Metricool, Agorapulse,
Sprout Social, Loomly, Sendible, Vista Social and ContentStudio. A count is a floor, because "not found" does not
mean "does not have it", so a level never goes down only because the new count is lower: when the turn of that row
comes, each of the ten is looked up again.

- 8 or more: Mandatory when the feature is itself a core job, Commonplace when it is not. The core
  jobs are to sign in, connect an account, create content by hand and with AI, schedule, publish,
  measure results, work for several clients with approval, and pay.
- 5 to 7: Necessary, or Nice to have when nearly all sell it only as an add-on or in their
  enterprise plan.
- 3 or 4: Nice to have.
- 1 or 2: Interesting.
- None of the ten: Interesting or the lowest level, which the Product Owner decides feature by feature; where
  competitors offer a part of the need, the Product Owner may give the level of that part, as decided on
  2026-11-27.

A feature no product publishes, because it serves the operator, takes the first rule that fits:

1. An operator action that stands in for a customer feature takes that feature's level.
2. A legal obligation is Mandatory.
3. What the product cannot start without is Mandatory.
4. The rest is measured against the primary sources of its domain, such as a security standard.

A level is revised by repeating the comparison, never by hand: each product is looked up again,
each finding is recorded with its source and its date, and the rule gives the level. A changed
level goes to the Product Owner with its evidence. A feature added to the plan gets its level the
same way.

## Rules

- A feature is something a person does. A slice is one thin feature in full: its steps go bottom-up, one
  application at a time, and it closes when a proof that crosses the seam between applications passes and its
  four documentation lines (legal, support, developers, deployment) are answered. "Not applicable", with its
  reason, is an answer.
- A slice of the credential model ([ADR-0034](../technical/ADR-0034-credential-model.md)) is sized in lines of
  code, and one of more than about 400 is split: its row names in its done condition the chain of pull requests
  it splits into.
- A proof starts from the state the earlier features leave. It writes no row directly.
- Order: dependency first. Among features that do not depend on each other: on the main journey, then the one
  that unblocks more, then the one closest to done. A tie is the Product Owner's call.
- One slice at a time by default. The order is revisited only when a feature closes; what appears in between
  is attached to its feature or its area as an undecided item, decided when that feature or area opens.
- A phase between two features takes the items of [cross-cutting](plan/cross-cutting.md) of its theme, as the
  Maintainer decided on 2026-12-03.
- Tracking: the chain table says where each feature stands. `State` is `open` until the feature's first pull
  request; `in progress` from that pull request, which also writes into the feature's record the cut the Product
  Owner confirmed (which attached items enter, which wait); and `closed` when its proof of done passes on `main`.
  The pull request that closes a slice updates, in the same change, the feature's row (`State`, and `Closed by`
  with its own number), the `Today` line of the feature's record and each item it resolved, whose text then
  starts with `Closed by #<n>`, or, when a decision and no pull request resolves it, with
  `Closed by decision of the <Product Owner|Maintainer> on <YYYY-MM-DD>: <the decision>`. Neither form has
  punctuation of its own: the rest of the item's text follows it. The merge commit and the date are read from
  the pull request.
- A verdict that an item is fixed counts only when the fixing commit is an ancestor of `main`
  (`git merge-base --is-ancestor <sha> main` exits 0). A report that verified a fix on another branch names that
  branch, and the item stays open until the fix reaches `main`.
- A closed feature holds no open item: every item of its record is closed in one of those two forms, and fitness #56
  (`pnpm check:plan-closure`, [ADR-0046](../technical/ADR-0046-feature-closes-with-no-open-item.md)) fails
  while one is not. A feature with an open item stays `in progress`. The areas outside the chain have no state,
  so the check judges a feature of an area once it joins the chain table.
- An item with code closes only when lint shows zero warnings, the typecheck, every fitness check and every test
  are green, the open items of its record are closed and the dependency-freshness walk of ADR-0018 has passed.
  Its evidence meets three rules: a fitness the item relies on was measured against the real sites it must catch,
  a test of an operation called atomic exercises the staggered interleaving, and the closing verdict names the ref
  it was verified against, which is `main`.
- An old item is attached to its feature first; its viability is decided when the feature opens.
- When a feature opens, its approach is checked against the current documentation of the vendor APIs, models and
  libraries it uses, which change fast. A new Platform adapter reuses the inbox and outbox, the Unit of Work
  and the scheduler, and opens no parallel path.
- A finding a task makes outside its scope is attached in the same pull request, with a descriptive upper-case id,
  `path:line` evidence and the task that found it: to its feature, to [cross-cutting](plan/cross-cutting.md) when it
  belongs to no feature. An idea is attached the same way, to its feature or its area, as an undecided item that is
  decided when that feature or area opens.
- A finding recorded only on a branch that has not reached `main` is not a row of the plan. The pull request that
  lands such a branch attaches each open finding the branch records as a row, under a descriptive upper-case id, in
  the same change, and does not carry over the branch's own finding numbers. The branches
  `workstream/admin-scheduling-tenant-scope`, `workstream/ncor8-1b`, `workstream/ncor8-1c-10`, `tmp/order12-full`,
  `workstream/publish-job-id-contract`, `workstream/saga-failure-names-its-step` and
  `feature/post-publish-partial-failure` record such findings, numbered from SMELL-140.
- The accepted decision records under `docs/technical/` are cited, never reopened.
- A feature outside the chain has one line until its turn comes; it gets its full record when it is scheduled.
- An item's id never changes once given and is never given to another item. When an item splits, one part keeps
  the id and each other part takes a new one.
- Vocabulary (ADR-0031): Organization, Workspace, Member, Channel, Platform.

## What every function on a Platform obeys

Decided by the Product Owner on 2026-12-27 and 2026-12-28, after the plan was read against the official
documentation of the twelve Platforms. A row applies these rules without repeating them. A row that departs from one
says which decision of the Product Owner makes the exception.

### One Platform at a time

- A product is one whole Platform: connect, publish, schedule, comments and results. Each is finished before the next
  one is built, and sending the same content to several Platforms comes after them, adding one at a time.
- The opening to the public waits until several Platforms are ready. Until then the product is used by pilot
  customers: chosen ones, who know it is not open yet.
- No Platform opens to the public on its starting quota or without the review its functions need. Google Business is
  the exception: its approval is enough, and more quota is asked for from 70 % of average use, with even traffic, which
  is when Google grants it.

### Built as if every Platform had already approved

- "It is built all the same, on the premise that every provider will be 100% operative at some point, after asking
  for every approval and passing the audits" (the Product Owner's words, translated). An approval, a review, an
  audit, an allowlist, a pilot programme, a contract or a larger quota is a request that
  PENDING-APPROVALS-OF-THE-PLATFORMS lists; it is never a condition of the scope, the design or the order of a
  function.
- What an interface offers to nobody, or to no company of our kind, is not built.
- What a Platform forbids and its interface allows is built and starts turned off. Turning it on takes two people and
  the written permission of that Platform, which is kept.

### When a Platform has not answered, or says no

- A request is one of two kinds. A permission is needed when the thing cannot be done, or is forbidden, without it: the
  function stays off until it is granted. A clarification is asked for when the Platform neither forbids nor allows
  the thing: the function works meanwhile, with the product's own reading of the rule written down and a switch that
  turns it off at once.
- A function that waits for a permission has its tab built in its place, with the mark "To be approved": what was
  asked for, to whom, when, and its state (to ask, asked, approved, refused). The administrators of OmniPost and the
  pilot customers see it; the public sees the tab once it is approved. When it is approved the mark leaves and the
  function is turned on with no change of code.
- When the answer is no, the function is off for everybody. The mark changes to "Refused", with the date and the
  answer, and only the administrators of OmniPost see it; the customer reads the Platform in the line at the foot of
  the page, with the reason. Whoever was using the function is told before it is turned off, and the substitute that
  its row names, where there is one, is turned on by itself.
- A refused function is never removed, so that it can be asked for again. Its code stays, turned off, with its row in
  the plan, and does not count as unused code.
- Silence is never a yes. A request with no answer in 30 days is sent again, and a refused one is asked again when the
  Platform changes its rules.

### Where a function lives

- A function that several Platforms have, or that another one could add, is one page with a tab for each Platform
  (listening, analytics, hashtags, trends, lives). When it is not clear whether another could add it, it goes here.
- A function of one Platform by its nature lives in the section of that Platform (the boards of Pinterest, the
  business profile of Google).
- Daily work that crosses every Platform is one list with a filter by Platform (inbox, calendar, approvals), and each
  item shows only the actions its Platform allows.
- The tabs are those of the Platforms the customer connected that have the function. The connected ones without it have
  no tab: one line at the foot names them, with the reason. A tab shows only what its Platform gives, with no disabled
  button.
- Figures of different Platforms are never added up or mixed. Comparing the customer's own Platforms is one more tab
  of the analytics, "Compare", which adds nothing up. What is added up is the product's own: clicks on its links,
  posts made, messages answered.
- Each Platform declares its functions in one place (FUNCTIONS-OF-EACH-PLATFORM-DECLARED-ONCE). What a customer sees
  comes from there and from the record of the connected account (CONNECTED-ACCOUNT-RECORD): its type or level, the
  permissions granted, the role of the person who connected and the requirements of the Platform it meets. The record
  is refreshed once a day, less often on X, and whenever the Platform refuses something for lack of permission; the
  administrators of OmniPost see it too. What is missing is explained with the step to get it.

### How the product talks to a Platform, and to the customer about it

- Where a Platform has a webhook for something, the webhook is used. Asking on a schedule is for what has none, and the
  backup of what has one. The figures of a post come from the scheduled reading; the one exception is the final
  figures of an Instagram story, which arrive by webhook.
- The customer is told what each Platform allows, what it does not and how to go on (NOTICE-OF-WHAT-A-PLATFORM-ALLOWS).
- When the product stops something because a Platform forbids it, the notice names the rule with its link, in a friendly
  tone, and warns that insisting may lead to the suspension of the service on that Platform. Each notice is recorded.
  What the product stops is not a fault of the customer; what a Platform refuses, or complains about, after a notice
  may open a case (CASES-OF-BREACH).
- The labels of the product are written in English. The other languages are decided apart.

### With AI and without it

- No function needs the AI to be finished: each has its whole way by hand or by fixed rules, and one that would have no
  such way is not designed like that. The AI is an aid that the customer turns on and off by Workspace, by function
  and by Platform. Turning it off loses no data. A text or an image made by AI says so to the Member.
- What the customer writes may go to any of the AI providers the product works with (AI-MODELS-BY-TASK lists them).
  What other people write (comments, messages, mentions and their images) goes only to a provider under a
  zero-retention agreement, by which it keeps no copy except of what it flags for abuse.
- Each task shows only the models that can do it, and when none can it says why.
- Nothing read from Snapchat (posts, images, figures, messages) goes to an outside AI until Snap allows it in writing: for Snapchat the AI writes only
  from what the customer wrote in the product.

### What a function is sold as, and what it leaves when it closes

- There are two plans, base and upper, charged by Workspace ([ADR-0052](../technical/ADR-0052-two-plans-by-workspace.md)),
  and the whole Organization is on one of them. The code asks whether a Workspace has a function, and a table an
  administrator edits answers it (BILL-19). Every price, allowance and limit is configuration, never a constant in code.
  What costs nothing by use is included; what costs by use, or is not measured by Workspace, is an add-on.
  [plans-on-sale.md](../features/plans-on-sale.md) is the table, by function and by Platform.
- A row added to the plan from 2026-12-28 on says whether its function is in both plans, in the upper plan only, an
  add-on paid apart, or to decide.
- A function closes with its capability sheet, and one with no sheet is not sold
  (CAPABILITY-SHEET-OF-EVERY-CLOSED-FUNCTION).

## What the product does not build

Unless the ideal customer profile changes, the product builds none of these and no item is opened for them:

- AI voiceover.
- A meme generator.
- Influencer marketing.
- Blog to video.
- Full ad management, a separate product category that includes campaign optimization recommendations and branded
  hashtag challenges.
- Catalogue management on the networks: catalogues, products, variants, collections and sections in Facebook and
  Instagram Shops. Tagging products in an Instagram post when it is scheduled is built, as AP-36 of
  [A-PLATFORMS](plan/areas.md) (the Product Owner's decision of 2026-12-04).
- Facebook events (create, edit, cancel, invite, manage attendance), revisited if Meta reopens page-event
  management to third-party applications with a documented create operation or permission.
- An in-application emergency mode of the limiter (decision PREG-8, recorded in AUTH-RL-1 of
  [cross-cutting](plan/cross-cutting.md)): the answer to an attack is at the edge with its runbook and, inside the
  application, the per-route switch and shadow launch of AUTH-RL-1. Revisited if the production edge has no attack
  mode or overload incidents appear that the edge does not see.
- A Truth Social Channel (the Product Owner's decision of 2026-12-26): its interface is read-only, for institutions
  (https://www.sec.gov/Archives/edgar/data/1849635/000143774926023709/ex_988917.htm), and its terms forbid automated
  access and commercial use (https://help.truthsocial.com/legal/terms-of-service/), both read that day.

## The chain

| #    | Feature                                                                           | Today   | Items attached | State  | Closed by |
| ---- | --------------------------------------------------------------------------------- | ------- | -------------- | ------ | --------- |
| F-01 | The platform starts from an empty database                                        | WORKS   | 19             | closed | #1014     |
| F-02 | The first administrator comes to exist                                            | WORKS   | 1              | closed | #980      |
| F-03 | An administrator signs in, stays signed in and signs out                          | PARTIAL | 15             | open   | —         |
| F-04 | An administrator recovers a password                                              | PARTIAL | 5              | open   | —         |
| F-05 | Administrators and their roles are managed                                        | PARTIAL | 10             | open   | —         |
| F-06 | What an administrator configures takes effect                                     | PARTIAL | 18             | open   | —         |
| F-07 | The price catalog decides what an Organization pays and gets                      | PARTIAL | 11             | open   | —         |
| F-08 | An Organization comes to exist                                                    | PARTIAL | 2              | open   | —         |
| F-09 | An administrator manages an Organization                                          | PARTIAL | 10             | open   | —         |
| F-10 | A Member signs in, stays signed in and signs out                                  | PARTIAL | 5              | open   | —         |
| F-11 | A Member recovers or changes a password                                           | PARTIAL | 2              | open   | —         |
| F-12 | The Organization has a Workspace (create, list, select)                           | PARTIAL | 3              | open   | —         |
| F-13 | A Channel is connected                                                            | PARTIAL | 4              | open   | —         |
| F-14 | A post is written and saved                                                       | PARTIAL | 6              | open   | —         |
| F-15 | A post is published now                                                           | PARTIAL | 21             | open   | —         |
| F-16 | A post is scheduled and published later                                           | PARTIAL | 3              | open   | —         |
| F-17 | The result is visible                                                             | PARTIAL | 1              | open   | —         |
| F-18 | A Channel of a Platform that connects by authorization is connected and publishes | PARTIAL | 2              | open   | —         |
| F-19 | The platform runs in its hosting for the pilots (prerequisite: GDPR-PROCESS)      | MISSING | 3              | open   | —         |

The order of the Platforms: Bluesky proves the chain first, then X (F-18), Facebook, YouTube, Instagram, TikTok,
and then, by rising complexity, Telegram, LinkedIn, Threads, Pinterest, Snapchat, and Google Business last, until
the new order is decided (the Product Owner, 2026-12-28). YouTube is the first that
needs a media file, and takes video, so attaching a media file to a post comes before it.

## Areas outside the chain

| Area                                                         | Features | End to end today | Items attached | Refoundation units |
| ------------------------------------------------------------ | -------- | ---------------- | -------------- | ------------------ |
| A-TEAM Members, roles and access                             | 27       | 1                | 36             | 0                  |
| A-BILLING An Organization's billing                          | 25       | 8                | 30             | 0                  |
| A-CONTENT Content tools                                      | 29       | 0                | 66             | 0                  |
| A-SCHEDULING Scheduling beyond one post                      | 16       | 2                | 24             | 0                  |
| A-AI AI assistance                                           | 20       | 4                | 36             | 1                  |
| A-ANALYTICS Analytics and reports beyond the basic dashboard | 20       | 0                | 36             | 0                  |
| A-ENGAGE Inbox and outside integrations                      | 35       | 0                | 71             | 0                  |
| A-PLATFORMS The eleven Platforms other than Bluesky          | 40       | 0                | 50             | 1                  |
| A-SYNDICATION Content syndication                            | 6        | 0                | 14             | 0                  |
| A-ADMIN-OPS Administrator operations outside the base        | 24       | 6                | 42             | 0                  |
| Total                                                        | 242      | 21               | 405            |                    |

## Order of the first slices

F-01, F-02, F-03, then the rest of the chain in order. The security slice of
[plan/cross-cutting.md](plan/cross-cutting.md) is scheduled by the Product Owner.

## Closure

When this plan closes, its state stays in git history; its decisions are the decision records under
`docs/technical/`; its rules are in `CLAUDE.md` and the canon documents; its lessons go to
`docs/development/FOUNDATION_PRACTICES.md`; its pending items move to the plan that replaces it.
