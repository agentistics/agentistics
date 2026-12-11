/**
 * harness-providers-web.ts — `/api/harness-providers/*` (engine-api 1.33, HARNESS.CONFIG-PELA-INTERFACE S7): the
 * host's door to `Engine.harnessProviders`, the MODEL PROVIDERS of OpenCode and Hermes configured from the screen
 * and from the MCP, without a terminal.
 *
 * The engine owns everything that touches a harness (catalogue, sealed keys, tests, OAuth, the child env); this
 * module only ROUTES, AUDITS (never a value) and resolves `vault://` references BEFORE the engine sees the request:
 *
 *   - A value pasted on the person's own screen (`origin: 'ui'`) travels to the engine as `{ value }` and is sealed
 *     there. It is in no reply, no log line and no audit field.
 *   - A model-driven caller (the MCP, proven by its session HMAC, or any request that says `origin: 'mcp'`) may pass
 *     ONLY `{ vaultRef: 'vault://name' }`. The host resolves it through the vault's own use gate (`useRef`: the session
 *     must hold a grant for that reference, and confirm-each-use applies). A resolved reference is a raw value by the
 *     time it reaches the engine, which refuses a raw value from `mcp` by contract, so the host forwards it as
 *     `origin: 'cli'` (a value the host itself vouches for) and the audit records `via: 'vault'`.
 *   - A raw value from a model is refused here first (`hpRawSecretRefusal`), never forwarded.
 *
 * The whole prefix is one `localShell` entry in `capability-guard.ts` (it writes credentials and starts the harness).
 * Logos come from models.dev, fetched and cached IN MEMORY by this server (the CSP allows no external origin) and
 * served same-origin; a provider with no logo draws a monogram.
 *
 * Host capability (r8, ENTREGA.GARANTIDA `doors.lint`): this module writes no file and imports no writer, no data
 * dir and no audit module — the audit sink, the vault's use gate and the engine are HANDED in by `index.ts`. The
 * logo cache is a bounded in-memory map (a restart re-fetches; the browser keeps its own copy for a day).
 */
import { harnessProviderTextIsKey } from '@agentistics/core'
import {
  HP_HARNESSES, hpIsVaultRef, hpRawSecretRefusal,
  type EngineHarnessProviders, type HpCatalog, type HpHarness, type HpOrigin, type HpResult, type HpSecretInput,
} from '@agentistics/engine-api'
import { readJsonLimited } from './limits'

export const HP_PREFIX = '/api/harness-providers'
const BODY_LIMIT = 64 * 1024
const LOGO_ID = /^[a-z0-9][a-z0-9._-]{0,80}$/i
const LOGO_MAX_BYTES = 256 * 1024
const LOGO_MISS_TTL_MS = 6 * 60 * 60_000
/** In-memory logo cache bound: at most this many logos and this many bytes in total (oldest dropped first). */
export const LOGO_CACHE_MAX = 300
export const LOGO_CACHE_MAX_BYTES = 8 * 1024 * 1024

/** The audit record this route writes — a subset of `audit.ts`'s `AuditInput` (index.ts passes `writeAudit`). */
export interface HpAuditInput { action: 'config.update'; ip: string; actorId?: string; meta?: Record<string, unknown> }

export type ResolveRef = (sessionId: string, ref: string) => Promise<{ ok: true; value: string } | { ok: false; code: string }>

export interface HpDeps {
  /** `engine()?.harnessProviders`, or null (community build / older engine). */
  hp: EngineHarnessProviders | null
  /** The verified session behind a `{ session: { id, token } }` proof, or null. */
  verifySession(id: unknown, token: unknown): Promise<string | null>
  /** The vault's use gate for a granted reference (`vault/grants.ts useRef`). */
  resolveRef: ResolveRef
  audit(input: HpAuditInput): void
  ip: string
  headers?: Record<string, string>
  /** Puts the installers' bin folders on this process's PATH (`adoptUserBinOnPath`, injected by index.ts). */
  adoptPath(): void
  /** Logo download (injected for tests). */
  fetchLogo?: (id: string) => Promise<Uint8Array | null>
  log?: (line: string) => void
}

const S = (en: string, pt: string) => ({ en, pt })

/** PURE. Every secret input of a request, in order (for the refusal check and the scrubber). */
export function secretInputsOf(body: Record<string, unknown>): HpSecretInput[] {
  const out: HpSecretInput[] = []
  const take = (v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>
      if (typeof o.value === 'string') out.push({ value: o.value })
      else if (typeof o.vaultRef === 'string') out.push({ vaultRef: o.vaultRef })
    }
  }
  if (body.fields && typeof body.fields === 'object') for (const v of Object.values(body.fields as Record<string, unknown>)) take(v)
  take(body.key)
  return out
}

/** PURE. A bare string that LOOKS like a vault reference is one (the MCP's schema takes strings). */
export function normalizeSecret(v: unknown): HpSecretInput | string | undefined {
  if (typeof v === 'string') return hpIsVaultRef(v) ? { vaultRef: v } : v
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>
    if (typeof o.value === 'string') return { value: o.value }
    if (typeof o.vaultRef === 'string') return { vaultRef: o.vaultRef }
  }
  return undefined
}

/** PURE. Replace every occurrence of a secret value in a text (for a log line that quotes an engine error). */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join('***')
  return out
}

const isHarness = (v: unknown): v is HpHarness => typeof v === 'string' && (HP_HARNESSES as readonly string[]).includes(v)

function refusal(code: string, sentence: { en: string; pt: string }, status = 422): Response {
  return Response.json({ ok: false, code, sentence }, { status })
}

/**
 * Resolve every `vaultRef` in a request through the session's grant. Returns the request with `{ value }` in place,
 * or a refusal. A reference with no verified session is refused: the vault hands values only to a session it granted.
 */
async function resolveRefs(
  fields: Record<string, HpSecretInput | string>, key: HpSecretInput | undefined, sessionId: string | null, deps: HpDeps,
): Promise<{ ok: true; fields: Record<string, HpSecretInput | string>; key?: HpSecretInput; values: string[]; viaVault: boolean } | { ok: false; res: Response }> {
  const values: string[] = []
  let viaVault = false
  const one = async (v: HpSecretInput): Promise<HpSecretInput | Response> => {
    if ('value' in v) { values.push(v.value); return v }
    if (!hpIsVaultRef(v.vaultRef)) return refusal('bad-vault-ref', S('A vault reference looks like vault://name.', 'Uma referência do cofre tem a forma vault://nome.'), 400)
    if (!sessionId) return refusal('vault-needs-session', S('A vault reference is resolved only for a session the vault granted it to. Grant the item to this session in the Vault, or paste the key on the screen.', 'Uma referência do cofre só é resolvida para uma sessão que recebeu acesso a ela. Dê acesso ao item para esta sessão no Cofre, ou cole a chave na tela.'))
    const r = await deps.resolveRef(sessionId, v.vaultRef)
    if (!r.ok) return refusal(`vault-${r.code}`, vaultSentence(r.code))
    viaVault = true
    values.push(r.value)
    return { value: r.value }
  }
  const outFields: Record<string, HpSecretInput | string> = {}
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'string') { outFields[k] = v; continue }
    const r = await one(v)
    if (r instanceof Response) return { ok: false, res: r }
    outFields[k] = r
  }
  let outKey: HpSecretInput | undefined
  if (key) {
    const r = await one(key)
    if (r instanceof Response) return { ok: false, res: r }
    outKey = r
  }
  return { ok: true, fields: outFields, ...(outKey ? { key: outKey } : {}), values, viaVault }
}

function vaultSentence(code: string) {
  switch (code) {
    case 'not-granted': return S('This session was not granted that vault item. Grant it in the Vault first.', 'Esta sessão não recebeu acesso a esse item do cofre. Dê acesso no Cofre primeiro.')
    case 'vault-locked': return S('The vault is locked. Unlock it and try again.', 'O cofre está trancado. Destranque e tente de novo.')
    case 'use-denied': return S('The use of that vault item was denied.', 'O uso desse item do cofre foi negado.')
    case 'use-pending': return S('The use of that vault item is waiting for approval on the screen.', 'O uso desse item do cofre está esperando aprovação na tela.')
    case 'secret-gone': return S('That vault item no longer exists.', 'Esse item do cofre não existe mais.')
    case 'remote-not-storable': return S('An organization or workspace key is never saved on this computer, so it cannot be used to connect a provider. It only works inside the commands the session runs.', 'Uma chave da organização ou do workspace nunca é salva neste computador, então não serve para conectar um provedor. Ela só funciona dentro dos comandos que a sessão executa.')
    default: return S('The vault could not hand that item over.', 'O cofre não conseguiu entregar esse item.')
  }
}

function fieldsOf(raw: unknown): Record<string, HpSecretInput | string> | null {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, HpSecretInput | string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = normalizeSecret(v)
    if (n === undefined) return null
    out[k] = n
  }
  return out
}

const harnessList = (v: unknown): HpHarness[] | undefined => Array.isArray(v) ? v.filter(isHarness) : undefined
const optBool = (v: unknown): boolean | undefined => typeof v === 'boolean' ? v : undefined

/** Same-origin logo path for a provider id (the host fills `HpCatalogProvider.logo`, the engine leaves it empty). */
export const logoPath = (id: string) => `${HP_PREFIX}/logo/${encodeURIComponent(id)}`

/** PURE. The catalogue with `logo` filled for every provider whose id can name a models.dev logo. */
export function withLogos(c: HpCatalog): HpCatalog {
  return { ...c, providers: c.providers.map(p => {
    const id = p.sharedId && !p.sharedId.startsWith('custom:') ? p.sharedId : p.id
    return p.logo || !LOGO_ID.test(id) ? p : { ...p, logo: logoPath(id) }
  }) }
}

const logoMisses = new Map<string, number>()
const logoCache = new Map<string, Uint8Array>()
let logoCacheBytes = 0

/** Bounded in-memory logo cache (insertion order = age). Exported for tests. */
export function rememberLogo(id: string, buf: Uint8Array): void {
  const prev = logoCache.get(id)
  if (prev) { logoCacheBytes -= prev.byteLength; logoCache.delete(id) }
  logoCache.set(id, buf)
  logoCacheBytes += buf.byteLength
  for (const [k, v] of logoCache) {
    if (logoCache.size <= LOGO_CACHE_MAX && logoCacheBytes <= LOGO_CACHE_MAX_BYTES) break
    logoCache.delete(k); logoCacheBytes -= v.byteLength
  }
}
export const cachedLogo = (id: string): Uint8Array | undefined => logoCache.get(id)
export function __resetLogoCache(): void { logoCache.clear(); logoMisses.clear(); logoCacheBytes = 0 }
async function defaultFetchLogo(id: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(`https://models.dev/logos/${encodeURIComponent(id)}.svg`, { signal: AbortSignal.timeout(5000), redirect: 'error' })
    if (!res.ok) return null
    const len = Number(res.headers.get('content-length') ?? 0)
    if (len > LOGO_MAX_BYTES) return null
    const buf = new Uint8Array(await res.arrayBuffer())
    return buf.byteLength > LOGO_MAX_BYTES ? null : buf
  } catch { return null }
}

/** PURE. Only something that is an SVG document is served (a proxy error page is not a logo). */
export function looksLikeSvg(buf: Uint8Array): boolean {
  const head = new TextDecoder().decode(buf.subarray(0, 512)).trimStart().toLowerCase()
  return head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))
}

async function serveLogo(id: string, deps: HpDeps): Promise<Response> {
  const headers = {
    'Content-Type': 'image/svg+xml',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened directly is a document: no script, no external load, sandboxed.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'public, max-age=86400',
  }
  if (!LOGO_ID.test(id)) return new Response('Not found', { status: 404 })
  const key = id.toLowerCase()
  const hit = logoCache.get(key)
  if (hit) return new Response(new Uint8Array(hit), { headers })
  const missAt = logoMisses.get(id)
  if (missAt && Date.now() - missAt < LOGO_MISS_TTL_MS) return new Response('Not found', { status: 404 })
  const buf = await (deps.fetchLogo ?? defaultFetchLogo)(id)
  if (!buf || !looksLikeSvg(buf)) { logoMisses.set(id, Date.now()); return new Response('Not found', { status: 404 }) }
  rememberLogo(key, buf)
  return new Response(new Uint8Array(buf), { headers })
}

/** Engine answer → HTTP. A refusal is 422 with its code and sentence; nothing else of the engine's text leaves. */
function answer<T>(r: HpResult<T>, headers?: Record<string, string>): Response {
  return r.ok ? Response.json({ ok: true, value: r.value }, { headers }) : Response.json({ ok: false, code: r.code, sentence: r.sentence }, { status: 422, headers })
}

export async function handleHarnessProvidersRequest(req: Request, deps: HpDeps): Promise<Response> {
  const url = new URL(req.url)
  const sub = url.pathname.slice(HP_PREFIX.length) || '/'
  const headers = deps.headers ?? {}
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers })
  const log = deps.log ?? ((l: string) => console.error(l))

  if (sub.startsWith('/logo/') && req.method === 'GET') {
    let id: string
    try { id = decodeURIComponent(sub.slice('/logo/'.length)) } catch { return json({ error: 'Not found' }, 404) }
    return serveLogo(id, deps)
  }

  const hp = deps.hp
  // The engine runs `hermes` / `opencode` by NAME on this process's PATH: a harness installed a minute ago (Hermes
  // lands in a folder agentistics owns) must be there without a restart, or its configuration is "not accepted".
  deps.adoptPath()
  if (sub === '/' && req.method === 'GET') {
    if (!hp) return json({ engine: false, harnesses: [] })
    return json({ engine: true, harnesses: await hp.harnesses() })
  }
  if (!hp) return json({ ok: false, code: 'engine-absent', sentence: S('This build has no engine to configure providers; the OpenCode key form below still works.', 'Esta versão não tem o motor que configura provedores; o formulário de chave do OpenCode continua funcionando.') }, 404)

  let secrets: string[] = []
  try {
    if (req.method === 'GET') {
      if (sub === '/catalog') {
        const h = url.searchParams.get('harness')
        if (!isHarness(h)) return json({ error: 'bad_harness' }, 400)
        const r = await hp.catalog(h, { ...(url.searchParams.get('query') ? { query: url.searchParams.get('query')!.slice(0, 200) } : {}), ...(url.searchParams.get('refresh') === '1' ? { refresh: true } : {}) })
        return answer(r.ok ? { ok: true, value: withLogos(r.value) } : r, headers)
      }
      if (sub === '/models') {
        const h = url.searchParams.get('harness'), p = url.searchParams.get('provider')
        if (!isHarness(h) || !p) return json({ error: 'bad_request' }, 400)
        return answer(await hp.models(h, p.slice(0, 200)), headers)
      }
      if (sub === '/connections') return json({ ok: true, value: await hp.connections() })
      return json({ error: 'Not found' }, 404)
    }
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
    if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return json({ error: 'Expected application/json' }, 415)
    const parsed = await readJsonLimited<Record<string, unknown>>(req, BODY_LIMIT)
    if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) return json({ error: 'Invalid request' }, parsed.ok ? 400 : parsed.error === 'too_large' ? 413 : 400)
    const body = parsed.value
    const proof = body.session as { id?: unknown; token?: unknown } | undefined
    const sessionId = proof && typeof proof === 'object' ? await deps.verifySession(proof.id, proof.token) : null
    // A proven session is an assistant; a request that says it is one is believed too (it can only lose power).
    const origin: HpOrigin = sessionId || body.origin === 'mcp' || proof ? 'mcp' : 'ui'
    const actor = sessionId ? `session:${sessionId}` : origin
    // Authorize using the original requester, before vault resolution can vouch for a value.
    if (origin === 'mcp' && body.terminal === true && ['/connect', '/custom', '/remove'].includes(sub)) {
      return json({ ok: false, code: 'terminal-person-only', sentence: S('Only a person can enable use outside agentistics', 'Só uma pessoa pode ligar o uso fora do agentistics') }, 422)
    }
    // Validate before resolving vault refs (which changes the engine origin to cli), persisting, or auditing text.
    if (origin === 'mcp') {
      const text = [body.name, body.id, body.connectionId, body.default,
        ...(Array.isArray(body.models) ? body.models : []), ...(Array.isArray(body.enabled) ? body.enabled : [])]
      if (text.some(v => typeof v === 'string' && harnessProviderTextIsKey(v))) {
        return json({ ok: false, code: 'raw-secret-from-mcp', sentence: S('An assistant may pass only a vault reference (vault://name), never a key.', 'Um assistente só pode passar uma referência do cofre (vault://nome), nunca uma chave.') }, 422)
      }
    }
    // One host action (`config.update`, the engine contract's own union) with the operation named in meta.
    const audit = (op: 'harness-provider.connect' | 'harness-provider.change' | 'harness-provider.remove', meta: Record<string, unknown>) => deps.audit({ action: 'config.update', ip: deps.ip, actorId: actor, meta: { area: 'harness-providers', op, ...meta, origin } })

    const prepareSecrets = async (fields: Record<string, HpSecretInput | string>, key?: HpSecretInput) => {
      const refused = hpRawSecretRefusal(origin, [...Object.values(fields), key])
      if (refused && !refused.ok) return { ok: false as const, res: json({ ok: false, code: refused.code, sentence: refused.sentence }, 422) }
      const r = await resolveRefs(fields, key, sessionId, deps)
      if (!r.ok) return r
      secrets = r.values
      // A resolved reference is a value the HOST vouches for: forwarded as `cli`, never as `mcp` (the engine would refuse it).
      return { ...r, origin: (r.viaVault ? 'cli' : origin) as HpOrigin }
    }

    switch (sub) {
      case '/connect': {
        const fields = fieldsOf(body.fields)
        if (!fields || !isHarness(body.harness) || typeof body.providerId !== 'string' || typeof body.methodId !== 'string') return json({ error: 'bad_request' }, 400)
        if (origin === 'mcp') {
          // A key typed as a bare string into a SECRET field is still a key: the catalogue says which fields are secret.
          const cat = await hp.catalog(body.harness)
          const method = cat.ok ? cat.value.providers.find(p => p.id === body.providerId)?.methods.find(m => m.id === body.methodId) : undefined
          const secretKeys = new Set((method?.fields ?? []).filter(f => f.secret).map(f => f.key))
          if (Object.entries(fields).some(([k, v]) => typeof v === 'string' && (secretKeys.has(k) || !method))) {
            return json({ ok: false, code: 'raw-secret-from-mcp', sentence: S('An assistant may pass only a vault reference (vault://name), never a key.', 'Um assistente só pode passar uma referência do cofre (vault://nome), nunca uma chave.') }, 422)
          }
        }
        const s = await prepareSecrets(fields)
        if (!s.ok) return s.res
        const useIn = harnessList(body.useIn), terminal = optBool(body.terminal), test = optBool(body.test)
        const r = await hp.connect({ providerId: body.providerId, harness: body.harness, methodId: body.methodId, fields: s.fields, origin: s.origin, requestedBy: origin === 'mcp' ? 'model' : 'person', ...(useIn ? { useIn } : {}), ...(terminal !== undefined ? { terminal } : {}), ...(test !== undefined ? { test } : {}) })
        audit('harness-provider.connect', { provider: body.providerId, harness: body.harness, method: body.methodId, via: s.viaVault ? 'vault' : 'value', ok: r.ok, ...(r.ok ? {} : { code: r.code }) })
        return answer(r, headers)
      }
      case '/custom': {
        const key = body.key === undefined ? undefined : normalizeSecret(body.key)
        if (typeof body.name !== 'string' || typeof body.baseUrl !== 'string' || (body.key !== undefined && (key === undefined || typeof key === 'string'))) return json({ error: 'bad_request' }, 400)
        const s = await prepareSecrets({}, key as HpSecretInput | undefined)
        if (!s.ok) return s.res
        const models = Array.isArray(body.models) ? body.models.filter((m): m is string => typeof m === 'string').slice(0, 500) : undefined
        const useIn = harnessList(body.useIn), terminal = optBool(body.terminal)
        const r = await hp.custom({ name: body.name.slice(0, 120), baseUrl: body.baseUrl.slice(0, 2048), origin: s.origin, requestedBy: origin === 'mcp' ? 'model' : 'person', ...(typeof body.id === 'string' ? { id: body.id } : {}), ...(s.key ? { key: s.key } : {}), ...(models ? { models } : {}), ...(useIn ? { useIn } : {}), ...(terminal !== undefined ? { terminal } : {}) })
        audit('harness-provider.connect', { provider: 'custom', ...(r.ok ? { connection: r.value.id } : { code: r.code }), via: s.viaVault ? 'vault' : s.key ? 'value' : 'none', ok: r.ok })
        return answer(r, headers)
      }
      case '/discover': {
        const key = body.key === undefined ? undefined : normalizeSecret(body.key)
        if (typeof body.baseUrl !== 'string' || (body.key !== undefined && (key === undefined || typeof key === 'string'))) return json({ error: 'bad_request' }, 400)
        const s = await prepareSecrets({}, key as HpSecretInput | undefined)
        if (!s.ok) return s.res
        return answer(await hp.discover({ baseUrl: body.baseUrl.slice(0, 2048), origin: s.origin, ...(s.key ? { key: s.key } : {}) }), headers)
      }
      case '/set-models': {
        if (typeof body.connectionId !== 'string' || !isHarness(body.harness)) return json({ error: 'bad_request' }, 400)
        const enabled = body.enabled === null ? null : Array.isArray(body.enabled) ? body.enabled.filter((m): m is string => typeof m === 'string').slice(0, 2000) : undefined
        const def = body.default === null ? null : typeof body.default === 'string' ? body.default : undefined
        if (enabled === undefined || def === undefined) return json({ error: 'bad_request' }, 400)
        const r = await hp.setModels({ connectionId: body.connectionId, harness: body.harness, enabled, default: def })
        audit('harness-provider.change', { connection: body.connectionId, harness: body.harness, what: 'models', ok: r.ok })
        return answer(r, headers)
      }
      case '/test': {
        if (typeof body.connectionId !== 'string') return json({ error: 'bad_request' }, 400)
        const allowMessage = optBool(body.allowMessage)
        const r = await hp.test(body.connectionId, { ...(isHarness(body.harness) ? { harness: body.harness } : {}), ...(allowMessage !== undefined ? { allowMessage } : {}) })
        audit('harness-provider.change', { connection: body.connectionId, what: 'test', ok: r.ok })
        return answer(r, headers)
      }
      case '/remove': {
        if (typeof body.connectionId !== 'string') return json({ error: 'bad_request' }, 400)
        const terminal = optBool(body.terminal)
        const r = await hp.remove(body.connectionId, terminal !== undefined ? { terminal } : {})
        audit('harness-provider.remove', { connection: body.connectionId, ok: r.ok })
        return answer(r, headers)
      }
      case '/extend': {
        // D10: another assistant gets the key already sealed. No secret travels, so a model may ask it too.
        if (typeof body.connectionId !== 'string' || !isHarness(body.harness)) return json({ error: 'bad_request' }, 400)
        if (typeof hp.extend !== 'function') return json({ ok: false, code: 'engine-outdated', sentence: S('This version of the engine cannot add an assistant to a connection yet. Update agentistics.', 'Esta versão do motor ainda não adiciona um assistente a uma conexão. Atualize o agentistics.') }, 422)
        const r = await hp.extend({ connectionId: body.connectionId, harness: body.harness, origin })
        audit('harness-provider.change', { connection: body.connectionId, harness: body.harness, what: 'extend', ok: r.ok, ...(r.ok ? {} : { code: r.code }) })
        return answer(r, headers)
      }
      case '/protect': {
        if (typeof body.connectionId !== 'string') return json({ error: 'bad_request' }, 400)
        const r = await hp.protect(body.connectionId)
        audit('harness-provider.change', { connection: body.connectionId, what: 'protect', ok: r.ok })
        return answer(r, headers)
      }
      case '/oauth/start': {
        if (typeof body.providerId !== 'string' || typeof body.methodId !== 'string') return json({ error: 'bad_request' }, 400)
        const inputs: Record<string, string> = {}
        if (body.inputs && typeof body.inputs === 'object' && !Array.isArray(body.inputs)) for (const [k, v] of Object.entries(body.inputs as Record<string, unknown>)) if (typeof v === 'string') inputs[k] = v.slice(0, 2048)
        return answer(await hp.oauthStart({ providerId: body.providerId, methodId: body.methodId, inputs, origin }), headers)
      }
      case '/oauth/finish': {
        if (typeof body.flowId !== 'string' || (body.code !== undefined && typeof body.code !== 'string')) return json({ error: 'bad_request' }, 400)
        if (typeof body.code === 'string') secrets = [body.code]
        const r = await hp.oauthFinish({ flowId: body.flowId, origin, ...(typeof body.code === 'string' && body.code ? { code: body.code.slice(0, 4096) } : {}) })
        audit('harness-provider.connect', { method: 'oauth', ok: r.ok, ...(r.ok ? { connection: r.value.id } : { code: r.code }) })
        return answer(r, headers)
      }
      default: return json({ error: 'Not found' }, 404)
    }
  } catch (e) {
    // Never the engine's text to the client, and never a value in the log line.
    const ref = Math.random().toString(16).slice(2, 10)
    log(`[harness-providers ${ref}] ${scrubSecrets(e instanceof Error ? e.message : String(e), secrets)}`)
    return json({ ok: false, code: 'internal', ref, sentence: S('Something went wrong on this computer. Try again; if it repeats, restart agentistics.', 'Algo deu errado neste computador. Tente de novo; se repetir, reinicie o agentistics.') }, 500)
  }
}
