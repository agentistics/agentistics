/**
 * OPENCODE.PROVEDOR-COMO-CONTA (saldo): DeepSeek's balance against a MOCK server with a FAKE key.
 * The real API is never called here.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { BALANCE_ADAPTERS, adapterFor, balanceBase, balancesOf, fetchBalance, parseDeepseekBalance, redactKey } from './provider-balance'

const FAKE_KEY = 'sk-test-fake-0000'
const REPLY = {
  is_available: true,
  balance_infos: [{ currency: 'USD', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' }],
}
let server: ReturnType<typeof Bun.serve>
let seenAuth: string | null = null
let mode: 'ok' | '401' | 'junk' | '500' = 'ok'
const env = () => ({ AGENTISTICS_DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.port}` })

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      seenAuth = req.headers.get('authorization')
      if (new URL(req.url).pathname !== '/user/balance') return new Response('nope', { status: 404 })
      if (mode === '401') return Response.json({ error: { message: `Authentication Fails, your key ${FAKE_KEY} is invalid` } }, { status: 401 })
      if (mode === '500') return new Response(`upstream failed for ${FAKE_KEY}`, { status: 500 })
      if (mode === 'junk') return new Response('not json')
      return Response.json(REPLY)
    },
  })
})
afterAll(() => { server.stop(true) })

const deepseek = adapterFor('deepseek')!

describe('provider balance — DeepSeek', () => {
  test('parses the documented reply (amounts arrive as strings)', () => {
    expect(parseDeepseekBalance(REPLY)).toEqual({
      available: true,
      amounts: [{ currency: 'USD', total: 110, granted: 10, toppedUp: 100 }],
    })
    expect(parseDeepseekBalance({ nope: 1 })).toBeNull()
    expect(parseDeepseekBalance({ balance_infos: [{ currency: 'usd!', total_balance: 'x' }] })).toEqual({ amounts: [] })
  })

  test('reads the balance from the provider with the stored key as Bearer — and returns no key', async () => {
    mode = 'ok'
    const b = await fetchBalance(deepseek, FAKE_KEY, 'DeepSeek', { env: env(), now: () => 42 })
    expect(seenAuth).toBe(`Bearer ${FAKE_KEY}`)
    expect(b).toEqual({ provider: 'deepseek', label: 'DeepSeek', available: true, amounts: [{ currency: 'USD', total: 110, granted: 10, toppedUp: 100 }], at: 42 })
    expect(JSON.stringify(b)).not.toContain(FAKE_KEY)
  })

  test('a refused key, a failed or garbled reply are CODES — the provider text (which may echo the key) never travels', async () => {
    for (const [m, code] of [['401', 'unauthorized'], ['500', 'unreachable'], ['junk', 'bad_reply']] as const) {
      mode = m
      const b = await fetchBalance(deepseek, FAKE_KEY, 'DeepSeek', { env: env() })
      expect(b.error).toBe(code)
      expect(b.amounts).toEqual([])
      expect(JSON.stringify(b)).not.toContain(FAKE_KEY)
    }
    const down = await fetchBalance(deepseek, FAKE_KEY, 'DeepSeek', { env: { AGENTISTICS_DEEPSEEK_BASE_URL: 'http://127.0.0.1:1' } })
    expect(down.error).toBe('unreachable')
    expect(await fetchBalance(deepseek, null, 'DeepSeek', { env: env() })).toMatchObject({ error: 'no_key', amounts: [] })
  })

  test('only connected providers WITH an adapter get a row; DeepSeek is named even when auth.json has only its id', async () => {
    mode = 'ok'
    const rows = await balancesOf({ deepseek: { type: 'api', key: FAKE_KEY }, 'opencode-go': { type: 'api', key: 'other-fake' } }, { env: env() })
    expect(rows.map(r => [r.provider, r.label, r.amounts[0]?.total])).toEqual([['deepseek', 'DeepSeek', 110]])
    expect(await balancesOf({}, { env: env() })).toEqual([])
  })

  test('the base URL override takes only http(s); the key is scrubbed from any kept text', () => {
    expect(balanceBase(deepseek, {})).toBe('https://api.deepseek.com')
    expect(balanceBase(deepseek, { AGENTISTICS_DEEPSEEK_BASE_URL: 'file:///etc/passwd' })).toBe('https://api.deepseek.com')
    expect(deepseek.url('https://api.deepseek.com/')).toBe('https://api.deepseek.com/user/balance')
    expect(redactKey(`bad key ${FAKE_KEY} here`, FAKE_KEY)).toBe('bad key [redacted] here')
    expect(BALANCE_ADAPTERS.map(a => a.provider)).toEqual(['deepseek'])
  })
})
