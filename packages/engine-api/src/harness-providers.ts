/**
 * harness-providers.ts — 1.33: configure the MODEL PROVIDERS of the harnesses agentistics runs (OpenCode, Hermes)
 * from the product, without a terminal (HARNESS.CONFIG-PELA-INTERFACE).
 *
 * The engine owns everything that touches a harness: the catalogue (generated from the harness itself — opencode's
 * `serve` `/provider` + `/provider/auth`, Hermes' provider registry — never written by hand), the keys (sealed to the
 * machine, handed only to the env of the child the engine or the host starts), the connection test, custom
 * providers and their models, OAuth (a link + a pasted code) and the optional "use in the terminal" copy. The host
 * owns the routes, the capability guard, the audit (without values) and the screen.
 *
 * A CONNECTION is per provider, not per harness: one key pasted once serves every harness that knows the provider
 * (`HpConnection.useIn`), through a generated id map between the catalogues (same base URL + same key variable).
 * Each connection carries the state of its last test, which the screen always shows.
 *
 * Secrets: a value travels host → engine ONLY inside `HpSecretInput.value`, and only from the person's own screen
 * (`origin: 'ui'`) or terminal (`'cli'`). A model-driven caller (`origin: 'mcp'`) may pass only `{ vaultRef }`
 * (`vault://name`), resolved by the HOST through its own use gate before the call; the engine refuses a raw value
 * from `mcp` (`hpRawSecretRefusal`). No member here returns a secret: at most its last 4 characters.
 *
 * Types plus pure helpers, no IO. Optional on `Engine` (`Engine.harnessProviders`): an engine without it has none,
 * and a host that predates it keeps its community `auth.json` flow.
 */

export type HpHarness = 'opencode' | 'hermes'
export const HP_HARNESSES: readonly HpHarness[] = ['opencode', 'hermes'] as const

export type HpLang = 'en' | 'pt'
export type HpSentence = Record<HpLang, string>

/** A condition on another field of the same method (opencode's `prompts[].when`). */
export interface HpWhen { key: string; op: 'eq' | 'neq'; value: string }

/** One input of a connection method. The form is DRAWN from these — no per-provider code in the screen. */
export interface HpField {
  key: string
  kind: 'text' | 'select'
  label: string
  /** Masked input; never echoed, never returned. A key/token/secret is always `secret`. */
  secret: boolean
  /** The environment variable this value is handed to the harness under, when there is one. */
  env?: string
  placeholder?: string
  optional?: boolean
  options?: { label: string; value: string; hint?: string }[]
  when?: HpWhen
}

/**
 * How a provider can be connected.
 * - `api`: a key (plus any extra fields) — sealed by the engine.
 * - `oauth`: sign in with the provider's account — `oauthStart` returns a link, `oauthFinish` takes the pasted code.
 *   The token lives where the HARNESS renews it (opencode `auth.json`): the screen says so in one line.
 * - `env`: several variables and no plugin method (Bedrock, Vertex…): one field per variable.
 */
export interface HpMethod {
  /**
   * Stable per provider: `api` (one key), `env` (one field per variable), `api:<n>` / `oauth:<n>` (n = the harness's own
   * plugin method index), `hermes:<auth_type>` (a Hermes sign-in shown as `unsupported`).
   */
  id: string
  type: 'api' | 'oauth' | 'env'
  label: string
  fields: HpField[]
  /** Hermes-only: a method the engine cannot drive yet (device code / external OAuth) — shown, not offered. */
  unsupported?: HpSentence
}

/** The family the connection test is chosen by. */
export type HpFamily = 'openai-compatible' | 'anthropic' | 'openai' | 'google' | 'openrouter' | 'opencode' | 'other'

export interface HpModelSummary {
  id: string
  name: string
  context?: number
  output?: number
  reasoning?: boolean
  attachment?: boolean
  toolcall?: boolean
  /** USD per million tokens. */
  costIn?: number
  costOut?: number
  status?: string
}

/** One provider of one harness's catalogue. */
export interface HpCatalogProvider {
  /** The id in THIS harness's catalogue. */
  id: string
  name: string
  harness: HpHarness
  /** The shared connection id (the opencode id when both harnesses know it), or null when only this harness does. */
  sharedId: string | null
  /** The key variables the harness reads, in order (`env[0]` is the key). */
  env: string[]
  baseUrl?: string
  family: HpFamily
  methods: HpMethod[]
  modelCount: number
  /** Up to a few models for the list row; the full list comes from `models`. */
  models: HpModelSummary[]
  /** Position in the short "popular" ORDER (lower first), null otherwise. Never a filter: every provider is listed. */
  popular: number | null
  /** Connected in this harness right now (by any means: our sealed key, the harness's own file, an env variable). */
  connected: boolean
  /** A same-origin path the host serves a cached logo from, absent when there is none (monogram). */
  logo?: string
}

export interface HpCatalog {
  harness: HpHarness
  /** Where the list came from: the running harness, its cache, the snapshot embedded in the build, or the Hermes registry. */
  source: 'serve' | 'cache' | 'snapshot' | 'registry'
  /** The harness version that stated it, when known. */
  version?: string
  generatedAt: string
  providers: HpCatalogProvider[]
  /** Why the list is degraded (a fallback was used), else absent. */
  sentence?: HpSentence
}

export type HpTestState = 'ok' | 'refused' | 'no-model-access' | 'unknown' | 'untested'

/** The last connection test. Network down is `unknown` ("cannot tell"), NEVER `refused`. */
export interface HpTestResult {
  state: HpTestState
  /** ISO time of the test. */
  at: string
  harness?: HpHarness
  latencyMs?: number
  /** How many models the provider listed, when the probe lists them. */
  models?: number
  /** OpenRouter-style remaining credit, as the provider states it (no secret). */
  credit?: string
  /** `true` when the test sent one short real message (Bedrock, Vertex, Azure, OAuth…). */
  usedMessage?: boolean
  sentence: HpSentence
}

/** Where a connection's credential lives. Only `sealed` keeps nothing in plain text. */
export type HpStorage =
  /** In the engine's machine-sealed store; handed only to a child's env. */
  | 'sealed'
  /** Saved by the harness itself, in plain text (opencode `auth.json`) — `protect` moves it into `sealed`. */
  | 'harness-file'
  /** Hermes' own `.env`, in plain text — `protect` moves it into `sealed`. */
  | 'harness-env'
  /** An OAuth token the harness renews in its own file (a harness limitation, said on the screen). */
  | 'oauth'
  /** Only a variable of the environment agentistics was started with. */
  | 'process-env'

export interface HpConnection {
  /** The shared id (`HpCatalogProvider.sharedId`, or `custom:<slug>` for a custom provider). */
  id: string
  name: string
  /** Per harness, the id of the provider in that harness's catalogue; absent = that harness does not know it. */
  harnessIds: Partial<Record<HpHarness, string>>
  useIn: Partial<Record<HpHarness, boolean>>
  storage: HpStorage
  /** A plain-text copy was written for the terminal on the person's explicit choice. */
  terminal: Partial<Record<HpHarness, boolean>>
  /** The method used (`HpMethod.id`). */
  methodId: string
  /** Which fields are set — never their values; `last4` only for the key. */
  fields: { key: string; set: boolean; last4?: string }[]
  custom?: { baseUrl: string }
  /** Per harness: the models shown (null = all) and the default. */
  models: Partial<Record<HpHarness, { enabled: string[] | null; default: string | null }>>
  lastTest: HpTestResult | null
  /** `storage` is plain text and `protect` can seal it. */
  protectable: boolean
}

/** A value from the person's screen, or a vault reference resolved by the host before the call. */
export type HpSecretInput = { value: string } | { vaultRef: string }
export type HpOrigin = 'ui' | 'cli' | 'mcp'

export interface HpConnectRequest {
  /** The provider id in `harness`'s catalogue (the screen's selection). */
  providerId: string
  harness: HpHarness
  methodId: string
  /** By `HpField.key`. Secret fields MUST be `HpSecretInput`; plain fields may be a string. */
  fields: Record<string, HpSecretInput | string>
  /** Default: every harness that knows the provider. */
  useIn?: HpHarness[]
  /** Write a plain-text copy for the terminal (off unless the person turns it on). */
  terminal?: boolean
  origin: HpOrigin
  /** Who asked: a person (screen/terminal) or a model. Only a person may get a plain-text copy (`terminal`). */
  requestedBy?: 'person' | 'model'
  /** Test before saving; a `refused` test does not save. Default true. */
  test?: boolean
}

export interface HpCustomRequest {
  /** Absent = a new one (slug from `name`). */
  id?: string
  name: string
  baseUrl: string
  key?: HpSecretInput
  /** Model ids typed by hand, added to the discovered ones. */
  models?: string[]
  useIn?: HpHarness[]
  terminal?: boolean
  origin: HpOrigin
  /** Who asked: a person (screen/terminal) or a model. Only a person may get a plain-text copy (`terminal`). */
  requestedBy?: 'person' | 'model'
}

export interface HpModelsRequest {
  connectionId: string
  harness: HpHarness
  /** null = all models. */
  enabled: string[] | null
  default: string | null
}

export interface HpOauthStart {
  providerId: string
  methodId: string
  inputs?: Record<string, string>
  origin: HpOrigin
}

export interface HpOauthFlow {
  flowId: string
  /** The link the person opens. */
  url: string
  /** `code`: the person pastes the code shown after signing in; `auto`: the engine waits for the provider to confirm. */
  mode: 'auto' | 'code'
  instructions: string
  expiresAt: string
}

export type HpRefusalCode =
  | 'unknown-provider' | 'unknown-method' | 'unknown-connection' | 'missing-field' | 'bad-field'
  | 'raw-secret-from-mcp' | 'bad-vault-ref' | 'test-refused' | 'unavailable' | 'harness-absent' | 'unsupported'
  | 'oauth-expired' | 'oauth-failed' | 'write-failed'

export type HpResult<T> = { ok: true; value: T } | { ok: false; code: HpRefusalCode; sentence: HpSentence }

/** The engine's port. Every member is the engine's; the host routes and audits (without values). */
export interface EngineHarnessProviders {
  /** The harnesses this machine can configure here, and why not for the others. */
  harnesses(): Promise<{ harness: HpHarness; available: boolean; sentence?: HpSentence }[]>
  /** The whole catalogue of one harness (every provider; `query` filters by id/name, `popular` is only an order). */
  catalog(harness: HpHarness, opts?: { query?: string; refresh?: boolean }): Promise<HpResult<HpCatalog>>
  /** The full model list of one provider in one harness (for a custom provider: what its `/models` states). */
  models(harness: HpHarness, providerId: string): Promise<HpResult<HpModelSummary[]>>
  /** Every connection, each with its last test. */
  connections(): Promise<HpConnection[]>
  connect(req: HpConnectRequest): Promise<HpResult<HpConnection>>
  custom(req: HpCustomRequest): Promise<HpResult<HpConnection>>
  /** Before saving a custom provider: the models its `GET {baseUrl}/models` lists (the key is used for the call only). */
  discover(req: { baseUrl: string; key?: HpSecretInput; origin: HpOrigin }): Promise<HpResult<{ models: string[]; test: HpTestResult }>>
  /**
   * Give ANOTHER assistant the key a connection already holds sealed (D10): same vault entry, nothing pasted again and
   * no plain-text copy written. Optional, so an engine that predates it still satisfies the port and the host says it
   * cannot do that yet.
   */
  extend?(req: { connectionId: string; harness: HpHarness; origin: HpOrigin }): Promise<HpResult<HpConnection>>
  setModels(req: HpModelsRequest): Promise<HpResult<HpConnection>>
  test(connectionId: string, opts?: { harness?: HpHarness; allowMessage?: boolean }): Promise<HpResult<HpTestResult>>
  /** Remove the connection; `terminal` also removes the plain-text copies it wrote. */
  remove(connectionId: string, opts?: { terminal?: boolean }): Promise<HpResult<{ removed: boolean }>>
  /** Seal a key the harness saved in plain text; the plain copy goes only after the sealed one tests ok. */
  protect(connectionId: string): Promise<HpResult<HpConnection>>
  oauthStart(req: HpOauthStart): Promise<HpResult<HpOauthFlow>>
  oauthFinish(req: { flowId: string; code?: string; origin: HpOrigin }): Promise<HpResult<HpConnection>>
  /**
   * The env a harness child needs for its connections, merged over `base` — the host calls it for every OpenCode /
   * Hermes child IT starts (terminal sessions, and structured children it relays through `StructuredSpawn.transport`,
   * which the engine leaves alone because a relayed pipe is replayed); the engine applies it to the children it spawns
   * itself. Values are secrets: the host hands them to the child's ENVIRONMENT (never an argv, a log or a record).
   * OpenCode: `AGX_OC_<ID>_KEY` + `OPENCODE_CONFIG_CONTENT` (measured: it wins over the global, the project and
   * `auth.json`). Hermes: the provider's own variable (measured: Hermes' `.env` wins over it, so the engine keeps that
   * file clear of a connected key).
   */
  spawnEnv(harness: HpHarness, base: Readonly<Record<string, string>>): Promise<Record<string, string>>
}

// ── pure helpers ────────────────────────────────────────────────────────────────────────────────

/** `vault://<name>` — the only secret an MCP caller may pass. */
export const HP_VAULT_REF = /^vault:\/\/[A-Za-z0-9][A-Za-z0-9._\-/]{0,127}$/

export function hpIsVaultRef(v: unknown): v is string { return typeof v === 'string' && HP_VAULT_REF.test(v) }

/**
 * PURE. A request from a model (`origin: 'mcp'`) that carries a raw secret value is refused — anywhere in it.
 * Returns the refusal, or null when the request may go on.
 */
export function hpRawSecretRefusal(origin: HpOrigin, inputs: ReadonlyArray<HpSecretInput | string | undefined>): HpResult<never> | null {
  for (const i of inputs) {
    if (i === undefined || typeof i === 'string') continue
    if ('vaultRef' in i) {
      if (!hpIsVaultRef(i.vaultRef)) return { ok: false, code: 'bad-vault-ref', sentence: { en: 'A vault reference looks like vault://name.', pt: 'Uma referência do cofre tem a forma vault://nome.' } }
      continue
    }
    if (origin === 'mcp') return { ok: false, code: 'raw-secret-from-mcp', sentence: { en: 'An assistant may pass only a vault reference (vault://name), never a key.', pt: 'Um assistente só pode passar uma referência do cofre (vault://nome), nunca uma chave.' } }
  }
  return null
}

/** PURE. Is `field` shown, given the values typed so far (opencode `when`)? */
export function hpFieldVisible(field: Pick<HpField, 'when'>, values: Readonly<Record<string, string | undefined>>): boolean {
  if (!field.when) return true
  const v = values[field.when.key] ?? ''
  return field.when.op === 'eq' ? v === field.when.value : v !== field.when.value
}

/** PURE. The visible required fields still missing a value. */
export function hpMissingFields(fields: readonly HpField[], values: Readonly<Record<string, unknown>>): string[] {
  const text: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(values)) text[k] = typeof v === 'string' ? v : v ? 'set' : undefined
  return fields.filter(f => !f.optional && hpFieldVisible(f, text) && !text[f.key]).map(f => f.key)
}

/** PURE. A test state that may be shown as "the key is wrong". `unknown` (network) never is. */
export function hpTestSaysRefused(t: Pick<HpTestResult, 'state'> | null | undefined): boolean {
  return t?.state === 'refused'
}
