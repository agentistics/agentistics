import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CATALOG, cliTelemetryEvent, TUI_SCREEN_FEATURES, FEATURE_BY_KEY, type Feature } from '@agentistics/core'
import { ACTION_RULES, actionFor, installActionObserver, THROTTLE_MS } from './usageActions'
import { USAGE_ROUTES } from './usageTelemetry'

const PKGS = join(import.meta.dir, '..', '..', '..')
const read = (p: string) => readFileSync(join(PKGS, p), 'utf8')
function sources(dir: string): string[] {
  return readdirSync(join(PKGS, dir), { withFileTypes: true }).flatMap(e => e.isDirectory() ? sources(`${dir}/${e.name}`)
    : /\.tsx?$/.test(e.name) && !/\.(test|testing)\./.test(e.name) ? [read(`${dir}/${e.name}`)] : [])
}

/** Every feature some code path actually counts, read from the sources that count it. */
function instrumented(): Set<string> {
  const out = new Set<string>()
  for (const name of Object.values(USAGE_ROUTES)) if (name) out.add(name)
  for (const src of sources('web/src')) for (const m of src.matchAll(/trackWeb\('([a-z_.]+)'/g)) out.add(m[1]!)
  const table = read('web/src/lib/usageActions.ts')
  for (const m of table.matchAll(/'(web\.acao\.[a-z_.]+)'/g)) out.add(m[1]!)
  for (const m of read('vscode/src/extension.ts').matchAll(/'(vscode\.cmd\.[a-z_]+)'/g)) out.add(m[1]!)
  for (const name of Object.values(TUI_SCREEN_FEATURES)) out.add(name!)
  for (const f of CATALOG) {
    if (f.key.startsWith('cli.verbo.')) {
      const verb = f.key.slice('cli.verbo.'.length).replaceAll('_', '-')
      // `run` leaves before the tracking line and `server` is a service, not a person (bin/cli.ts).
      if (!['run', 'server', 'check-update'].includes(verb) && cliTelemetryEvent(verb, true)?.name === f.key) out.add(f.key)
    }
  }
  const mcp = read('mcp/agentistics-mcp.ts')
  // `agentistics_x_*` are served by the engine and counted by the same CallTool handler.
  for (const f of CATALOG) if (f.key.startsWith('mcp.tool.')) {
    const tool = f.key.slice('mcp.tool.'.length)
    if (mcp.includes(`name: "${tool}"`) || mcp.includes(`name: '${tool}'`) || tool.startsWith('agentistics_x_')) out.add(f.key)
  }
  return out
}

test('a feature is either counted by some code path or declared not measured, never silently zero', () => {
  const counted = instrumented()
  const silent = (CATALOG as readonly Feature[]).filter(f => f.measured !== false && !counted.has(f.key)).map(f => f.key)
  expect(silent).toEqual([])
  const lying = (CATALOG as readonly Feature[]).filter(f => f.measured === false && counted.has(f.key)).map(f => f.key)
  expect(lying).toEqual([])
})

test('every name the action table can produce is in the closed catalogue and is a web feature', () => {
  for (const m of read('web/src/lib/usageActions.ts').matchAll(/'(web\.[a-z_.]+)'/g)) expect(FEATURE_BY_KEY.has(m[1] as never), m[1]).toBe(true)
  expect(ACTION_RULES.length).toBeGreaterThan(10)
})

test('requests map to actions; ids, paths and bodies only pick a catalogue name', () => {
  const act = (action: string) => actionFor('POST', '/api/fleet/act?lang=pt', JSON.stringify({ id: 'private-id', action, text: 'secret' }))?.name
  expect(act('prompt')).toBe('web.acao.chat.enviar')
  expect(act('kill')).toBe('web.acao.sessao.encerrar')
  expect(act('structured')).toBeUndefined()
  expect(actionFor('POST', '/api/tasks/t-1', '{"status":"done"}')?.name).toBe('web.acao.tarefa.mover_status')
  expect(actionFor('POST', '/api/tasks/t-1', '{"title":"x"}')).toBeUndefined()
  expect(actionFor('POST', '/api/tasks/statuses', '{"label":"a"}')).toBeUndefined()
  expect(actionFor('POST', '/api/tasks/t-1/comments', '{"id":"c","body":"edited"}')).toBeUndefined()
  expect(actionFor('PUT', '/api/user-prefs', '{"theme":"dark"}')?.name).toBe('web.acao.config.tema')
  expect(actionFor('PUT', '/api/user-prefs', '{"theme":"dark","currency":"BRL"}')).toBeUndefined()
  expect(actionFor('GET', '/api/fleet/tree?id=s', undefined)).toBeUndefined()
  expect(actionFor('POST', 'https://elsewhere.example/api/fleet/new', '{}')).toBeUndefined()
})

test('the observer counts an answered request once, skips refusals, and throttles reads', async () => {
  const calls: { url: string; body: string }[] = []
  let status = 200
  const target = { fetch: (async (url: unknown, init?: RequestInit) => { calls.push({ url: String(url), body: String(init?.body ?? '') }); return Response.json({}, { status: url === '/api/preferences' ? 200 : status }) }) as typeof fetch }
  let now = 0
  const undo = installActionObserver(target, () => now)
  const tracked = () => calls.filter(c => c.url === '/api/telemetry/track').map(c => JSON.parse(c.body).events[0].name)
  // A count reads the preference before it posts, so it lands a few microtasks after the request.
  const request = async (...args: Parameters<typeof fetch>) => { await target.fetch(...args); await Bun.sleep(5) }
  await request('/api/fleet/new', { method: 'POST', body: '{"cwd":"/home/private"}' })
  expect(tracked()).toEqual(['web.acao.sessao.criar'])
  expect(calls.filter(c => c.url === '/api/telemetry/track')[0]!.body).not.toContain('private')
  status = 500; await request('/api/fleet/new', { method: 'POST' }); expect(tracked()).toHaveLength(1)
  status = 200
  await request('/api/fleet/tree/file?path=a'); await request('/api/fleet/tree/file?path=b')
  expect(tracked()).toHaveLength(2)
  now = THROTTLE_MS; await request('/api/fleet/tree/file?path=c'); expect(tracked()).toHaveLength(3)
  undo(); await request('/api/fleet/new', { method: 'POST' }); expect(tracked()).toHaveLength(3)
})
