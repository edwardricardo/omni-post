# ADR-0052: Two plans charged by workspace, and add-ons for what costs by use

- **Status**: Accepted
- **Date**: 2026-12-29
- **Decision-makers**: Product Owner
- **Consulted**: —
- **Informed**: Maintainer
- **Supersedes**: in [ADR-0030](ADR-0030-pricing-model.md), the unit of price and its formula (point 1), the
  tiers (point 2), the bundles (point 3), the terms of 18 and 24 months (point 4), the AI pool per channel (point 13),
  the empty workspaces (point 19), the prepaid balance of X (point 2 of its amendment of 2026-12-28), and in "Initial
  values" the prices, the workspace and term multipliers, the AI tokens, those of the trial and the free plan included,
  and the storage of a paid organization. The rest of ADR-0030 stays in force.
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

The Product Owner took these decisions on 2026-12-29, the first ones in twelve answers and the open points they left in
fifteen more. Every amount, percentage, allowance and limit below, and the list of add-ons a discount reaches, is a
starting value. An administrator changes it; it is never a constant in the code. The values are reviewed with the pilot
customers before the product opens to the public. Amounts are in US dollars a month unless said.

1. **There are two plans, base and upper, and the unit of price is the workspace.** Each workspace includes one channel
   of each platform the product offers.

   ```text
   monthly list price = first(plan) + further(plan) × (workspaces − 1) + add-ons
   ```

   | Plan  | First workspace | Each further workspace |
   | ----- | --------------- | ---------------------- |
   | Base  | 29              | 15                     |
   | Upper | 69              | 20                     |
   - **One plan for the whole organization.** Its workspaces are not mixed between the two. From the start the system
     asks whether a workspace has a function, never whether the organization has it, so that mixing can be added.
   - **A workspace is charged from its creation**, with no platform connected too. The screen shows its price, and what
     is charged today for the days left, before the customer confirms. Disconnecting platforms does not lower the price, and the screen says so;
     removing the workspace does, as a reduction (point 7 of ADR-0030).
   - **There are no bundles.** With every platform included a bundle has nothing to choose nor to price.

2. **Four terms, paid in advance.** 12 months is the longest for everybody, businesses included.

   | Term      | Less | Base, first workspace | Upper, first workspace |
   | --------- | ---- | --------------------- | ---------------------- |
   | 1 month   | —    | 29                    | 69                     |
   | 3 months  | 5 %  | 27.55                 | 65.55                  |
   | 6 months  | 10 % | 26.10                 | 62.10                  |
   | 12 months | 20 % | 23.20                 | 55.20                  |

   The discount also reaches the add-ons whose cost does not grow with use (point 6). The purchase screen shows which.

3. **The base plan has 2 people for the whole organization, the owner included; the upper plan has no limit of people**,
   and neither charges for each person. Who works in several workspaces counts once. A pending invitation takes a place
   until it is accepted, expires or is cancelled. Employees who only share and people invited to a report take none.
4. **What costs nothing by use is included in both plans.** Only in the upper plan: team approvals, custom reports, the
   report and the portal under the agency's brand, the results of paid ads, 20 competitors in place of 5, the viral
   posts of others, the prediction of trends, the whole live broadcast, the own API, Looker and single sign-on. The
   list, function by function, is [plans-on-sale.md](../features/plans-on-sale.md).
5. **The AI is one bag of credits a month for the whole organization**, in place of the pool of tokens per channel.

   | Plan  | First workspace | Each further workspace adds |
   | ----- | --------------- | --------------------------- |
   | Base  | 300             | 150                         |
   | Upper | 1,000           | 400                         |

   | Task                                  | Credits |
   | ------------------------------------- | ------- |
   | A text                                | 1       |
   | A daily search of trends              | 1 to 2  |
   | An image                              | 10      |
   | A video of 8 seconds                  | 80      |
   | 20 messages of the inbox put in order | 1       |

   Each model has its own value in credits. The credits an image or a video spends are shown before it is made. The
   credits bought apart join the bag. The owner of the organization shares the bag out as the automatic messages
   (point 6): with a cap for each workspace, and what is not assigned is shared by the workspaces with no cap. The owner
   sees what each workspace and each person spent. At 80 % the customer is told; at 100 % only the AI stops and everything else goes on
   by hand. The analysis of images of listening keeps an allowance of its own.

6. **What costs by use, or is not measured by workspace, is an add-on.**

   | Add-on                                | Included                                          | Price             | Paying the year |
   | ------------------------------------- | ------------------------------------------------- | ----------------- | --------------- |
   | One more channel of the same platform | One of each platform in each workspace            | 5                 | 4               |
   | Automatic private messages            | 100 for the organization                          | 12 for each 2,500 | 9.60            |
   | Words of listening                    | 3 for each workspace                              | 25 for each 10    | 20              |
   | Employees who share                   | Nothing                                           | 99 for each 25    | 79.20           |
   | X, for each X account                 | Nothing: every X account pays the surcharge       | 19                | No discount     |
   | AI credits                            | The bag of point 5                                | 15 for each 1,000 | No discount     |
   | Analysis of images in listening       | 1,000 for each workspace                          | 15 for each 1,000 | No discount     |
   | Storage                               | 50 GB (base) or 100 GB (upper) for each workspace | 5 for each 100 GB | No discount     |

   **The automatic messages are one total for the organization**, 100 a month in both plans, and what is bought joins it.
   Its owner may set a cap for each workspace; what is not assigned is shared by the workspaces with no cap. The owner is
   told at 80 % of a cap and of the total. A workspace at its cap stops only its own automatic answers, and the comments
   stay in the inbox. The total is renewed each month and nothing is carried over. What a person
   writes does not count. If TikTok is found to charge for
   messages, its messages pass to the group with no discount.

7. **The surcharge of X includes, for each account and month**: 60 posts, up to 10 of them with a link, each with 6
   readings of its figures; 300 comments and 50 private messages read; and 400 posts found by listening. It costs us
   about 8.55: 2.75 to publish, 1.80 for the figures, 2.00 for the inbox and 2.00 for listening. It is worked out again
   if X's Enterprise contract is signed. It is billed as an item of its own for each X account, with no discount by term
   nor by number of workspaces.

   **What passes an allowance is taken from packs of units, not from a balance in money.** A pack is 1,000 units for 10,
   charged once; those units cost us 5.

   | Act on X                 | Units |
   | ------------------------ | ----- |
   | Read a post or a comment | 1     |
   | Read a private message   | 2     |
   | Publish                  | 3     |
   | Publish with a link      | 40    |

   The packs belong to the organization, whose owner may set a cap for each account, and do not expire while it pays. The
   automatic recharge, born off and with a monthly cap, buys one more pack. The cost in units is shown before publishing.

8. **The rules of two platforms on extra charges.** LinkedIn forbids an additional fee to users for access to it, so an
   add-on is sold by its function and never "for LinkedIn", and no price changes for including it. X forbids an extra
   charge for the access to its ads or its data in paid ads, so its block of ads, if it is built, is in both plans
   unless X says otherwise in writing.
9. **An administrator moves functions between the two plans from Admin**, in a table of functions by plans.
   - What is added to a plan reaches all its customers at once. What is taken out reaches each customer at the renewal,
     with 30 days of notice, as a rise of price does.
   - The list of functions is closed: a new one has to be built. What a platform forbids to charge apart is locked.
   - Before saving, the screen shows how many customers the change touches and asks to confirm, and it is recorded who
     changed what and when.
   - The page of prices reads the same table.
10. **Changing plan in a paid term.**
    - **Up**: at once. The customer pays the difference for what is left of the term, with the discount of the term.
      Example: a yearly base plan that goes up at the start of month 5 pays 8 × (55.20 − 23.20) = 256.
    - **Down**: from the next month. The refund is the difference paid less the months used at the difference of the
      monthly list prices, and never below zero. Example: a yearly upper plan that goes down in month 4 had paid 384 for
      the difference and used 4 × 40 = 160, so 224 comes back. On the monthly term there is no refund.
    - **Nothing is deleted.** Before confirming, the customer sees what will be paused (approvals, custom reports, extra
      competitors and people) and chooses which competitors and people stay active. Going up again brings all back,
      except the data a platform obliges to delete before. Over the storage, only new uploads are refused.
11. **Assistants, Zapier, Make, the own API and Looker share one quota of requests a month for the organization**: 3,000
    in the base plan, for the first three, and 10,000 in the upper one, for all. Every request that arrives counts, to
    read or to create; the notices the product sends do not. A customer's assistant uses its own AI; our AI asked from
    outside spends credits, and reading X spends its allowance or units. At 80 % the customer is told; at 100 % those
    connections pause until the next month and the product goes on. No more requests are sold for now.
12. **The trial and the free plan.** The trial lasts 14 days, and when it ends the customer picks a plan; with the base
    one, what does not fit is paused by the rules of point 10. The free plan stays off.

    |                    | Trial             | Free plan        |
    | ------------------ | ----------------- | ---------------- |
    | Functions          | Of the upper plan | Of the base plan |
    | Workspaces         | 3                 | 1                |
    | Channels           | 10                | 3                |
    | People             | 3                 | 1                |
    | Storage            | 1 GB              | 500 MB           |
    | Posts              | No cap of its own | 30 a month       |
    | AI credits         | 100 in all        | 20 a month       |
    | X                  | 100 units in all  | Not included     |
    | Automatic messages | 20 in all         | Not included     |
    | Images analysed    | 100 in all        | Not included     |

    A trial used to the end costs us less than 2, servers and support apart.

13. **Two price lists, dollars and euros** (ADR-0024). No other currency for now.

    | Plan  | First workspace | Each further workspace |
    | ----- | --------------- | ---------------------- |
    | Base  | 27 €            | 14 €                   |
    | Upper | 65 €            | 19 €                   |

    An add-on has the same number in euros as in dollars. The discounts by term are the same.

## Rationale

- **By workspace and not by channel.** What the plans give grows with the workspaces: words, competitors, storage and
  credits. Charged by channel, a customer with one channel would pay about what Buffer charges, 5 USD, while the AI alone may
  cost up to 2.10.
- **No price for each person.** It would punish the team that grows; approvals and the number of people already
  separate the plans.
- **Credits and not tokens.** A credit costs at most about 0.007 USD, by an assumption of ours: a text of 1,500 tokens
  in and 400 out with a mid-range model. The pool of 10,000 tokens reached for about 5 such texts.
- **The upper plan is the one of teams and agencies.** 9 of the 10 competitors keep approvals out of their cheapest
  plan, the clearest line between plans that was read.
- **One plan for the organization.** With these amounts mixing would save 5 for each workspace, and that workspace would
  hold fewer credits and half the storage: few would choose it. If the pilots ask for it, the price already splits in a
  part of the organization (14 or 49) and a part of each workspace (15 or 20), and the functions of the whole
  organization would come with its first upper workspace.
- **No terms over a year.** Nine of the ten competitors offer only the month and the year, one adds the quarter, and none
  goes over a year. A price locked for two years is a risk while the prices are starting values.
- **A discount only where our cost does not grow with use.** What X, an AI provider or a storage provider charges us does
  not go down because the customer pays the year.
- **Refund when the plan goes down.** Whoever leaves early is refunded (point 8 of ADR-0030). With no refund for going
  down it would pay to cancel and buy the base plan again.
- **One total of messages, and one bag of credits that grows less with each workspace.** The free amount is to try the
  function: 100 messages for each workspace would give a team of two with ten workspaces 1,000. The credits do grow,
  because each further workspace pays 15 or 20. With 300 and 1,000 for each one, a further upper workspace brought 5 more
  than a base one and could cost us almost 6 more; now it costs less than 3 more.
- **Packs of units and not a balance.** Paddle forbids selling "virtual currency or stored value"
  ([its list](https://www.paddle.com/help/start/intro-to-paddle/what-am-i-not-allowed-to-sell-on-paddle)) and Stripe
  forbids offering its billing credits
  [as stored value](https://docs.stripe.com/billing/subscriptions/usage-based/billing-credits). A one-time charge on a
  subscription is [documented by Paddle](https://developer.paddle.com/build/subscriptions/bill-add-one-time-charge).
- **A quota of requests from the first day.** Without one, a badly made automation could send thousands in a day. Buffer
  gives 3,000 and 10,000 requests a month for each channel in its paid plans, and ContentStudio 1,500, 3,000 and 7,500.
- **Euros at the same value, rounded.** On 2026-12-29 a euro was
  [1.0662 dollars](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml), so 27 € is 28.79. The add-ons keep
  the number because much of what they cost us is paid in dollars.

## Alternatives Considered

- **One plan with everything included.** It asks no more of the large customer than of the small one.
- **Three or more levels with most functions above the first.** Rejected by the Product Owner for the combination above.
- **By channel, as ADR-0030.** See the rationale.
- **Mixing the two plans in one organization.** Left for when the pilots ask for it: see the rationale.
- **100 automatic messages for each workspace.** Rejected by the Product Owner for one total shared out by the owner.
- **A fixed bag of credits for the organization, whatever its workspaces.** Ten customers of an agency would have 30
  credits each, and the daily search of trends alone spends 30 to 60 a month.
- **An add-on of analytics.** Only 2 of 10 competitors sell one; its functions were shared between the two plans.

## Consequences

### Positive

- One price for each brand, easy to explain, that is worth more with each platform that is finished.
- Our cost by use has a ceiling: the allowances, the credits and the units of X.

### Negative

- Who wants one platform pays as much as who uses all. While few platforms are ready the price may look high.
- For agencies Metricool and ContentStudio are much cheaper.
- The base plan is very complete, and some customers will never need the upper one.
- A team of three pays the upper plan for one more person.
- Units of X are harder to understand than dollars, above all the 40 of a link.
- The design of [billing-gateways.md](../features/billing-gateways.md) and the rows BILL-18 to BILL-28 were written for
  the price per channel, and follow this record when each opens.

### Neutral

- Price lock, early exit, refunds, notice of changes, the length of the trial and rounding stay as ADR-0030 decided
  them. The unit they speak of is now a workspace, an extra channel or an add-on.

## Open points

- **Whether a pack of AI credits is bought once or each month, and whether it expires.** The plan row BILL-31 holds it as
  a one-time purchase; no answer of 2026-12-29 named it. Proposal: once, with no expiry while the organization pays, as
  the packs of X. For the Product Owner.
- **Whether Paddle accepts packs of use of one's own product**, those of X, of AI credits and of messages. Its page does
  not say it. It is asked before the first one is sold.
- **What is not known yet**: our cost of servers and support, the price of X's Enterprise contract, and whether TikTok
  charges for messages. The profit of a plan cannot be stated without them. The fees read on 2026-12-29 are 5 % and 0.50
  for each charge in [Paddle](https://www.paddle.com/pricing), and 2.9 % and 0.30 in [Stripe](https://stripe.com/pricing)
  for cards of the United States.

## Revisit if

- The pilots show another willingness to pay, or an allowance that ends too soon.
- X, an AI provider or a storage provider changes its prices.
- The pilots ask to mix plans, for a third person in the base plan, or for more requests than the quota.
- LinkedIn or X answers the pending request about additional fees (PENDING-APPROVALS-OF-THE-PLATFORMS).

## References

- Prices read on 2026-12-29: [Buffer](https://buffer.com/pricing), [Metricool](https://metricool.com/pricing/),
  [Vista Social](https://vistasocial.com/pricing/), [ContentStudio](https://contentstudio.io/pricing),
  [Agorapulse](https://www.agorapulse.com/pricing/), [Sprout Social](https://sproutsocial.com/pricing/),
  [Hootsuite](https://www.hootsuite.com/plans), [Later](https://later.com/pricing/),
  [Loomly](https://www.loomly.com/pricing), [Sendible](https://www.sendible.com/pricing).
- [ADR-0030](ADR-0030-pricing-model.md), the record this one amends.
