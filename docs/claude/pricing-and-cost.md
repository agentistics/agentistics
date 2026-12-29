# Pricing, cost basis (API vs plan) and calculation functions

> Moved verbatim from the former monolithic `CLAUDE.md` (index: `CLAUDE.md`). Read when: Touching `MODEL_PRICING`, `calcCost`, `billing.ts`, plan/API basis, cost surfaces, `rates.ts`.

### Pricing — three layered sources, and the built-in table is the floor

Costs come from `MODEL_PRICING` (compiled in), the LiteLLM community dataset, and the vendors' own
pages (Anthropic in `rates.ts`; OpenAI and Google in `pricing-official.ts`), merged in that order of
trust by `rates.ts` — so a source that fails or returns junk costs
freshness, never the ability to price anything. Every community row is validated first
(`pricing-community.ts`): non-positive costs, missing pairs, values implying a unit change, and
prices more than tenfold from the built-in figure are dropped. That dataset really does publish a
model at a cost of ZERO, which imported verbatim would make those sessions free.

Scraping a vendor page is **anchored**: OpenAI publishes every model four times (Standard / Batch at
half price / Flex / Priority at double) and Google repeats a table block per tier, with nothing in
the markup that reliably marks the standard one. A parsed block is adopted only if a model whose
rate was verified by hand comes out at the expected figure, so a page redesign yields NOTHING and
falls back, instead of yielding numbers that look right and are half wrong. Read cells positionally,
never by counting dollar signs — OpenAI writes "-" for no cache-write charge, and counting amounts
then reads output out of the wrong column.

**A scraped row must AGREE before it wins** (`pricing-consensus.ts`, pure). Anthropic's page is
read by its `<th>` labels, never by position, and anchored on `claude-sonnet-5` like the others;
on top of that EVERY official row must pass the row invariants (all four positive, cache read <=
input, cache write >= cache read) and, where built-in or community already price the model, sit
within `MAX_OFFICIAL_DRIFT` (3x) of that figure on every field. A refused row keeps the prior price
and is logged. This exists because on 2026-09-25 Anthropic moved Output from the last column to the
second, the positional reader priced every cache read at the 1h cache-WRITE rate (20x), and the
official layer overrode two sources that still held the right figure: every cost surface read ~16x
(R$ 2M against a real ~US$ 25k). A model no other layer knows is adopted on the invariants alone —
pricing a model the day it launches is what the scrape is for.

Each model carries its origin (`official` / `community` / `builtin`), surfaced per row in
**Settings → Pricing**, which lists **only models this machine has actually used** — a new one joins
the list by itself the first time it appears in a session, with no code change. Group headings come
from `resolveProvider`, because a provider is a billing entity and a harness is not: Codex and
Copilot both run OpenAI models, Antigravity runs Google's and Anthropic's.


---

## Cost basis — API vs plan

Every cost in this product is an **API-equivalent estimate** (`calcCost()` × `MODEL_PRICING`).
Most people pay a flat subscription, so that figure is not their invoice. `costBasis: 'api' |
'plan'` (on `AppContext`, plumbed exactly like `currency`) re-expresses it against what the user
actually pays.

- **`packages/core/src/billing.ts` is the ONLY place the plan arithmetic lives.** No caller may
  re-derive coverage. `C = Σ monthly × days / 30.44` over the user's registered periods; `V = A/C`.
  Proration is by DAYS, not calendar months — the calendar reading cannot survive an arbitrary
  filter window.
- **The model is a TIMELINE of periods per harness, never a single "current plan".** No file on
  any machine records which plan was in force when, so a window spanning a plan change can only
  be priced by asking. Overlapping periods are refused at entry **and re-checked in
  `computePlanCost`** — `preferences.json` is hand-editable and a silently doubled C is worse
  than none.
- **Uncovered days are cut from BOTH A and C**, via the single `coveredDayKeys` set. Cutting one
  side only inflates V; re-deriving the day set elsewhere makes A and C measure different periods.
- **N/A, never a confident 0.** An uncovered window is `unavailable`; a multiple over zero cost is
  `null`; an unconvertible BRL price uncovers its days rather than yielding `Infinity`. `viewCost`
  refuses too: asking for the plan basis with no usable factor returns the API figure flagged
  `unavailable`, never a silent zero under a plan label.
- **The plan window is cut on the LOCAL calendar** (`localDayFromMs`, `today` included), because
  `apiCostByDay` is keyed by local activity day and the date filter runs local midnight to local
  midnight. Reading those instants as UTC priced one day too many in every non-UTC zone. Tags still
  use the UTC `start_time.slice(0, 10)` rule (`tagSessionDay`).
- **`apiCostByDay.undatedCostUSD` is real spend with no day.** In the unfiltered view Claude's
  total comes from the cumulative `statsCache.modelUsage` while the only day series
  (`dailyModelTokens`) does not sum to it, so a per-day A that closes on the headline does not
  exist. The residue is the EXACT difference (`Σ days + undated === totalCostUSD`, pinned by a
  test) and is reported, never folded into a day it did not happen on. A **negative** residue is
  the two local sources contradicting each other and withholds the basis entirely.
- **A panel where "plan" has no meaning renders in API basis and says so** — `CacheHitRatePanel`
  is hard-wired, because cache does not reduce a subscription bill, it extends a rate limit. Same
  rule as `HARNESS_CAPABILITIES`, applied to a basis instead of a metric. `BudgetPanel` likewise
  keeps its variable tracking (a forecast of a fixed fee only predicts itself) and instead shows
  `monthlyCommitment()` — a SEPARATE question from `computePlanCost`, answering "what do I owe
  this month" rather than "what did this window cost". api-mode days commit nothing to it.
- **A Claude-only metric allocates against Claude's own C/A**, never the cross-harness aggregate —
  `AgentMetricsPanel` would otherwise price agents partly against a plan paying for something else.
- **The HEADLINE is `planCostUSD` read straight off the basis — never `totalCostUSD × factor`.**
  That rescale is the right shape for a per-ROW allocation and the wrong shape for the total: the
  factor is `C/A` of the COVERED harnesses while `totalCostUSD` spans every harness in the filter,
  so multiplying them yields neither C nor an allocation. Measured: R$2.500,86 on screen against a
  real `500 × 126/30.44 = R$2.069,65`, with `PlanValuePanel` — which always read `planCostUSD` —
  printing the correct figure directly below it. When the covered scope is narrower than what is on
  screen, `planScopeNote` names it ("só Claude Code"), because the cards beside the headline count
  every harness and an unexplained smaller number reads as a bug.
- **A harness selection of exactly `['claude']` is NOT cache-blind.** `stats-cache.json` IS Claude's
  history, so that selection is served by the cache; treating it as a session-only filter made the
  same scope report LESS with the chip than without it (Claude deletes transcripts after 30 days,
  the cache keeps the totals). A MIXED selection stays session-based — `nonClaudeInRange` is empty
  whenever any chip is set, so a cache-backed branch would silently drop the other harness.
- **Per-row plan figures are ALLOCATIONS, labelled as such.** Within one harness it is a linear
  rescale by C/A, so rankings and proportions survive exactly; across harnesses the factors differ
  and the label is the only thing stopping it being read as a measurement.
- **`plan-catalog.ts` inherits the `MODEL_PRICING` rule structurally**: `CatalogPrice` requires
  `verifiedAt` and `source`, so a price cannot exist without provenance. An unverifiable price is
  OMITTED and the user types it — several entries ship with no amount for exactly this reason.
- **`billing-detect.ts` may name only the whitelisted fields.** The files it reads also hold OAuth
  secrets, a mail address and account identifiers; `billing-detect.test.ts` greps the module's own
  source and fails if one is so much as mentioned. Never shell out to the macOS Keychain.
  Detection is a PROPOSAL — it cannot know when a plan started, which is what the timeline needs
  most. **Codex's tier is only ever written inside the ID token's payload**, so `readJwtClaim`
  decodes that segment and returns one named claim; the token itself is never held, and the guard
  list grew `access_token`/`refresh_token` so the module cannot name the pair beside it. **A tier
  detected as FREE proposes `mode: 'unknown'`, not a subscription of zero** (zero is not a price —
  it would make every multiple infinite), and the settings screen states the finding while
  withholding the "use what we detected" button, which would open a form prefilled with nothing.
- **The basis toggle is a GATE**: disabled until `billingReadiness().ready`, and pressing it
  disabled opens the setup prompt rather than doing nothing.

See `docs/metrics.md` for the arithmetic written out and `docs/security.md` for the reader's
boundary.

---

## Calculation functions — single source of truth

**All layers** use the same functions from `packages/core/src/types.ts` via `@agentistics/core`. Never inline pricing calculations.

### "Tokens" means all four counters — `packages/core/src/tokens.ts`

A session carries four billed counters and **`tokens` is always their sum**: `input + output +
cacheRead + cacheWrite`. Measured on one real machine across 123 Claude sessions, `input + output`
alone is **0,34 %** of the volume — so a surface summing two of the four is not slightly low, it is
off by ~300×, and the cost beside it (which priced the cache) disagrees by ~10×.

This was found as a session-drawer bug and turned out to be 19 call sites: the Compare page's
Tokens row and its cost-per-1M, the tag cards and tag detail, the repositories list and its sort,
the repo-detail tiles, the model breakdown's filter, five points in the PDF export,
the header's `N tok` counter, `data.ts` and `tags-detail.ts` on the server, and the session drawer
and recent-sessions list. Rules:

- **Count through `tokens.ts`** — `sessionTokens` / `usageTokens` / `sessionTokenTotal` /
  `usageTokenTotal` / `totalTokens` / `addTokens` / `sumTokens`. Never write the sum by hand.
- **An aggregate type carries `tokens: TokenBreakdown`**, not just `inputTokens`/`outputTokens`
  (`HarnessSummary`, `RepoStat`, `TagAggregate`, `derived.tokenTotals`). The conversational pair is
  kept for surfaces that legitimately want it and is **never** the thing labelled "tokens".
- **`calcCost` gets the real cache counters.** Hardcoding `cacheReadInputTokens: 0` prices the
  cheap 4 % of the volume. For a session with no model, `blendedSessionCost` applies each of the
  four blended rates — pricing cache as fresh input is the opposite error, ~10× too high.
- **A label may not exist without its explanation.** `TOKEN_KINDS` carries label + one-sentence
  `help` in EN/PT, and `totalTokensExplained()` is the sentence that goes under any headline
  figure. These numbers reach the billions; a total with no account of what it contains reads as a
  fault, and an unexplained alarming number is how a dashboard loses the right to be believed.
- **`tokens.lint.test.ts` is the enforcement** — it greps the repo (core / server / web / tui) for
  two-term token sums and for `calcCost` arguments with the cache zeroed, and fails the build.
  Comments and per-field `+=` accumulation are exempt; a genuinely intentional two-term reading
  needs `@tokens-intentional` **with a reason** on the same or a preceding line.

### `MODEL_PRICING` — pricing table (USD per 1M tokens)

```
packages/core/src/types.ts
```

Update here when Anthropic changes prices or releases new models. Fallback (Sonnet 4.6: $3/$15) is the return value of `getModelPrice` when no match is found.

### `getModelPrice(modelId)` — resolves price by model ID

```
packages/core/src/types.ts
```

Tries exact match, then partial match via `startsWith` in both directions. Returns Sonnet 4.6 fallback if no match.

### `calcCost(usage, modelId)` — total cost from a usage record

```
packages/core/src/types.ts
```

Takes a `ModelUsage` object (input, output, cacheRead, cacheWrite in tokens) and returns cost in USD.

### `blendedCostPerToken(modelUsage)` — weighted average rate across models

```
packages/web/src/hooks/useData.ts
```

Used when there is no per-session model ID (project filter active, or per-session cost in PDF export). Weights each model's rate by its token volume in global usage.

### `serveStatic(pathname)` — serves embedded frontend assets

```
packages/server/server/sse.ts
```

Only active when `SERVE_STATIC=1` (set by `cli.ts` for the `server` subcommand). Reads from `embeddedDist` (generated at compile time). Returns `null` in dev mode.

---

## Where each layer calculates cost

| Layer | What it calculates | How |
|-------|--------------------|-----|
| `useData.ts / useDerivedStats` | Filtered `totalCostUSD` | `calcCost()` per model; `blendedCostPerToken()` when project or model filter is active and per-session breakdown is needed |
| `ModelBreakdown.tsx` | Per-model cost in the UI | `calcCost()` |
| `PDFExportModal.tsx` | Per-model cost in PDF | `calcCost()` |
| `PDFExportModal.tsx` | Per-session cost in PDF | `blendedCostPerToken(statsCache.modelUsage)` — sessions have no individual model field |
| `otel-watcher.ts` | Total cost exported via OTel | `calcCost()` from `@agentistics/core` |
| `packages/tui` | Cost in terminal output | `calcCost()` via the pure `selectors.ts` |
| `server/agent-metrics.ts` | Per-agent-invocation cost | `calcCost()` with per-invocation token breakdown |
| `server/rates.ts` | — | Does not calculate cost; only fetches/caches the external pricing table (`/api/rates`) |

---
