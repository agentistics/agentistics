/**
 * pricing-identity.ts — WHO BILLS a usage, and for WHICH ACCOUNT (PRECOS S1, spec §4).
 *
 * A model id is not a billing identity. `claude-opus-5` may be billed by Anthropic direct, by
 * OpenRouter, by Bedrock or by a subscription; nothing in the id says which. So the billing identity
 * is carried SEPARATELY, comes only from a source the harness itself declares (`HARNESS_IDENTITY`),
 * and is resolved BEFORE the model id is canonicalised: `canonicalModelId` strips gateway prefixes
 * (`openrouter/anthropic/claude-opus-4.8` -> `claude-opus-4-8`), which is right for FINDING a model
 * and wrong for knowing who charged for it. `routeModelId` therefore keeps the id exactly as the
 * source wrote it.
 *
 * Rules (each one was a defect waiting to happen):
 *  - A billing provider is NEVER inferred from the model family. No explicit route => `null`, and a
 *    `null` provider means no provider/account/model rule can apply (only the identifiable base rate).
 *  - A route is accepted only from the source kind its harness declares. A route read off the model
 *    id's family (`model-family`) is accepted by no harness.
 *  - An account is bound to a usage by the INTERVAL it was in force ([from, until), UTC). A switch
 *    never relabels earlier events, and "the account connected right now" is never a fallback: a
 *    usage with no timestamp, or outside every segment, has NO account.
 *  - `accountKey` is an opaque id (no secret, no e-mail, no display name).
 *
 * Pure: no IO, no clock.
 */
import { NATIVE_HARNESS_ID, type SurfaceHarnessId } from './types'

/** Where an identity field may legitimately come from. A closed set: a new source is a decision. */
export type IdentitySource =
  /** A route/billing statement recorded at launch or on the usage itself (claude, codex, gemini, copilot, antigravity, kimi). */
  | 'launch-route-metadata'
  /** opencode's `providerID`, resolved through the explicit route registry. */
  | 'provider-id'
  /** hermes's `billing_provider` column. */
  | 'billing-provider-column'
  /** The native runtime's own provider configuration (it is the one caller that KNOWS who it calls). */
  | 'runtime-provider-config'
  /** The managed-session -> account link (`resolveSessionAccount` / the account-switch registry), by interval. */
  | 'managed-session-account'

/** A source a caller CLAIMS an identity came from. `model-family` exists only to be refused. */
export type IdentityEvidenceKind = IdentitySource | 'model-family' | 'current-account' | 'environment'

export interface HarnessIdentityRule {
  /** Where the billing provider may come from; `null` = this harness can never state one. */
  billingProvider: IdentitySource | null
  /** Where the account may come from; `null` = this harness can never state one. */
  accountKey: IdentitySource | null
  /** Why the field is `null` when nothing eligible was recorded. One sentence, shown to a person. */
  unavailableReason: string
}

/**
 * One row per harness a SURFACE may show — `Record<SurfaceHarnessId, …>`, so adding a harness (the
 * native one included) fails the build until its identity story is written down. Same pattern as
 * `HARNESS_CAPABILITIES`. The row names the ELIGIBLE source, never an identity that was inferred.
 */
export const HARNESS_IDENTITY: Record<SurfaceHarnessId, HarnessIdentityRule> = {
  claude: {
    billingProvider: 'launch-route-metadata',
    accountKey: 'managed-session-account',
    unavailableReason: 'A bare Claude model id does not prove direct Anthropic billing (it could be a gateway); a subscription plan is not an API bill.',
  },
  codex: {
    billingProvider: 'launch-route-metadata',
    accountKey: 'managed-session-account',
    unavailableReason: 'An OpenAI model id does not prove direct billing or a gateway; OAuth/plan use is a subscription.',
  },
  gemini: {
    billingProvider: 'launch-route-metadata',
    accountKey: 'managed-session-account',
    unavailableReason: 'The Gemini family does not tell the Developer API, Vertex and a plan apart.',
  },
  copilot: {
    billingProvider: 'launch-route-metadata',
    accountKey: 'managed-session-account',
    unavailableReason: 'The chosen model does not identify the API that bills; credits are not a per-token price.',
  },
  antigravity: {
    billingProvider: 'launch-route-metadata',
    accountKey: 'managed-session-account',
    unavailableReason: 'The harness and model names do not show who bills by token.',
  },
  kimi: {
    billingProvider: 'launch-route-metadata',
    accountKey: 'managed-session-account',
    unavailableReason: 'The Kimi name does not prove direct Moonshot billing (CN/international/plan differ).',
  },
  opencode: {
    billingProvider: 'provider-id',
    accountKey: 'managed-session-account',
    unavailableReason: 'A custom or unmapped providerID is not a billing provider, and a providerID is never an account.',
  },
  hermes: {
    billingProvider: 'billing-provider-column',
    accountKey: 'managed-session-account',
    unavailableReason: 'The billing_provider column is absent/null or an ambiguous alias, and it never identifies an account.',
  },
  [NATIVE_HARNESS_ID]: {
    billingProvider: 'runtime-provider-config',
    accountKey: 'runtime-provider-config',
    unavailableReason: 'The native runtime names the provider it called; the account is the opaque credential slot of that provider config, null when the config names none.',
  },
}

/** Canonical billing providers — WHO CHARGES. `openai-compatible` is a protocol, never listed here. */
export type BillingProviderId =
  | 'anthropic' | 'openai' | 'google-gemini-api' | 'google-vertex' | 'openrouter' | 'deepseek'
  | 'moonshot' | 'aws-bedrock' | 'azure' | 'xai' | 'mistral' | 'opencode-zen'

/**
 * Explicit route registry: what a source wrote -> who charges. An alias that is ambiguous (`google`
 * could be the Developer API or Vertex; `moonshot` could be CN or international) is deliberately
 * ABSENT: it resolves to `null`, which is the honest answer.
 */
const BILLING_ALIASES: Record<string, BillingProviderId> = {
  anthropic: 'anthropic',
  openai: 'openai',
  'google-gemini-api': 'google-gemini-api',
  'gemini-api': 'google-gemini-api',
  'ai-studio': 'google-gemini-api',
  'google-vertex': 'google-vertex',
  vertex: 'google-vertex',
  'vertex-ai': 'google-vertex',
  openrouter: 'openrouter',
  deepseek: 'deepseek',
  // `moonshot`, `moonshot-ai` and `kimi` are ABSENT on purpose: none says whether the platform is the
  // CN or the international one (or a plan), and they bill differently. A source that can state an
  // unambiguous platform (an endpoint host) adds its own alias here; until then they resolve to null.
  bedrock: 'aws-bedrock',
  'aws-bedrock': 'aws-bedrock',
  azure: 'azure',
  'azure-foundry': 'azure',
  xai: 'xai',
  mistral: 'mistral',
  opencode: 'opencode-zen',
  'opencode-zen': 'opencode-zen',
  zen: 'opencode-zen',
}

/** A raw route name -> a billing provider, or `null` when unknown/ambiguous. Never guesses. */
export function normalizeBillingProvider(raw: string | null | undefined): BillingProviderId | null {
  if (typeof raw !== 'string') return null
  const key = raw.trim().toLowerCase()
  return key && Object.prototype.hasOwnProperty.call(BILLING_ALIASES, key) ? BILLING_ALIASES[key]! : null
}

/** One interval an account was in force. `until` absent = still in force. UTC ISO, `[from, until)`. */
export interface AccountSegment {
  accountKey: string
  from: string
  until?: string
}

/** The billing identity of ONE usage. Every field is absent rather than guessed. */
export interface BillingContext {
  /** Who charges; `null` when no eligible source stated it. */
  billingProvider: BillingProviderId | null
  /** The opaque account; `null` when no segment covers the usage instant. */
  accountKey: string | null
  /** The model id EXACTLY as the source wrote it — gateway prefixes included, never canonicalised. */
  routeModelId: string
  region?: string
  serviceTier?: string
  /** The cloud deployment/endpoint the route names (an Azure deployment, a Bedrock profile). */
  deployment?: string
  /** The model's manufacturer as the source states it; never decides who bills. */
  modelVendor?: string
  currency?: 'USD'
}

export interface ResolveBillingInput {
  harness: SurfaceHarnessId
  /** The model id as the source wrote it. */
  rawModelId: string
  /** The route statement the harness recorded, plus WHERE it was read. */
  route?: { raw: string | null | undefined; evidence: IdentityEvidenceKind } | null
  /** The account history of the session (managed link, by interval). */
  accountSegments?: readonly AccountSegment[] | null
  /** Where the account history came from; defaults to the harness's declared source. */
  accountEvidence?: IdentityEvidenceKind
  /** The instant of the usage (ISO). Without it no account can be bound. */
  occurredAt?: string | null
  region?: string
  serviceTier?: string
  deployment?: string
  modelVendor?: string
  currency?: 'USD'
}

/** Parse an ISO instant to epoch ms; `NaN` for anything that is not a full timestamp. */
export function instantMs(iso: string | null | undefined): number {
  if (typeof iso !== 'string') return NaN
  // A date alone is ambiguous about the zone, and the zone is the whole point of UTC intervals.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(iso)) return NaN
  return Date.parse(iso)
}

/** The account in force at `at`, from intervals `[from, until)`; `null` when none covers it. */
export function accountAt(segments: readonly AccountSegment[] | null | undefined, at: string | null | undefined): string | null {
  const t = instantMs(at)
  if (!segments || Number.isNaN(t)) return null
  let found: string | null = null
  for (const s of segments) {
    const from = instantMs(s.from)
    const until = s.until === undefined ? Infinity : instantMs(s.until)
    if (Number.isNaN(from) || Number.isNaN(until)) continue
    if (t >= from && t < until) {
      // Two segments covering one instant is a corrupt history: refuse rather than pick by order.
      if (found !== null && found !== s.accountKey) return null
      found = s.accountKey
    }
  }
  return found
}

/**
 * The billing identity of a usage, resolved from the RAW model id and what the harness recorded.
 * Runs before any canonicalisation: `routeModelId` is `rawModelId`, untouched.
 */
export function resolveBillingContext(input: ResolveBillingInput): BillingContext {
  const rule = HARNESS_IDENTITY[input.harness]
  let billingProvider: BillingProviderId | null = null
  if (rule && rule.billingProvider !== null && input.route && input.route.evidence === rule.billingProvider) {
    billingProvider = normalizeBillingProvider(input.route.raw)
  }
  let accountKey: string | null = null
  if (rule && rule.accountKey !== null && (input.accountEvidence ?? rule.accountKey) === rule.accountKey) {
    accountKey = accountAt(input.accountSegments, input.occurredAt)
  }
  const ctx: BillingContext = { billingProvider, accountKey, routeModelId: input.rawModelId }
  if (input.region !== undefined) ctx.region = input.region
  if (input.serviceTier !== undefined) ctx.serviceTier = input.serviceTier
  if (input.deployment !== undefined) ctx.deployment = input.deployment
  if (input.modelVendor !== undefined) ctx.modelVendor = input.modelVendor
  if (input.currency !== undefined) ctx.currency = input.currency
  return ctx
}
