/**
 * `GET /api/opencode/balance` end to end: a FAKE DeepSeek key in a temp OpenCode data dir, a MOCK
 * DeepSeek server, and the reply checked to carry the amounts and never the key.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleOpencodeRequest } from './opencode-web'
import { resetBalanceCacheForTests } from './provider-balance'

const FAKE_KEY = 'sk-test-route-1111'
let dir: string
let server: ReturnType<typeof Bun.serve>
const saved = { dir: process.env.OPENCODE_DIR, base: process.env.AGENTISTICS_DEEPSEEK_BASE_URL }

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'oc-balance-'))
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ deepseek: { type: 'api', key: FAKE_KEY } }))
  server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    fetch: req => req.headers.get('authorization') === `Bearer ${FAKE_KEY}`
      ? Response.json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '42.50', granted_balance: '0.00', topped_up_balance: '42.50' }] })
      : new Response('unauthorized', { status: 401 }),
  })
  process.env.OPENCODE_DIR = dir
  process.env.AGENTISTICS_DEEPSEEK_BASE_URL = `http://127.0.0.1:${server.port}`
  resetBalanceCacheForTests()
})
afterAll(() => {
  server.stop(true)
  rmSync(dir, { recursive: true, force: true })
  if (saved.dir === undefined) delete process.env.OPENCODE_DIR; else process.env.OPENCODE_DIR = saved.dir
  if (saved.base === undefined) delete process.env.AGENTISTICS_DEEPSEEK_BASE_URL; else process.env.AGENTISTICS_DEEPSEEK_BASE_URL = saved.base
  resetBalanceCacheForTests()
})

test('the route answers DeepSeek\'s balance read with the key OpenCode stores, and never returns the key', async () => {
  const res = await handleOpencodeRequest(new Request('http://localhost/api/opencode/balance?fresh=1'))
  expect(res.status).toBe(200)
  const text = await res.text()
  expect(text).not.toContain(FAKE_KEY)
  const body = JSON.parse(text) as { balances: { provider: string; label: string; amounts: { currency: string; total: number }[] }[] }
  expect(body.balances).toHaveLength(1)
  expect(body.balances[0]).toMatchObject({ provider: 'deepseek', label: 'DeepSeek', available: true, amounts: [{ currency: 'CNY', total: 42.5, granted: 0, toppedUp: 42.5 }] })
  expect((await handleOpencodeRequest(new Request('http://localhost/api/opencode/balance', { method: 'POST' }))).status).toBe(405)
})
