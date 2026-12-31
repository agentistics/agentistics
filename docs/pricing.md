# Pricing — the quote contract (S1)

Spec: PRECOS.DESCONTO-FONTES-OFICIAIS (r2, approved). This page documents what **S1** ships: three pure
modules in `@agentistics/core` and nothing else. No server source, no web, no consumer was migrated
(S2–S4); `calcCost` / `modelCostUSD` / `sessionCostUSD` are unchanged in behaviour.

| Module | Holds |
| --- | --- |
| `pricing-identity.ts` | WHO bills and for WHICH account: `HARNESS_IDENTITY`, `resolveBillingContext`, `accountAt`, `normalizeBillingProvider` |
| `pricing-adjustments.ts` | `PricingAdjustmentsV1`: validation, write planning (overlap/revision), rule selection |
| `pricing.ts` | `quoteUsageCost` -> `CostQuote`, `PricingSnapshot`, `normalizePriceRow`, `reconcileRowUpdate` |

`rateCost(usage, price)` (in `types.ts`) is the one place the arithmetic lives; `calcCost` and the quote
both call it, which is why a quote without rules is byte-identical to `modelCostUSD`
(`pricing.test.ts` proves it for every bundled model x fixture usage).

## Billing identity

A model id is not a billing identity. The identity is carried separately and resolved **before** any
canonicalisation: `routeModelId` is the id exactly as the source wrote it (`openrouter/anthropic/claude-opus-4.8`
keeps its prefix; `canonicalModelId` is only for *finding* a model).

- `HARNESS_IDENTITY` is a `Record<SurfaceHarnessId, …>` — the eight adapters **and** the native
  `agentistics` runtime. Adding a harness fails the build until its row exists.
- A route is accepted only from the source kind its harness declares (`launch-route-metadata`,
  `provider-id`, `billing-provider-column`, `runtime-provider-config`). A route read off the model
  family, the environment or "the current account" is accepted by no harness.
- No eligible route => `billingProvider: null` => **no rule applies** (only the identifiable base rate),
  and the quote names the gap (`billing-provider-unknown`).
- Ambiguous aliases (`google`, `custom`, `openai-compatible`) normalise to `null`, never to a guess.
- An account is bound by interval `[from, until)` (UTC). A switch never relabels earlier events; a
  usage with no timestamp, before every segment, or in an overlapping (corrupt) history has no account.
  The account connected today is never a fallback.
- `moonshot`, `moonshot-ai` and `kimi` resolve to `null`: none names the platform (CN / international /
  plan), which bill differently. A source that can state an unambiguous platform adds its own alias.
- `canonical/event.ts`: `ModelAttemptFacts.billing?: BillingContext` — additive and optional.
  **Producers do not fill it yet.** The adapters/entities that capture the route and the account history
  before canonicalisation are frozen in the public repo (the engine owns `integrations/**`), so capture is
  its own slice, **S1b in the engine, before S4a**. Until then history has no `billing`, every quote has
  `billingProvider: null` and no rule applies; the resolver here is the contract S1b will feed.
  `BillingContext` also carries `region`, `serviceTier`, `deployment`, `modelVendor` and `currency`.

## Adjustments

One rule per usage, never stacked. Precedence (**a proposed owner decision, still to be ratified** — see
spec §5; do not ship the conflicting combination before it is):

1. account + model
2. account (any model)
3. model (any account)
4. provider

Array order never decides money: two applicable rules at the same level => none applies
(`ambiguous-rules`), and `planRuleUpsert` refuses to create that state (409, naming the conflicting
ids). Validity is `[validFrom, validUntil)` in UTC, evaluated at the usage instant. A dated rule with no
usage timestamp does not apply (`timestamp-missing`). `percent` (0..100, <= 4 decimals) and
`rateOverride` never combine; an override carries only components the user stated and never infers one
from another.

## The quote

`quoteUsageCost({ usage, model, billingProvider, accountKey?, occurredAt?, promptTokens?, decomposition?,
pricingContext?, basis, adjustmentPolicy? })`:

1. `reported-or-table`: a declared cost (explicit zero included) wins and is not discounted
   (`ruleNotApplied` says which rule it skipped). A `mixed` total is redone only with a `decomposition`
   (declared part + tabled counters); otherwise it is kept and flagged `mixed-not-decomposable`.
   `table-estimate` ignores declared costs and, by default, user rules (neutral Benchmark).
2. Base rate, by **who bills**, never by how the model id is spelled: an explicit `rateOverride` -> the
   snapshot row of the billing route (key = provider + raw route id + `region`/`serviceTier`/`deployment`
   when set; a row of another context is never used silently, the context-less row is used with
   `price-context-unmatched`) -> the bundled table, only when the biller is the model's own direct
   provider (or none is stated) -> unknown (`costUSD: null`, never 0). Anything else (a gateway with a
   pure id or a prefixed one, an incompatible provider) is estimated at the direct rate, labelled
   `estimated-from-direct-rate`, and a **percentage** rule of that route is not applied (a `rateOverride`
   is: it is the user's own tariff).
   Usage in a unit the row has no rate for (`webSearchRequests > 0`) makes the quote `partial` with
   `unpriced-unit:webSearchRequests`; the legacy token arithmetic is unchanged.
3. One rule, applied to the rates (never to the total), TTL split preserved (both-or-neither). A component
   the source never published is a partial (`rate-missing:<component>`), never a zero. Tiered rows
   select by the **request's** prompt size; without it the base applies and the quote is partial
   (`tier-undeterminable`).

100% off a known model is 0; off an unknown one it stays unknown. A `rateOverride` is a price the user
stated, so it can price a model nobody else did (with gaps for what it did not state). Local models are
0 with no fictitious saving.

## Snapshot and provenance (contract only)

`PricingSnapshot` is read-only (`readonly` rows/fields) and carries `sources: Record<id, SourceState>`
(`ok | stale | failed | never-read`, `fetchedAt`, a machine `reason`, normalizer revision). Each `PriceRow`
has `fetchedAt`, the validity the source published (`publishedFrom/Until`), `normalizerRevision`,
`currency`/`unit` (USD per 1M tokens), `modelVendor` and its context (`region`, `serviceTier`,
`deployment`). A `CostQuote` carries `components` (tokens, list rate and effective rate per component)
and `rowProvenance` of the row the base came from. Acquisition (reading the sources) is S6.
The **history of adjustment changes** (who changed which rule when) is S3, with persistence: the pure
planner here only replaces/removes rules and keeps no history.

## Published rates and the `-1` sentinel (N2)

`normalizePriceRow` keeps absent as `null` and an explicit `0` as 0; negatives, `NaN` and non-numeric are
refused. **Exception to "an invalid row keeps its previous version" (spec §3 and acquisition step 4):** a
negative value is OpenRouter's "price varies" sentinel (`openrouter/auto` …). `reconcileRowUpdate` then
returns `row: null` — the previous fixed rate is **never** kept for it, because that figure would be a
price for a model whose price is not fixed. The sentinel wins in **any** component of the row, even after
an ordinary invalid one. Any other invalid row keeps the previous one.

## Tests

`pricing.test.ts`, `pricing-adjustments.test.ts`, `pricing-identity.test.ts` (run in `TZ=UTC` and
`America/Sao_Paulo`). Two mutants are killed by name: stacking discounts (account 10% must give 10.80,
not 8.64) and dropping the gateway prefix from `routeModelId`.

## S2 — sources, cache, no web mutation

**Cadence in a long-lived server.** the server starts `startPricingRefresh` (`rates.ts`) once at boot, never from a read: one check at start and one every 15 minutes (unref'd timer). A check asks the index which source is due (`nextAttemptAt`: 24h + up to 1h of jitter after a success, 1h → 6h → 24h after failures), so an idle check makes no request and the read path never waits for the network.

**Quarantine (a held price, and how it comes back).** A row repriced by more than 10x, or cut by more than 90%, is not applied on first sight: the previous price stays in use and the source state becomes `quarantined` (never plain `ok`) with the held keys, the reason, the first time it was offered and the offered price. It is NOT permanent: the next read that offers the SAME price for that key (two successive reads agree; each read is at least the source's `nextAttemptAt` after the last, a refresh period in normal operation, and a manual refresh may come sooner) releases it; a source that goes back to the price in use drops the hold; a different extreme price restarts the confirmation (and `since`). **A feed that shrinks by more than 25%** is refused whole and the offer is counted: the SAME shrunken catalogue on 3 consecutive reads is accepted (survivors repriced, models that left keep their last price), a different offer restarts the count, a whole feed clears it; Settings → Pricing shows "N of 3 identical reads". While anything is held the request carries no `If-None-Match`/`If-Modified-Since`, so a 304 can never leave a price waiting forever. Settings → Pricing shows the held keys with the same amber line a stale or failed source gets.

**Stale lock.** `write.lock` older than 60 s (a crashed writer) is removed and taken over by the next writer; a younger one is respected.

See CLAUDE.md "Pricing". Automatic sources: OpenRouter only (`pricing-sources.ts` `SOURCES`). Cache: `<data>/pricing/cache/` (regenerable) and `pricing/pinned/` (backed up). The web receives `GET /api/pricing/snapshot`; `MODEL_PRICING` is read-only outside core.
