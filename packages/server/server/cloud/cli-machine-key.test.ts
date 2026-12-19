// CV.6-b S9 — the CLI half: `logout --forget` and `machine-key rotate|revert` parse, ask the right op, print closed
// sentences, and appear in the help ONLY once a Cloud URL is configured (the Cloud stays hidden until it launches).
import { describe, expect, test } from 'bun:test'
import { parseCloudArgs, runCloud, type CloudCliDeps } from '../cli-cloud'

async function run(args: string[], reply: unknown, env: Record<string, string> = { AGENTISTICS_CLOUD_URL: 'https://cloud.example.test' }) {
  const lines: string[] = []
  const asked: string[] = []
  const deps: CloudCliDeps = {
    env,
    prefs: async () => ({}),
    ask: async (req) => { asked.push(req.op); return reply as never },
    serviceDown: 'the service is not running',
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  }
  const code = await runCloud(args, deps)
  return { code, text: lines.join('\n'), asked }
}

describe('parse', () => {
  test('logout --forget, machine-key rotate and revert are their own commands; plain logout is untouched', () => {
    expect(parseCloudArgs(['logout', '--forget'])).toEqual({ kind: 'forget' })
    expect(parseCloudArgs(['machine-key', 'rotate'])).toEqual({ kind: 'machine-key', verb: 'rotate' })
    expect(parseCloudArgs(['machine-key', 'revert'])).toEqual({ kind: 'machine-key', verb: 'revert' })
    expect(parseCloudArgs(['logout'])).toMatchObject({ kind: 'logout' })
    expect(parseCloudArgs(['logout', '--local'])).toMatchObject({ kind: 'logout' })
    expect(parseCloudArgs(['machine-key']).kind).not.toBe('machine-key')
  })
})

describe('help: hidden until a Cloud URL is configured', () => {
  test('without a URL the help names none of the three', async () => {
    const r = await run(['--help'], null, {})
    expect(r.text).not.toContain('--forget')
    expect(r.text).not.toContain('machine-key')
  })
  test('with a URL the help lists them', async () => {
    const r = await run(['--help'], null)
    expect(r.text).toContain('logout --forget')
    expect(r.text).toContain('machine-key rotate')
    expect(r.text).toContain('machine-key revert')
  })
})

describe('the verbs', () => {
  test('forget asks cloud-forget, says the Cloud was not told, and is idempotent in words', async () => {
    const a = await run(['logout', '--forget'], { ok: true, forgotten: true })
    expect(a.asked).toEqual(['cloud-forget'])
    expect(a.code).toBe(0)
    expect(a.text).toContain('forgotten')
    expect(a.text).toContain('Cloud › Computers')
    const b = await run(['logout', '--forget'], { ok: true, forgotten: true, already: true })
    expect(b.text).toContain('Nothing of this computer')
  })
  test('rotate and revert ask their own ops', async () => {
    const a = await run(['machine-key', 'rotate'], { ok: true })
    expect(a.asked).toEqual(['cloud-mk-rotate'])
    expect(a.text).toContain('renewed')
    const b = await run(['machine-key', 'revert'], { ok: true })
    expect(b.asked).toEqual(['cloud-mk-revert'])
    expect(b.text).toContain('vault again')
  })
  test('a refusal prints its sentence and exits 1; a stopped service and an old service are said in words', async () => {
    const r = await run(['machine-key', 'rotate'], { ok: false, code: 'key-lost', sentence: 'The key is lost.' })
    expect(r.code).toBe(1)
    expect(r.text).toContain('The key is lost.')
    expect((await run(['machine-key', 'rotate'], null)).text).toContain('the service is not running')
    expect((await run(['logout', '--forget'], { ok: false, code: 'bad-request' })).text).toContain('agentop restart server')
  })
})
