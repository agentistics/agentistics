/**
 * OPENCODE.PROVEDOR-COMO-CONTA r2: a DeepSeek connected in AGENTISTICS (HARNESS.CONFIG, sealed key, injected at
 * spawn) with NO entry in OpenCode's `auth.json`. It must be an account (with the models the session will run) and
 * its balance must resolve through the sealed key — against a MOCK DeepSeek — and the key must never be returned.
 * The engine is a fake shaped like engine-api `harnessProviders`; its `spawnEnv` answers the way the real one does
 * (`AGX_OC_<ID>_KEY` + `OPENCODE_CONFIG_CONTENT` naming it).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HpConnection } from '@agentistics/engine-api'
import { handleOpencodeRequest } from './opencode-web'
import { unionConnected } from '@agentistics/core'
import { opencodeProviderAccounts } from '../../mcp/harness-providers-tool'
import { connectionModels, sealedKeyOf, sealedOpencodeKeys, type OpencodeConnectionsEngine } from './opencode-connections'
import { balancesOf, resetBalanceCacheForTests } from './provider-balance'

const SEALED_KEY = 'sk-sealed-test-2222'
const AUTH_KEY = 'sk-auth-test-3333'

const conn = (over: Partial<HpConnection> = {}): HpConnection => ({
  id: 'deepseek', name: 'DeepSeek', harnessIds: { opencode: 'deepseek', hermes: 'deepseek' },
  useIn: { opencode: true, hermes: true }, storage: 'sealed', terminal: {}, methodId: 'api-key',
  fields: [{ key: 'key', set: true, last4: '2222' }],
  models: { opencode: { enabled: ['deepseek-chat', 'deepseek-reasoner'], default: null } },
  lastTest: null, protectable: false, ...over,
} as HpConnection)

function fakeEngine(conns: HpConnection[], opts: { locked?: boolean } = {}): OpencodeConnectionsEngine & { spawnCalls: number } {
  const e = {
    spawnCalls: 0,
    async connections() { return conns },
    async models(_h: 'opencode', pid: string) {
      return pid === 'deepseek'
        ? { ok: true as const, value: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' }, { id: 'deepseek-other', name: 'Other' }] }
        : { ok: true as const, value: [] }
    },
    async spawnEnv(_h: 'opencode', base: Readonly<Record<string, string>>) {
      e.spawnCalls++
      // A locked vault: the engine cannot open the key, so it names nothing for that provider.
      if (opts.locked) return { ...base }
      return {
        ...base,
        AGX_OC_DEEPSEEK_KEY: SEALED_KEY,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { deepseek: { options: { apiKey: '{env:AGX_OC_DEEPSEEK_KEY}' }, whitelist: ['deepseek-chat', 'deepseek-reasoner'] } } }),
      }
    },
  }
  return e
}

let dir: string
let server: ReturnType<typeof Bun.serve>
let seenAuth: string[] = []
const saved = { dir: process.env.OPENCODE_DIR, base: process.env.AGENTISTICS_DEEPSEEK_BASE_URL }

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'oc-conn-')) // NO auth.json in it
  server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    fetch: req => {
      seenAuth.push(req.headers.get('authorization') ?? '')
      return req.headers.get('authorization') === `Bearer ${SEALED_KEY}`
        ? Response.json({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '7.25', granted_balance: '0.00', topped_up_balance: '7.25' }] })
        : new Response('unauthorized', { status: 401 })
    },
  })
  process.env.OPENCODE_DIR = dir
  process.env.AGENTISTICS_DEEPSEEK_BASE_URL = `http://127.0.0.1:${server.port}`
})
beforeEach(() => { seenAuth = []; resetBalanceCacheForTests() })
afterAll(() => {
  server.stop(true)
  rmSync(dir, { recursive: true, force: true })
  if (saved.dir === undefined) delete process.env.OPENCODE_DIR; else process.env.OPENCODE_DIR = saved.dir
  if (saved.base === undefined) delete process.env.AGENTISTICS_DEEPSEEK_BASE_URL; else process.env.AGENTISTICS_DEEPSEEK_BASE_URL = saved.base
  resetBalanceCacheForTests()
})

describe('an agentistics-connected DeepSeek (no auth.json) is an OpenCode account', () => {
  test('GET /api/opencode/auth lists it under `agentistics` with the whitelisted models, never a key', async () => {
    const res = await handleOpencodeRequest(new Request('http://localhost/api/opencode/auth'), {}, { hp: fakeEngine([conn()]) })
    const text = await res.text()
    expect(text).not.toContain(SEALED_KEY)
    const body = JSON.parse(text) as { connected: unknown[]; agentistics: unknown[] }
    expect(body.connected).toEqual([])
    expect(body.agentistics).toEqual([{
      id: 'deepseek', label: 'DeepSeek', source: 'agentistics',
      models: [{ id: 'deepseek/deepseek-chat', label: 'DeepSeek Chat' }, { id: 'deepseek/deepseek-reasoner', label: 'DeepSeek Reasoner' }],
    }])
  })

  test('a connection not used in OpenCode, or with no engine, is not listed', async () => {
    const off = await (await handleOpencodeRequest(new Request('http://localhost/api/opencode/auth'), {}, { hp: fakeEngine([conn({ useIn: { hermes: true } })]) })).json() as { agentistics: unknown[] }
    expect(off.agentistics).toEqual([])
    const none = await (await handleOpencodeRequest(new Request('http://localhost/api/opencode/auth'))).json() as { agentistics: unknown[] }
    expect(none.agentistics).toEqual([])
  })

  test('with no whitelist the provider\'s whole catalogue is offered', () => {
    const models = connectionModels(conn({ models: { opencode: { enabled: null, default: null } } }), [{ id: 'a', name: 'A' }, { id: 'b', name: '' }])
    expect(models).toEqual([{ id: 'deepseek/a', label: 'A' }, { id: 'deepseek/b', label: 'b' }])
  })
})

describe('MCP parity: `what: opencode` answers from the two REST routes', () => {
  test('same providers, same balance, never a key', async () => {
    const hp = fakeEngine([conn()])
    const get = async (path: string) => await (await handleOpencodeRequest(new Request(`http://localhost${path}`), {}, { hp })).json()
    const auth = await get('/api/opencode/auth') as { installed: boolean; connected: { id: string; label: string }[]; agentistics: { id: string; label: string }[] }
    const balance = await get('/api/opencode/balance') as { balances: { provider: string; amounts: unknown[]; at: number; available?: boolean }[] }
    const tool = opencodeProviderAccounts(auth, balance) as { installed: boolean; providers: { id: string; label: string; balance: unknown }[] }
    expect(tool.installed).toBe(auth.installed)
    expect(tool.providers.map(p => ({ id: p.id, label: p.label }))).toEqual(unionConnected(auth.connected, auth.agentistics).map(p => ({ id: p.id, label: p.label })))
    const rest = balance.balances.find(b => b.provider === 'deepseek')!
    expect(tool.providers[0]!.balance).toEqual({ amounts: rest.amounts, at: rest.at, available: rest.available })
    expect(JSON.stringify(tool)).not.toContain(SEALED_KEY)
  })
  test('a field neither route promises never travels', () => {
    const out = opencodeProviderAccounts({ connected: [{ id: 'x', label: 'X', key: AUTH_KEY }] }, { balances: [{ provider: 'x', amounts: [{ currency: 'USD', total: 1, secret: AUTH_KEY }], at: 1, key: AUTH_KEY, error: 'unauthorized' }] })
    expect(JSON.stringify(out)).not.toContain(AUTH_KEY)
    expect(out).toMatchObject({ providers: [{ id: 'x', balance: { status: 'unauthorized' } }] })
  })
})

describe('the balance key: the sealed connection first, then auth.json', () => {
  test('the route resolves DeepSeek\'s balance through the sealed key (no auth.json) and never returns it', async () => {
    const res = await handleOpencodeRequest(new Request('http://localhost/api/opencode/balance?fresh=1'), {}, { hp: fakeEngine([conn()]) })
    const text = await res.text()
    expect(text).not.toContain(SEALED_KEY)
    const body = JSON.parse(text) as { balances: unknown[] }
    expect(body.balances).toEqual([expect.objectContaining({ provider: 'deepseek', available: true, amounts: [{ currency: 'USD', total: 7.25, granted: 0, toppedUp: 7.25 }] })])
    expect(seenAuth).toEqual([`Bearer ${SEALED_KEY}`])
  })

  test('the sealed key wins over an auth.json key for the same provider', async () => {
    const rows = await balancesOf({ deepseek: { type: 'api', key: AUTH_KEY } }, {}, new Map([['deepseek', SEALED_KEY]]))
    expect(rows[0]).toMatchObject({ provider: 'deepseek', amounts: [{ total: 7.25 }] })
    expect(seenAuth).toEqual([`Bearer ${SEALED_KEY}`])
  })

  test('a sealed key that cannot be opened (locked vault) is a sentence code, never a zero — and no request is made', async () => {
    const keys = await sealedOpencodeKeys(fakeEngine([conn()], { locked: true }), ['deepseek'])
    expect(keys.get('deepseek')).toBeNull()
    const rows = await balancesOf({}, {}, keys)
    expect(rows).toEqual([expect.objectContaining({ provider: 'deepseek', amounts: [], error: 'key_unavailable' })])
    expect(seenAuth).toEqual([])
  })

  test('a locked sealed key still falls back to an auth.json key', async () => {
    const rows = await balancesOf({ deepseek: { type: 'api', key: SEALED_KEY } }, {}, new Map([['deepseek', null]]))
    expect(rows[0]).toMatchObject({ amounts: [{ total: 7.25 }] })
    expect(rows[0]!.error).toBeUndefined()
  })

  test('the engine is not asked to open anything when no connection has a key for a balance provider', async () => {
    const e = fakeEngine([conn({ fields: [{ key: 'key', set: false }] })])
    expect((await sealedOpencodeKeys(e, ['deepseek'])).size).toBe(0)
    expect(e.spawnCalls).toBe(0)
  })

  test('sealedKeyOf reads only the variable the injected config names', () => {
    const env = { AGX_OC_DEEPSEEK_KEY: 'k1', OTHER: 'k2', OPENCODE_CONFIG_CONTENT: JSON.stringify({ provider: { deepseek: { options: { apiKey: '{env:AGX_OC_DEEPSEEK_KEY}' } } } }) }
    expect(sealedKeyOf(env, 'deepseek')).toBe('k1')
    expect(sealedKeyOf(env, 'openai')).toBeNull()
    expect(sealedKeyOf({ OPENCODE_CONFIG_CONTENT: 'not json' }, 'deepseek')).toBeNull()
    expect(sealedKeyOf({}, 'deepseek')).toBeNull()
  })
})
