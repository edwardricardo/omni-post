# Plans and add-ons on sale

**Owner:** Product Owner
**Decided on:** 2026-12-29 ([ADR-0052](../technical/ADR-0052-two-plans-by-workspace.md), which holds the prices, the reasons and what is still open).

What the product sells: which plan holds each function, what is paid apart, and on which Platforms each one works. A name in capitals is the row of the [plan](../product/PLAN.md) that defines the function; that row rules when the two differ. Nothing here is built by being listed: each function goes on sale when its row closes, on the Platforms that are ready then. Every amount is a starting value in US dollars a month, which an administrator changes; the prices in euros are in ADR-0052.

## The two plans

|                                                                       | Base                                         | Upper                                          |
| --------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------- |
| First Workspace                                                       | 29                                           | 69                                             |
| Each further Workspace                                                | 15                                           | 20                                             |
| Paying 3, 6 or 12 months                                              | 5, 10 or 20 % less                           | 5, 10 or 20 % less                             |
| Channels in each Workspace                                            | One of each Platform                         | One of each Platform                           |
| People in the Organization, the Owner included                        | 2                                            | No limit                                       |
| AI credits a month, for the Organization                              | 300, and 150 more for each further Workspace | 1,000, and 400 more for each further Workspace |
| Automatic messages a month, for the Organization                      | 100                                          | 100                                            |
| Requests a month of assistants, Zapier and Make, for the Organization | 3,000                                        | 10,000, the own API and Looker included        |
| Words of listening by Workspace                                       | 3                                            | 3                                              |
| Competitors by Workspace                                              | 5                                            | 20                                             |
| Images analysed by listening a month, by Workspace                    | 1,000                                        | 1,000                                          |
| Storage by Workspace                                                  | 50 GB                                        | 100 GB                                         |

The whole Organization is on one plan. A Workspace is charged from its creation, with no Platform connected too. The Owner may set a cap for each Workspace on what belongs to the Organization: credits and automatic messages. A message a person writes does not count as automatic.

An X account pays its surcharge in both plans.

## What each plan holds

| Function                                                                                                                                                                                                          | Base | Upper |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ----- |
| Publish and schedule, with who sees a post, series, trial reels and announced lives (POST-AUDIENCE-AND-VISIBILITY, RECURRING-SERIES-BY-PLATFORM, INSTAGRAM-TRIAL-REEL, LIVE-BROADCASTS-ANNOUNCED-WITH-A-REMINDER) | Yes  | Yes   |
| An image made from the text, and accounts suggested to mention (IMAGE-MADE-FROM-THE-TEXT-OF-A-POST, ACCOUNTS-SUGGESTED-TO-MENTION)                                                                                | Yes  | Yes   |
| The author, or whoever has the permission, confirms several posts together (SEVERAL-POSTS-APPROVED-TOGETHER)                                                                                                      | Yes  | Yes   |
| Team approvals: another person approves, with levels (A-CONTENT-21)                                                                                                                                               | No   | Yes   |
| Permissions by Workspace, with four ready-made roles (MEMBER-PERMISSIONS-BY-WORKSPACE)                                                                                                                            | Yes  | Yes   |
| Import the own posts (IMPORT-BY-PLATFORM)                                                                                                                                                                         | Yes  | Yes   |
| Inbox: comments, spam folder, rules, and the AI of the inbox by credits (INBOX-COMMENTS-OF-EACH-PLATFORM, INBOX-SPAM-FOLDER, RULES-OF-THE-INBOX-BY-PLATFORM, INBOX-AI-OF-EACH-PLATFORM)                           | Yes  | Yes   |
| Automatic private messages (AUTOMATIC-PRIVATE-MESSAGES)                                                                                                                                                           | 100  | 100   |
| Listening by word, and the own mentions and tags (LISTENING-OF-EACH-PLATFORM)                                                                                                                                     | Yes  | Yes   |
| Public figures of competitors (F2-API-6)                                                                                                                                                                          | 5    | 20    |
| Trending topics (AI-SOURCES-IN-ONE-CLOSED-LIST)                                                                                                                                                                   | Yes  | Yes   |
| Viral posts of others, and the prediction of trends (VIRAL-CONTENT-BY-PLATFORM, TREND-PREDICTIONS-BY-PLATFORM)                                                                                                    | No   | Yes   |
| The own figures: of a post, followers by day, best times, comparison of the own Platforms, clicks by Channel, hashtags, copies of a piece, Google profile, content earnings                                       | Yes  | Yes   |
| The comparison with the sector (INDUSTRY-BENCHMARKS)                                                                                                                                                              | Yes  | Yes   |
| Ready-made reports (A-ANALYTICS-08 to A-ANALYTICS-10)                                                                                                                                                             | Yes  | Yes   |
| Custom reports, sent or shared by invitation (A-ANALYTICS-11 to A-ANALYTICS-15, REPORT-OPENS-ONLY-FOR-INVITED-PEOPLE)                                                                                             | No   | Yes   |
| The report under the agency's brand (A-ANALYTICS-22)                                                                                                                                                              | No   | Yes   |
| A live broadcast followed whole, on YouTube, Facebook and Instagram (LIVE-BROADCASTS-WHOLE)                                                                                                                       | No   | Yes   |
| Promote a published post, with the customer's own money (F3-API-8)                                                                                                                                                | Yes  | Yes   |
| Results of paid ads (F3-API-7); the block of X, if it is built, is in both plans                                                                                                                                  | No   | Yes   |
| AI assistants, Zapier and Make, with a quota of use (F2-API-9, ZAPIER-AND-MAKE-RECEIVE-ONLY-WHAT-THE-PRODUCT-KNOWS, WHAT-ARRIVES-FROM-OUTSIDE-IS-A-DRAFT)                                                         | Yes  | Yes   |
| The own API and Looker (PUBAPI-1, F2-API-10, DATA-THAT-LEAVES-BY-API-MCP-AND-LOOKER)                                                                                                                              | No   | Yes   |
| The portal under the agency's brand; on X, only when X approves (F2-API-2)                                                                                                                                        | No   | Yes   |
| Single sign-on (A-TEAM-08)                                                                                                                                                                                        | No   | Yes   |

Some Platforms ask that a person confirm each repetition of a series, or each draft that arrives from outside. That confirmation is in both plans, and the person who wrote the post may give it. What is sold in the upper plan is the circuit where another person approves.

An administrator moves a function from one plan to the other in Admin (BILL-19), and the page of prices reads that same table. This document says how the product starts.

## What is paid apart

| Add-on                                                            | Price                                                                           | Paying the year | What it costs us by use                                                           |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------- | --------------------------------------------------------------------------------- |
| One more Channel of the same Platform                             | 5                                                                               | 4               | No charge by use                                                                  |
| Automatic private messages (AUTOMATIC-PRIVATE-MESSAGES)           | 12 for each 2,500                                                               | 9.60            | Nothing on Instagram, Messenger and Telegram; on TikTok its pages read do not say |
| Words of listening (LISTENING-OF-EACH-PLATFORM)                   | 25 for each 10                                                                  | 20              | No charge by use; on X it is taken from the surcharge                             |
| Employees who share, for each 25 people (EMPLOYEE-SHARING-ADD-ON) | 99                                                                              | 79.20           | Nothing; on X, what the company publishes from the product                        |
| X, for each account (X-SURCHARGE-ALLOWANCES-AND-BALANCE)          | 19                                                                              | No discount     | About 8.55                                                                        |
| AI credits (AI-QUOTA-1)                                           | 15 for each 1,000, charged once; they do not expire while the Organization pays | No discount     | Up to 7                                                                           |
| Analysis of images in listening (IMAGE-ANALYSIS-ADD-ON)           | 15 for each 1,000                                                               | No discount     | From 0.28 to 5.60                                                                 |
| Storage (STORAGE-CAP-PER-PAID-CHANNEL)                            | 5 for each 100 GB                                                               | No discount     | About 2                                                                           |

What passes the allowances of X is taken from packs of 1,000 units at 10, charged once, which cost us 5. Reading a post or a comment takes 1 unit, a private message 2, publishing 3, and publishing with a link 40.

## The trial and the free plan

|                                 | Trial of 14 days  | Free plan, off   |
| ------------------------------- | ----------------- | ---------------- |
| Functions                       | Of the upper plan | Of the base plan |
| Workspaces, Channels and people | 3, 10 and 3       | 1, 3 and 1       |
| Storage                         | 1 GB              | 500 MB           |
| Posts                           | No cap of its own | 30 a month       |
| AI credits                      | 100 in all        | 20 a month       |
| X                               | 100 units in all  | Not included     |
| Automatic messages              | 20 in all         | Not included     |
| Images analysed                 | 100 in all        | Not included     |

## Platform by Platform

The plan of a function is the same on every Platform. This table says on which ones the functions sold apart or by plan can work, by the rows that define them. "Waits" means that PENDING-APPROVALS-OF-THE-PLATFORMS holds a request for that function, and that it is off until the Platform grants it; the ordinary review of the permissions of a connection, which most Platforms ask for, is not marked.

| Platform        | Automatic messages                               | Listening by word                         | Competitors | Viral posts                 | Prediction | Comparison with the sector       | Figures by API and Looker             |
| --------------- | ------------------------------------------------ | ----------------------------------------- | ----------- | --------------------------- | ---------- | -------------------------------- | ------------------------------------- |
| Facebook        | Yes                                              | No: posts that tag the Page               | Waits       | Waits; of named Pages       | No         | Waits                            | Yes                                   |
| Instagram       | Yes                                              | No: tags, and hashtags                    | Yes         | Yes                         | No         | Waits                            | Yes                                   |
| Threads         | No                                               | Waits; meanwhile, mentions of the account | Waits       | Waits; without figures      | No         | Waits                            | Yes, with a switch                    |
| X               | No                                               | Yes, by its surcharge                     | Yes         | Yes, by its surcharge       | Yes        | No                               | Waits; the identifiers of posts leave |
| LinkedIn        | No                                               | No: posts that mention the page           | Followers   | No                          | No         | Yes, pages, among who takes part | The counts of each post               |
| TikTok          | Waits for its review; accounts of four countries | No: mentions, hashtags of the brand       | No          | Without figures             | Yes        | Yes, its official average        | Yes                                   |
| YouTube         | No                                               | Waits for more quota; videos              | Yes         | Views; the viral mark waits | No         | Waits                            | Waits                                 |
| Pinterest       | No                                               | No                                        | No          | No                          | Waits      | Waits                            | Waits; meanwhile read live by the API |
| Snapchat        | No                                               | No                                        | Waits       | Waits; of named creators    | No         | Waits                            | Waits                                 |
| Bluesky         | No                                               | Yes                                       | Yes         | Yes                         | Yes        | No                               | Yes, with a switch                    |
| Telegram        | Only to who started the customer's bot           | No                                        | No          | No                          | No         | No                               | Subscribers, reactions and comments   |
| Google Business | No                                               | No                                        | No          | No                          | No         | Waits                            | Waits                                 |

- **LinkedIn** forbids an additional fee for access to it: no add-on is sold "for LinkedIn", and employees who share cost the same with it or without it.
- **X** is the only Platform with a surcharge, because it charges us for each post and each reading.
- **Pinterest, Snapchat and Google Business** had no add-on of their own with a public price among the ten competitors read on 2026-12-29.
