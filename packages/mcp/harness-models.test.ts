import { expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { gitTestEnv } from '../core/src/gitTestEnv'
import { accountModelCatalog } from '../server/server/model-catalog'
import { __setFleetHostForTest, readNewOptions } from '../server/server/sessions/fleet-web'
import { createHarnessAccounts, __setHarnessAccountsForTest } from '../server/server/harness-accounts'
import { AGENTISTICS_DATA_DIR } from '../server/server/config'

test('MCP and new-session options read the same catalog', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-model-accounts-'))
  const store = createHarnessAccounts({ file: join(dir, 'accounts.json'), probe: async () => ({ key: 'default', label: 'test' }) })
  __setHarnessAccountsForTest(store)
  const root = join(dir, 'account')
  mkdirSync(root)
  writeFileSync(join(root, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'account-model', visibility: 'list' }] }))
  // TWO accounts, and the asked one is NOT the one the router picks: dropping `account` must show.
  const other = join(dir, 'other')
  mkdirSync(other)
  writeFileSync(join(other, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'router-model', visibility: 'list' }] }))
  await store.bind(other, { harness: 'codex', key: 'router-account', label: 'router' })
  await Bun.sleep(5)
  const account = (await store.bind(root, { harness: 'codex', key: 'test-account', label: 'test' })).account.id
  const asked: string[] = []
  __setFleetHostForTest('en', {
    startableHarnesses: async () => [{ id: 'codex', label: 'Codex', modelSuggestions: [], supportsModel: true, efforts: [] }],
    spawnSession: async () => ({}),
  } as never)
  const api = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const u = new URL(req.url)
    if (u.pathname === '/api/fleet/new') return Response.json(await readNewOptions('en', '', undefined, u.searchParams.get('account') ?? undefined, 'codex'))
    if (u.pathname === '/api/fleet/harness-models') {
      asked.push(u.search)
      return Response.json({ harness: 'codex', ...await accountModelCatalog('codex', u.searchParams.get('account') ?? undefined) })
    }
    return new Response('', { status: 404 })
  } })
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dir, 'agentistics-mcp.ts')], env: { ...gitTestEnv(), AGENTISTICS_API: `http://127.0.0.1:${api.port}` } as Record<string, string>, stderr: 'pipe' })
  const client = new Client({ name: 'catalog-test', version: '1.0' })
  try {
    await client.connect(transport)
    // No account means the router's pick for a NEW session, which is not the default root.
    const tool = (await client.listTools()).tools.find(t => t.name === 'agentistics_harness_models')!
    const accountDoc = (tool.inputSchema.properties as Record<string, { description: string }>).account!.description
    expect(accountDoc).toContain('the account the router would pick for a new session')
    expect(accountDoc).not.toContain('default root for')
    const result = await client.callTool({ name: 'agentistics_harness_models', arguments: { harness: 'codex', account } })
    expect(result.isError).not.toBe(true)
    const mcp = JSON.parse((result.content as Array<{ text: string }>)[0]!.text)
    expect(asked).toEqual([`?harness=codex&account=${account}`])
    expect(mcp.account).toBe(account)
    const options =await (await fetch(`http://127.0.0.1:${api.port}/api/fleet/new?account=${encodeURIComponent(account)}`)).json() as { harnesses: Array<{ id: string; models: unknown[]; modelsSource: string; modelsAccount: string | null }> }
    const row = options.harnesses.find(h => h.id === 'codex')!
    expect(mcp.models).toEqual(row.models)
    expect(mcp.models.map((m: { id: string }) => m.id)).toEqual(['account-model'])
    expect(mcp.source).toBe(row.modelsSource)
    expect(mcp.account).toBe(row.modelsAccount)
  } finally {
    await client.close().catch(() => {})
    api.stop(true)
    __setFleetHostForTest('en', null)
    __setHarnessAccountsForTest(createHarnessAccounts({ file: join(AGENTISTICS_DATA_DIR, 'accounts.json') }))
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)
