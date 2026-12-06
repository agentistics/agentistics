/**
 * provider-balance.ts — OPENCODE.PROVEDOR-COMO-CONTA (saldo). What a provider configured in OpenCode
 * still has to spend, read from the PROVIDER itself with the key OpenCode already stores for it.
 *
 * A generic seam: one `BalanceAdapter` per provider that publishes a balance endpoint. DeepSeek is
 * the only one today (`GET https://api.deepseek.com/user/balance`, Bearer = the key, reply
 * `{is_available, balance_infos:[{currency,total_balance,granted_balance,topped_up_balance}]}`).
 * A provider with no adapter has no balance row — never a confident zero.
 *
 * SECRETS: the key is read at call time — first from the agentistics provider connection (HARNESS.CONFIG, sealed;
 * opened through the same engine seam a spawn uses, `opencode-connections.ts`), then from OpenCode's `auth.json` —
 * sent ONLY to that provider's own
 * endpoint, and never logged, cached, returned or written anywhere. Every error is a CODE; a reply
 * body or an exception message never reaches the caller, and `redactKey` scrubs the key out of any
 * text that might be kept, in case an upstream ever echoes it.
 *
 * Everything but `fetchBalance` / `opencodeBalances` is PURE.
 */

// No filesystem here (`doors.lint` pins every module that can reach a writer): the caller hands in
// the parsed `auth.json` reader — `opencode-web.ts` passes `opencode-auth.ts`'s own `readAuth`.
export type AuthDoc = Record<string, unknown>

/** The key stored under `provider` (`{type:'api', key}`), or null. Never leaves this module except to the provider. */
function keyOf(doc: AuthDoc, provider: string): string | null {
  const v = doc[provider]
  const key = v && typeof v === 'object' ? (v as { key?: unknown }).key : undefined
  return typeof key === 'string' && key ? key : null
}

export interface BalanceAmount {
  currency: string
  /** What can still be spent (granted + topped up). */
  total: number
  granted: number
  toppedUp: number
}

/** `key_unavailable`: a sealed connection exists but its key could not be opened now (e.g. a locked vault). */
export type BalanceError = 'unauthorized' | 'unreachable' | 'bad_reply' | 'no_key' | 'key_unavailable'

export interface ProviderBalance {
  provider: string
  label: string
  /** The provider says requests can be served (DeepSeek's `is_available`). Absent when it does not say. */
  available?: boolean
  amounts: BalanceAmount[]
  /** When the provider answered (ms). */
  at: number
  /** Why there is no figure — a code, never the provider's text. */
  error?: BalanceError
}

export interface BalanceAdapter {
  provider: string
  /** The provider's name, when OpenCode's auth file only gives its id. */
  label: string
  /** The endpoint, given the base URL (overridable for tests). */
  url: (base: string) => string
  defaultBase: string
  /** Env var that overrides the base URL — a mock server in tests, never set in production. */
  baseEnv: string
  parse: (body: unknown) => { available?: boolean; amounts: BalanceAmount[] } | null
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

/** DeepSeek's `/user/balance` reply. Amounts arrive as STRINGS ("110.00"). Null for anything else. */
export function parseDeepseekBalance(body: unknown): { available?: boolean; amounts: BalanceAmount[] } | null {
  if (!body || typeof body !== 'object') return null
  const b = body as { is_available?: unknown; balance_infos?: unknown }
  if (!Array.isArray(b.balance_infos)) return null
  const amounts = b.balance_infos.flatMap((raw): BalanceAmount[] => {
    if (!raw || typeof raw !== 'object') return []
    const r = raw as Record<string, unknown>
    const currency = typeof r.currency === 'string' && /^[A-Z]{3}$/.test(r.currency) ? r.currency : null
    const total = num(r.total_balance)
    if (!currency || total === null) return []
    return [{ currency, total, granted: num(r.granted_balance) ?? 0, toppedUp: num(r.topped_up_balance) ?? 0 }]
  })
  return { ...(typeof b.is_available === 'boolean' ? { available: b.is_available } : {}), amounts }
}

export const BALANCE_ADAPTERS: readonly BalanceAdapter[] = [
  {
    provider: 'deepseek',
    label: 'DeepSeek',
    defaultBase: 'https://api.deepseek.com',
    baseEnv: 'AGENTISTICS_DEEPSEEK_BASE_URL',
    url: base => `${base.replace(/\/+$/, '')}/user/balance`,
    parse: parseDeepseekBalance,
  },
]

export const adapterFor = (provider: string): BalanceAdapter | undefined => BALANCE_ADAPTERS.find(a => a.provider === provider)

/** `text` with every occurrence of `key` replaced — for anything that might be kept. */
export function redactKey(text: string, key: string): string {
  return key ? text.split(key).join('[redacted]') : text
}

/** Only an http(s) base is ever honoured from the environment; anything else falls back to the provider's own. */
export function balanceBase(a: BalanceAdapter, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const o = env[a.baseEnv]
  return o && /^https?:\/\/[^\s]+$/.test(o) ? o : a.defaultBase
}

export async function fetchBalance(
  a: BalanceAdapter,
  key: string | null,
  label: string,
  opts: { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number; env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<ProviderBalance> {
  const now = opts.now ?? Date.now
  const head = { provider: a.provider, label, amounts: [] as BalanceAmount[] }
  if (!key) return { ...head, at: now(), error: 'no_key' }
  const f = opts.fetchImpl ?? fetch
  try {
    const res = await f(a.url(balanceBase(a, opts.env)), {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8_000),
    })
    if (res.status === 401 || res.status === 403) return { ...head, at: now(), error: 'unauthorized' }
    if (!res.ok) return { ...head, at: now(), error: 'unreachable' }
    let body: unknown
    try { body = await res.json() } catch { return { ...head, at: now(), error: 'bad_reply' } }
    const parsed = a.parse(body)
    if (!parsed) return { ...head, at: now(), error: 'bad_reply' }
    return { ...head, ...parsed, at: now() }
  } catch {
    // The exception text may name the URL or headers; nothing of it is kept.
    return { ...head, at: now(), error: 'unreachable' }
  }
}

export const BALANCE_TTL_MS = 60_000
let memo: { at: number; value: ProviderBalance[] } | null = null
let inflight: Promise<ProviderBalance[]> | null = null

/**
 * The providers that have an adapter and a credential here, each with its balance. `sealed` is the agentistics
 * connections' opened keys (`null` = a connection whose key could not be opened now); it wins over `auth.json`.
 * A sealed key that cannot be opened and no `auth.json` key is `key_unavailable` — a sentence, never a zero.
 */
export async function balancesOf(doc: AuthDoc, opts: Parameters<typeof fetchBalance>[3] = {}, sealed: ReadonlyMap<string, string | null> = new Map()): Promise<ProviderBalance[]> {
  const inAuth = (p: string) => Object.prototype.hasOwnProperty.call(doc, p) && !!doc[p] && typeof doc[p] === 'object'
  const rows = BALANCE_ADAPTERS.filter(a => sealed.has(a.provider) || inAuth(a.provider))
  return Promise.all(rows.map(a => {
    const key = sealed.get(a.provider) || keyOf(doc, a.provider)
    if (!key && sealed.has(a.provider)) return { provider: a.provider, label: a.label, amounts: [], at: (opts.now ?? Date.now)(), error: 'key_unavailable' as const }
    return fetchBalance(a, key, a.label, opts)
  }))
}

/** The adapters' provider ids (what `sealedKeys` is asked for). */
export const BALANCE_PROVIDERS: readonly string[] = BALANCE_ADAPTERS.map(a => a.provider)

/**
 * Cached for a minute (the page and the session meter poll it); `fresh` skips the cache. Only the RESULT is cached
 * (amounts and codes) — never a key. `sealedKeys` opens the agentistics connections' keys for this call only.
 */
export async function opencodeBalances(
  readDoc: () => Promise<AuthDoc>,
  fresh = false,
  sealedKeys: (providers: readonly string[]) => Promise<ReadonlyMap<string, string | null>> = async () => new Map(),
): Promise<ProviderBalance[]> {
  if (!fresh && memo && Date.now() - memo.at < BALANCE_TTL_MS) return memo.value
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const sealed = await sealedKeys(BALANCE_PROVIDERS).catch(() => new Map<string, string | null>())
      const value = await balancesOf(await readDoc().catch(() => ({})), {}, sealed)
      memo = { at: Date.now(), value }
      return value
    } finally { inflight = null }
  })()
  return inflight
}

/** Tests only. */
export function resetBalanceCacheForTests(): void { memo = null; inflight = null }
