# ADR-0052: Two plans charged by workspace, and add-ons for what costs by use

- **Status**: Accepted
- **Date**: 2026-12-29
- **Decision-makers**: Product Owner
- **Consulted**: —
- **Informed**: Maintainer
- **Supersedes**: in [ADR-0030](ADR-0030-pricing-model.md), the unit of price and its formula (point 1), the
  tiers (point 2), the price of a bundle (point 3), the AI pool per channel (point 13), the prices, the workspace
  multiplier, the 12-month multiplier, the AI tokens and the storage of "Initial values", and the open amounts of its
  amendment of 2026-12-28. The rest of ADR-0030 stays in force.
- **Superseded by**: —
- **Related**: [plans-on-sale.md](../features/plans-on-sale.md) (what each plan holds, function by function and
  platform by platform), [ADR-0024](ADR-0024-billing-currency-and-price-catalog.md) (one hand-set price list per
  currency), [ADR-0031](ADR-0031-domain-vocabulary.md) (the vocabulary), [ADR-0026](ADR-0026-non-payment-lifecycle.md)
  (the flow of a trial that ends unpaid)

## Context

ADR-0030 charged each connected channel, had no plans, and gave every function to everybody. Between 2026-10-04 and
2026-12-28 the plan gained functions that cost money by use (reading X, creating images and video) and functions that
serve teams and agencies, and nothing said which of them were included.

The Product Owner set the course on 2026-12-29: wide plans that hold what costs nothing by use, plus paid extras, so
that the product is profitable; the amounts of ADR-0030 were no longer a source of prices.

What was read that day, on the pages of the companies themselves:

- **Ten competitors.** One charges by channel (Buffer), three by brand or workspace (Metricool, Later, Sendible), three
  by person (Hootsuite, Sprout Social, Agorapulse) and three by a package of accounts and people (Vista Social,
  ContentStudio, Loomly). Sendible showed no amounts.
- **What they charge apart, with a public price**: X (Metricool 10 USD a month for each account, Vista Social 29),
  automatic messages (Metricool 12 for each 2,500), listening (Vista Social from 75 a month), employees who share
  (Vista Social 199 for 25), AI credits (Vista Social 10 for each 1,000, Later 3.75 for each 100).
- **Our cost.** X: 0.015 USD a post, 0.20 with a link, 0.005 for each post read, 0.010 for each private message read
  ([pricing](https://docs.x.com/x-api/getting-started/pricing)). Text: from 0.10 / 0.50 to 2 / 10 USD for a million
  tokens in / out ([OpenAI](https://developers.openai.com/api/docs/pricing),
  [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing)). Images: 0.034 to 0.067 USD each at 1K. Video:
  about 0.07 USD a second at 720p ([Google](https://aistudio.google.com/docs/pricing)). Storage: 0.02 USD a GiB in
  [DigitalOcean Spaces](https://www.digitalocean.com/pricing/spaces-object-storage), 0.0185 a GB a month from
  2027-01-01 in [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/).

A price charged by a competitor shows what is on sale, not how many buy it.

## Decision

Every amount below is a starting value in US dollars a month, kept as configuration, and is reviewed with the pilot
customers before the product opens to the public.

1. **There are two plans, base and upper, and the unit of price is the workspace.** Each workspace includes one channel
   of each platform the product offers.

   ```text
   monthly list price = first(plan) + further(plan) × (workspaces − 1) + add-ons
   ```

   | Plan  | First workspace | Each further workspace |
   | ----- | --------------- | ---------------------- |
   | Base  | 29              | 15                     |
   | Upper | 69              | 20                     |

2. **Paying the year costs 20 % less**: 23.20 and 55.20 a month for the first workspace.
3. **The base plan has 2 people; the upper plan has no limit of people**, and neither charges for each person.
4. **What costs nothing by use is included in both plans.** Only in the upper plan: team approvals, custom reports, the
   report and the portal under the agency's brand, the results of paid ads, 20 competitors in place of 5, the viral
   posts of others, the prediction of trends, the own API, Looker and single sign-on. The list, function by function,
   is [plans-on-sale.md](../features/plans-on-sale.md).
5. **The AI is one bag of credits for each workspace and month**: 300 in the base plan and 1,000 in the upper one. It
   replaces the pool of tokens per channel.

   | Task                                  | Credits |
   | ------------------------------------- | ------- |
   | A text                                | 1       |
   | A daily search of trends              | 1 to 2  |
   | An image                              | 10      |
   | A video of 8 seconds                  | 80      |
   | 20 messages of the inbox put in order | 1       |

   Each model has its own value in credits. The credits an image or a video spends are shown before it is made. At 80 %
   the customer is told; at 100 % only the AI stops and everything else goes on by hand. The analysis of images of
   listening keeps an allowance of its own.

6. **What costs by use, or is not measured by workspace, is an add-on.**

   | Add-on                                | Included                                    | Price             |
   | ------------------------------------- | ------------------------------------------- | ----------------- |
   | X, for each X account                 | Nothing: every X account pays the surcharge | 19                |
   | Automatic private messages            | 100                                         | 12 for each 2,500 |
   | Words of listening                    | 3 for each workspace                        | 25 for each 10    |
   | AI credits                            | 300 or 1,000 for each workspace             | 15 for each 1,000 |
   | Employees who share                   | Nothing                                     | 99 for each 25    |
   | Analysis of images in listening       | 1,000 for each workspace                    | 15 for each 1,000 |
   | One more channel of the same platform | One of each platform                        | 5                 |
   | Storage                               | 50 GB (base) or 100 GB (upper) a workspace  | 5 for each 100 GB |

7. **The surcharge of X includes, for each account and month**: 60 posts, up to 10 of them with a link, each with 6
   readings of its figures; 300 comments and 50 private messages read; and 400 posts found by listening. What passes
   an allowance is taken from the balance the customer loads. It costs us about 8.55: 2.75 to publish, 1.80 for the
   figures, 2.00 for the inbox and 2.00 for listening. It is worked out again if X's Enterprise contract is signed.
8. **The rules of two platforms on extra charges.** LinkedIn forbids an additional fee to users for access to it, so an
   add-on is sold by its function and never "for LinkedIn", and no price changes for including it. X forbids an extra
   charge for the access to its ads or its data in paid ads, so its block of ads, if it is built, is in both plans
   unless X says otherwise in writing.

## Rationale

- **By workspace and not by channel.** What the plans give is given by workspace: 3 words, 5 competitors, 300 credits.
  Charged by channel, a customer with one channel would pay about what Buffer charges, 5 USD, while the AI alone may
  cost up to 2.10.
- **No price for each person.** It would punish the team that grows; approvals and the number of people already
  separate the plans.
- **Credits and not tokens.** A credit costs at most about 0.007 USD, by an assumption of ours: a text of 1,500 tokens
  in and 400 out with a mid-range model. The pool of 10,000 tokens reached for about 5 such texts.
- **The upper plan is the one of teams and agencies.** 9 of the 10 competitors keep approvals out of their cheapest
  plan, the clearest line between plans that was read.

## Alternatives Considered

- **One plan with everything included.** It asks no more of the large customer than of the small one.
- **Three or more levels with most functions above the first.** Rejected by the Product Owner for the combination above.
- **By channel, as ADR-0030.** See the rationale.
- **An add-on of analytics.** Only 2 of 10 competitors sell one; its functions were shared between the two plans.

## Consequences

### Positive

- One price for each brand, easy to explain, that is worth more with each platform that is finished.
- Our cost by use has a ceiling: the allowances, the credits and the balance of X.

### Negative

- Who wants one platform pays as much as who uses all. While few platforms are ready the price may look high.
- For agencies Metricool and ContentStudio are much cheaper.
- The base plan is very complete, and some customers will never need the upper one.
- The design of [billing-gateways.md](../features/billing-gateways.md) and the rows BILL-18 to BILL-28 were written for
  the price per channel, and follow this record when each opens.

### Neutral

- Terms, price lock, early exit, refunds, notice of changes, trial, free plan and rounding stay as ADR-0030 decided
  them. The unit they speak of is now a workspace, an extra channel or an add-on.

## Open points

For the Product Owner, each with a proposal. None is decided.

- **Bundles.** A bundle saved choosing platforms and priced that choice. With every platform included it has nothing to
  price. Proposal: it leaves (BILL-20).
- **The other terms.** Only the year was decided. Proposal: 3 and 6 months keep ×0.95 and ×0.90, and 18 and 24 months
  are set below the ×0.80 of the year.
- **The year and the add-ons.** Whether the 20 % reaches the add-ons. Proposal: all but X, whose cost does not go down.
- **Mixing plans.** Whether one organization may hold workspaces of both plans. Proposal: one plan for the whole
  organization.
- **Changing plan during a paid term.** Proposal: going up is an expansion and going down a reduction, by points 6 and 7
  of ADR-0030.
- **The 2 people of the base plan**: for each workspace or for the organization. Proposal: for the organization.
- **The 100 automatic messages**: for each workspace or for the organization. Proposal: for each workspace, as the other
  allowances.
- **How the surcharge of X is billed**: its own subscription item, its allowances and the balance the customer loads, and
  whether the lower price of further workspaces or of the year reaches it. Proposal: one item for each X account, with
  no discount, and the balance as a payment apart.
- **A live broadcast followed whole** (LIVE-BROADCASTS-WHOLE), whose plan no decision names. Proposal: the upper plan.
- **An empty workspace**, with no channel connected. ADR-0030 left it out of its count (point 19). Proposal: it is
  charged, because it is created on purpose.
- **Trial and free plan.** Their caps speak of channels and tokens. Proposal: the trial gives the upper plan with 100
  credits and the free plan gives 20 credits a month; the other caps stay.
- **Sharing credits among workspaces.** AI-QUOTA-1 holds the Product Owner's earlier wish that the owner of an
  organization assign quotas. Proposal: credits bought apart belong to the organization, and the included ones to each
  workspace.
- **The quota of assistants, Zapier and Make.** Proposal: it is set with the first measures of the pilots.
- **Amounts in the other currencies**, set by hand (ADR-0024).
- **What is not known yet**: our cost of servers, support and payment fees, the price of X's Enterprise contract, and
  whether TikTok charges for messages. The profit of a plan cannot be stated without them.

## Revisit if

- The pilots show another willingness to pay, or an allowance that ends too soon.
- X, an AI provider or a storage provider changes its prices.
- LinkedIn or X answers the pending request about additional fees (PENDING-APPROVALS-OF-THE-PLATFORMS).

## References

- Prices read on 2026-12-29: [Buffer](https://buffer.com/pricing), [Metricool](https://metricool.com/pricing/),
  [Vista Social](https://vistasocial.com/pricing/), [ContentStudio](https://contentstudio.io/pricing),
  [Agorapulse](https://www.agorapulse.com/pricing/), [Sprout Social](https://sproutsocial.com/pricing/),
  [Hootsuite](https://www.hootsuite.com/plans), [Later](https://later.com/pricing/),
  [Loomly](https://www.loomly.com/pricing), [Sendible](https://www.sendible.com/pricing).
- [ADR-0030](ADR-0030-pricing-model.md), the record this one amends.
