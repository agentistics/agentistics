import { describe, expect, it, setDefaultTimeout } from 'bun:test'

// Real board stores, file locks and fsync: each test is tens-to-hundreds of ms alone and several times that on a loaded machine. A bound well above the quiet cost keeps the 5 s default from judging the machine instead of the code; a real hang still fails.
setDefaultTimeout(30_000)
import type { EngineHarnessProviders, HpCatalog, HpConnection, HpConnectRequest, HpCustomRequest } from '@agentistics/engine-api'
import { LOGO_CACHE_MAX, LOGO_CACHE_MAX_BYTES, __resetLogoCache, cachedLogo, rememberLogo, handleHarnessProvidersRequest, looksLikeSvg, normalizeSecret, scrubSecrets, withLogos, type HpDeps } from './harness-providers-web'
import { LOGO_MISS_TTL_MS, rememberLogoMiss } from './logo-cache'
import { applyBaselineHeaders } from './response-policy'
import type { AuditInput } from './audit'
import { routeCapability } from './capability-guard'

const SECRET = 'sk-ant-TEST-a1b2c3d4e5f6g7h8i9j0'
const VAULT_SECRET = 'or-VAULT-zz99yy88xx77ww66vv55'

const conn = (over: Partial<HpConnection> = {}): HpConnection => ({
  id: 'anthropic', name: 'Anthropic', harnessIds: { opencode: 'anthropic', hermes: 'anthropic' }, useIn: { opencode: true, hermes: true },
  storage: 'sealed', terminal: {}, methodId: 'api', fields: [{ key: 'key', set: true, last4: 'j0j0' }], models: {}, lastTest: null, protectable: false, ...over,
})

function fakeEngine(calls: { connect: HpConnectRequest[]; custom: HpCustomRequest[] }, connectResult?: Awaited<ReturnType<EngineHarnessProviders['connect']>>): EngineHarnessProviders {
  const catalog: HpCatalog = { harness: 'opencode', source: 'snapshot', generatedAt: '2026-12-01T00:00:00Z', providers: [
    { id: 'anthropic', name: 'Anthropic', harness: 'opencode', sharedId: 'anthropic', env: ['ANTHROPIC_API_KEY'], family: 'anthropic', methods: [{ id: 'api', type: 'api', label: 'API key', fields: [{ key: 'key', kind: 'text', label: 'Key', secret: true }] }], modelCount: 20, models: [], popular: 1, connected: false },
  ] }
  return {
    harnesses: async () => [{ harness: 'opencode', available: true }, { harness: 'hermes', available: true }],
    catalog: async () => ({ ok: true, value: catalog }),
    models: async () => ({ ok: true, value: [{ id: 'm1', name: 'M1' }] }),
    connections: async () => [conn()],
    connect: async req => { calls.connect.push(req); return connectResult ?? { ok: true, value: conn() } },
    custom: async req => { calls.custom.push(req); return { ok: true, value: conn({ id: 'custom:x', custom: { baseUrl: req.baseUrl } }) } },
    discover: async () => ({ ok: true, value: { models: ['a'], test: { state: 'ok', at: 'x', sentence: { en: '', pt: '' } } } }),
    setModels: async () => ({ ok: true, value: conn() }),
    test: async () => ({ ok: true, value: { state: 'ok', at: 'x', sentence: { en: '', pt: '' } } }),
    remove: async () => ({ ok: true, value: { removed: true } }),
    protect: async () => ({ ok: true, value: conn() }),
    oauthStart: async () => ({ ok: true, value: { flowId: 'f', url: 'https://x', mode: 'code', instructions: '', expiresAt: 'x' } }),
    oauthFinish: async () => ({ ok: true, value: conn() }),
    spawnEnv: async (_h, base) => ({ ...base }),
  }
}

function setup(over: Partial<HpDeps> = {}, connectResult?: Parameters<typeof fakeEngine>[1]) {
  const calls = { connect: [] as HpConnectRequest[], custom: [] as HpCustomRequest[] }
  const audits: AuditInput[] = []
  const logs: string[] = []
  const deps: HpDeps = {
    hp: fakeEngine(calls, connectResult),
    verifySession: async (id, token) => (id === 'sess1' && token === 'good' ? 'sess1' : null),
    resolveRef: async (sid, ref) => (sid === 'sess1' && ref === 'vault://openrouter' ? { ok: true, value: VAULT_SECRET } : { ok: false, code: 'not-granted' }),
    audit: a => { audits.push(a) },
    ip: '127.0.0.1',
    log: l => { logs.push(l) },
    adoptPath: () => {},
    ...over,
  }
  const call = (path: string, body?: unknown) => handleHarnessProvidersRequest(new Request(`http://localhost/api/harness-providers${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), deps)
  return { calls, audits, logs, call, deps }
}

describe('/api/harness-providers — routes', () => {
  it('refuses terminal access requested by an assistant before resolving the vault or calling the engine', async () => {
    let resolves = 0
    const { call, calls, audits, deps } = setup({ resolveRef: async () => { resolves++; return { ok: true, value: VAULT_SECRET } } })
    let removals = 0
    deps.hp!.remove = async () => { removals++; return { ok: true, value: { removed: true } } }
    for (const [path, body] of [
      ['/connect', { providerId: 'openrouter', harness: 'opencode', methodId: 'api', fields: { key: 'vault://openrouter' } }],
      ['/custom', { name: 'LiteLLM', baseUrl: 'https://llm.x/v1', key: 'vault://openrouter' }],
      ['/remove', { connectionId: 'a' }],
    ] as const) {
      const r = await call(path, { ...body, terminal: true, session: { id: 'sess1', token: 'good' } })
      expect(r.status).toBe(422)
      expect((await r.json()).sentence.pt).toBe('Só uma pessoa pode ligar o uso fora do agentistics')
    }
    expect(resolves).toBe(0)
    expect(calls.connect).toEqual([])
    expect(calls.custom).toEqual([])
    expect(removals).toBe(0)
    expect(audits).toEqual([])
  })

  it('extend: forwards the connection and assistant (a model may ask), audits it, and says so when the engine has none', async () => {
    const asked: unknown[] = []
    const { call, audits, deps } = setup()
    deps.hp!.extend = async req => { asked.push(req); return { ok: true, value: conn() } }
    expect((await call('/extend', { connectionId: 'anthropic', harness: 'hermes' })).status).toBe(200)
    expect((await call('/extend', { connectionId: 'anthropic', harness: 'hermes', session: { id: 'sess1', token: 'good' } })).status).toBe(200)
    expect(asked).toEqual([{ connectionId: 'anthropic', harness: 'hermes', origin: 'ui' }, { connectionId: 'anthropic', harness: 'hermes', origin: 'mcp' }])
    expect(audits[0]!.meta).toMatchObject({ what: 'extend', connection: 'anthropic', harness: 'hermes', ok: true })
    expect((await call('/extend', { connectionId: 'anthropic', harness: 'codex' })).status).toBe(400)
    delete deps.hp!.extend
    const old = await call('/extend', { connectionId: 'anthropic', harness: 'hermes' })
    expect(old.status).toBe(422)
    expect((await old.json()).code).toBe('engine-outdated')
  })

  it('allows a person to request terminal access', async () => {
    const { call, calls } = setup()
    expect((await call('/connect', { providerId: 'anthropic', harness: 'opencode', methodId: 'api', fields: { key: { value: SECRET } }, terminal: true })).status).toBe(200)
    expect((await call('/custom', { name: 'Proxy', baseUrl: 'https://llm.x/v1', key: { value: SECRET }, terminal: true })).status).toBe(200)
    expect(calls.connect[0]!.terminal).toBe(true)
    expect(calls.custom[0]!.terminal).toBe(true)
  })
  it('r4 refuses key-shaped free text from MCP before engine, vault resolution and audit', async () => {
    const { call, calls, audits } = setup()
    for (const over of [{ name: SECRET }, { models: [SECRET] }, { id: SECRET }]) {
      const r = await call('/custom', { name: 'Proxy', baseUrl: 'https://l/v1', origin: 'mcp', ...over })
      expect(r.status).toBe(422)
      expect(await r.text()).not.toContain(SECRET)
    }
    for (const over of [{ default: SECRET }, { enabled: [SECRET] }]) {
      const r = await call('/set-models', { connectionId: 'a', harness: 'opencode', enabled: null, default: null, origin: 'mcp', ...over })
      expect(r.status).toBe(422)
      expect(await r.text()).not.toContain(SECRET)
    }
    expect(calls.custom).toEqual([])
    expect(audits).toEqual([])
  })
  it('r4 test/remove/models audit mcp origin without session proof', async () => {
    const { call, audits } = setup()
    for (const path of ['/test', '/remove', '/set-models']) {
      expect((await call(path, { connectionId: 'a', harness: 'opencode', enabled: null, default: null, origin: 'mcp' })).status).toBe(200)
    }
    expect(audits).toHaveLength(3)
    for (const a of audits) { expect(a.actorId).toBe('mcp'); expect(a.meta?.origin).toBe('mcp') }
  })
  it('r4 accepts real model ids from MCP', async () => {
    const { call } = setup()
    for (const model of ['anthropic/claude-sonnet-4.6', 'accounts/fireworks/models/qwen3-235b-a22b', 'meta-llama/llama-3.3-70b-instruct:free']) {
      expect((await call('/set-models', { connectionId: 'a', harness: 'opencode', enabled: [model], default: model, origin: 'mcp' })).status).toBe(200)
    }
  })
  it('r5 the host refuses credentials embedded in innocent names before audit or engine calls', async () => {
    const { call, calls, audits } = setup()
    for (const name of ['prod sk-proj-Ab1-abcdefgh1234567890 endpoint', 'prod AKIA1234567890ABCDEF endpoint', 'prod 550e8400-e29b-41d4-a716-446655440000 endpoint']) {
      const r = await call('/custom', { name, baseUrl: 'http://localhost:4000', origin: 'mcp' })
      expect(r.status).toBe(422)
      expect(await r.text()).not.toContain(name)
    }
    expect(calls.custom).toEqual([])
    expect(audits).toEqual([])
  })
  it('is a localShell prefix', () => {
    expect(routeCapability('/api/harness-providers')).toBe('localShell')
    expect(routeCapability('/api/harness-providers/connect')).toBe('localShell')
    expect(routeCapability('/api/harness-providers/logo/anthropic')).toBe('localShell')
  })

  it('with no engine answers engine:false (the screen falls back to the OpenCode key form)', async () => {
    const { call } = setup({ hp: null })
    expect(await (await call('')).json()).toEqual({ engine: false, harnesses: [] })
    const r = await call('/connections')
    expect(r.status).toBe(404)
    expect((await r.json()).code).toBe('engine-absent')
  })

  it('fills same-origin logos into the catalog', async () => {
    const { call } = setup()
    const body = await (await call('/catalog?harness=opencode')).json()
    expect(body.value.providers[0].logo).toBe('/api/harness-providers/logo/anthropic')
    expect((await call('/catalog?harness=nope')).status).toBe(400)
  })

  it('a value from the screen goes to the engine as ui, and is in no reply, audit or log', async () => {
    const { call, calls, audits, logs } = setup()
    const r = await call('/connect', { providerId: 'anthropic', harness: 'opencode', methodId: 'api', fields: { key: { value: SECRET } } })
    const text = await r.text()
    expect(r.status).toBe(200)
    expect(calls.connect[0]!.origin).toBe('ui')
    expect(calls.connect[0]!.fields.key).toEqual({ value: SECRET })
    expect(text).not.toContain(SECRET)
    expect(JSON.stringify(audits)).not.toContain(SECRET)
    expect(audits[0]!.action).toBe('config.update')
    expect(audits[0]!.meta).toMatchObject({ area: 'harness-providers', op: 'harness-provider.connect', via: 'value', origin: 'ui' })
    expect(logs.join('\n')).not.toContain(SECRET)
  })

  it('a raw key from an assistant (session proof) is refused before the engine', async () => {
    const { call, calls } = setup()
    const r = await call('/connect', { providerId: 'anthropic', harness: 'opencode', methodId: 'api', fields: { key: { value: SECRET } }, session: { id: 'sess1', token: 'good' } })
    expect(r.status).toBe(422)
    const body = await r.json()
    expect(body.code).toBe('raw-secret-from-mcp')
    expect(JSON.stringify(body)).not.toContain(SECRET)
    expect(calls.connect).toHaveLength(0)
  })

  it('a raw key with origin mcp but no proof is refused too', async () => {
    const { call, calls } = setup()
    // a bare string in a field the catalogue marks secret is a key too
    const r = await call('/connect', { providerId: 'anthropic', harness: 'opencode', methodId: 'api', fields: { key: SECRET }, origin: 'mcp' })
    expect(r.status).toBe(422)
    expect((await r.json()).code).toBe('raw-secret-from-mcp')
    // and an unknown provider/method from an assistant takes no plain strings at all
    const r1 = await call('/connect', { providerId: 'ghost', harness: 'opencode', methodId: 'api', fields: { region: 'eu' }, origin: 'mcp' })
    expect(r1.status).toBe(422)
    expect(calls.connect).toHaveLength(0)
    const r2 = await call('/connect', { providerId: 'anthropic', harness: 'opencode', methodId: 'api', fields: { key: { value: SECRET } }, origin: 'mcp' })
    expect(r2.status).toBe(422)
    expect((await r2.json()).code).toBe('raw-secret-from-mcp')
  })

  it('resolves vault:// through the session grant BEFORE the engine, and forwards it as a host-vouched value', async () => {
    const { call, calls, audits } = setup()
    const r = await call('/connect', { providerId: 'openrouter', harness: 'opencode', methodId: 'api', fields: { key: 'vault://openrouter' }, session: { id: 'sess1', token: 'good' } })
    expect(r.status).toBe(200)
    expect(calls.connect[0]!.fields.key).toEqual({ value: VAULT_SECRET })
    expect(calls.connect[0]!.origin).toBe('cli')
    expect(await r.text()).not.toContain(VAULT_SECRET)
    expect(JSON.stringify(audits)).not.toContain(VAULT_SECRET)
    expect(audits[0]!.meta).toMatchObject({ via: 'vault', origin: 'mcp' })
    expect(audits[0]!.actorId).toBe('session:sess1')
  })

  it('refuses a vault reference the session was not granted, or one with no proven session', async () => {
    const { call, calls } = setup()
    const r1 = await call('/connect', { providerId: 'x', harness: 'opencode', methodId: 'api', fields: { key: 'vault://other' }, session: { id: 'sess1', token: 'good' } })
    expect(r1.status).toBe(422)
    expect((await r1.json()).code).toBe('vault-not-granted')
    const r2 = await call('/connect', { providerId: 'x', harness: 'opencode', methodId: 'api', fields: { key: 'vault://openrouter' }, session: { id: 'sess1', token: 'forged' } })
    expect(r2.status).toBe(422)
    expect((await r2.json()).code).toBe('vault-needs-session')
    const r3 = await call('/connect', { providerId: 'x', harness: 'opencode', methodId: 'api', fields: { key: { vaultRef: 'vault://../../etc' } } })
    expect(r3.status).toBe(422)
    expect((await r3.json()).code).toBe('bad-vault-ref')
    expect(calls.connect).toHaveLength(0)
  })

  it('custom and discover resolve the key the same way', async () => {
    const { call, calls } = setup()
    const r = await call('/custom', { name: 'LiteLLM', baseUrl: 'https://llm.x/v1', key: 'vault://openrouter', session: { id: 'sess1', token: 'good' } })
    expect(r.status).toBe(200)
    expect(calls.custom[0]!.key).toEqual({ value: VAULT_SECRET })
    const raw = await call('/custom', { name: 'L', baseUrl: 'https://l/v1', key: { value: SECRET }, session: { id: 'sess1', token: 'good' } })
    expect(raw.status).toBe(422)
    const d = await call('/discover', { baseUrl: 'https://l/v1', key: { value: SECRET }, session: { id: 'sess1', token: 'good' } })
    expect(d.status).toBe(422)
  })

  it('an engine refusal is 422 with code and sentence only', async () => {
    const { call } = setup({}, { ok: false, code: 'test-refused', sentence: { en: 'refused', pt: 'recusada' } })
    const r = await call('/connect', { providerId: 'anthropic', harness: 'opencode', methodId: 'api', fields: { key: { value: SECRET } } })
    expect(r.status).toBe(422)
    expect(await r.json()).toEqual({ ok: false, code: 'test-refused', sentence: { en: 'refused', pt: 'recusada' } })
  })

  it('an engine crash never returns its text, and the log line has the value scrubbed', async () => {
    const { call, logs, deps } = setup()
    deps.hp!.connect = async () => { throw new Error(`boom with ${SECRET} inside`) }
    const r = await call('/connect', { providerId: 'a', harness: 'opencode', methodId: 'api', fields: { key: { value: SECRET } } })
    expect(r.status).toBe(500)
    const text = await r.text()
    expect(text).not.toContain('boom')
    expect(text).not.toContain(SECRET)
    expect(logs.join('\n')).toContain('***')
    expect(logs.join('\n')).not.toContain(SECRET)
  })

  it('rejects a non-JSON post and an unknown verb', async () => {
    const { deps } = setup()
    const r = await handleHarnessProvidersRequest(new Request('http://localhost/api/harness-providers/connect', { method: 'POST', body: 'x' }), deps)
    expect(r.status).toBe(415)
    const { call } = setup()
    expect((await call('/nope', {})).status).toBe(404)
  })

  it('serves a logo as a sandboxed SVG, caches it IN MEMORY (no file), and refuses a non-SVG answer', async () => {
    __resetLogoCache()
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
    let fetched = 0
    const { deps } = setup({ fetchLogo: async id => { fetched++; return id === 'good' ? svg : new TextEncoder().encode('<html>nope</html>') } })
    const r = await handleHarnessProvidersRequest(new Request('http://localhost/api/harness-providers/logo/good'), deps)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('image/svg+xml')
    expect(r.headers.get('content-security-policy')).toContain('sandbox')
    expect(new TextDecoder().decode(cachedLogo('good'))).toContain('<svg')
    expect((await handleHarnessProvidersRequest(new Request('http://localhost/api/harness-providers/logo/good'), deps)).status).toBe(200)
    expect(fetched).toBe(1) // the second answer came from the cache
    expect((await handleHarnessProvidersRequest(new Request('http://localhost/api/harness-providers/logo/bad'), deps)).status).toBe(404)
    expect((await handleHarnessProvidersRequest(new Request('http://localhost/api/harness-providers/logo/..%2Fetc'), deps)).status).toBe(404)
  })

  it('caches fresh and known-missing 404s in the browser for only their remaining TTL', async () => {
    __resetLogoCache()
    let fetched = 0
    const { deps } = setup({ fetchLogo: async () => { fetched++; return null } })
    const request = async (id: string) => {
      const pathname = `/api/harness-providers/logo/${id}`
      const res = await handleHarnessProvidersRequest(new Request(`http://localhost${pathname}`), deps)
      return applyBaselineHeaders(res, { tls: false, dev: false, isApi: true, pathname, method: 'GET' })
    }
    const fresh = await request('missing')
    expect(fresh.status).toBe(404)
    expect(fresh.headers.get('Cache-Control')).toBe(`public, max-age=${LOGO_MISS_TTL_MS / 1000}`)
    rememberLogoMiss('missing', Date.now() - LOGO_MISS_TTL_MS + 120_000)
    const hit = await request('MISSING')
    expect(hit.status).toBe(404)
    const seconds = Number(hit.headers.get('Cache-Control')?.match(/^public, max-age=(\d+)$/)?.[1])
    expect(seconds).toBeGreaterThanOrEqual(119)
    expect(seconds).toBeLessThanOrEqual(120)
    expect(fetched).toBe(1)
    rememberLogoMiss('missing', Date.now() - LOGO_MISS_TTL_MS)
    expect((await request('missing')).status).toBe(404)
    expect(fetched).toBe(2)
    __resetLogoCache()
  })
  it('the in-memory logo cache is bounded by count and bytes (oldest dropped)', () => {
    __resetLogoCache()
    for (let i = 0; i < LOGO_CACHE_MAX + 5; i++) rememberLogo(`p${i}`, new Uint8Array(10))
    expect(cachedLogo('p0')).toBeUndefined()
    expect(cachedLogo(`p${LOGO_CACHE_MAX + 4}`)).toBeDefined()
    __resetLogoCache()
    const big = new Uint8Array(Math.ceil(LOGO_CACHE_MAX_BYTES / 2) + 1)
    rememberLogo('a', big); rememberLogo('b', big)
    expect(cachedLogo('a')).toBeUndefined()
    expect(cachedLogo('b')).toBeDefined()
    __resetLogoCache()
  })
})

describe('pure helpers', () => {
  it('normalizeSecret turns a vault:// string into a reference and keeps plain text', () => {
    expect(normalizeSecret('vault://a')).toEqual({ vaultRef: 'vault://a' })
    expect(normalizeSecret('eastus')).toBe('eastus')
    expect(normalizeSecret({ value: 'x' })).toEqual({ value: 'x' })
    expect(normalizeSecret(3)).toBeUndefined()
  })
  it('scrubSecrets replaces every occurrence', () => {
    expect(scrubSecrets('a SECRETX b SECRETX', ['SECRETX'])).toBe('a *** b ***')
  })
  it('looksLikeSvg', () => {
    expect(looksLikeSvg(new TextEncoder().encode('  <svg/>'))).toBe(true)
    expect(looksLikeSvg(new TextEncoder().encode('<?xml version="1.0"?><svg/>'))).toBe(true)
    expect(looksLikeSvg(new TextEncoder().encode('<html>'))).toBe(false)
  })
  it('withLogos keeps a custom provider on its monogram', () => {
    const c = withLogos({ harness: 'opencode', source: 'serve', generatedAt: '', providers: [{ id: 'custom:x', name: 'X', harness: 'opencode', sharedId: 'custom:x', env: [], family: 'other', methods: [], modelCount: 0, models: [], popular: null, connected: true }] })
    expect(c.providers[0]!.logo).toBeUndefined()
  })
})
