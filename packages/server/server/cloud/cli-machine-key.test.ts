// CV.6-b S9 — the CLI half: `logout --forget` and `machine-key rotate|revert` parse, ask the right op, print closed
// sentences, and appear in the help ONLY once a Cloud URL is configured (the Cloud stays hidden until it launches).
import { describe, expect, test } from 'bun:test'
import { CLOUD_VERBS, CLOUD_HIDDEN_VERBS, parseCloudArgs, runCloud, type CloudCliDeps } from '../cli-cloud'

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
  test('without a URL every help spelling and usage error prints only a neutral line', async () => {
    for (const args of [['--help'], ['-h'], ['help'], ['login', '--help'], ['keys', '-h'], [], ['nope'], ['keys'], ['status', 'x']]) {
      const r = await run(args, null, {})
      expect(r.code).toBe(parseCloudArgs(args).kind === 'help' ? 0 : 2)
      expect(r.text).toBe('agentop cloud: not available on this machine.')
      for (const word of ['login', 'status', 'logout', 'keys', 'tunnel', 'viewers', 'backup', '--forget', 'machine-key']) {
        expect(r.text).not.toContain(word)
      }
      expect(r.asked).toEqual([])
    }
  })
  test('with a URL help and usage errors retain the entire public and hidden table', async () => {
    for (const args of [['--help'], ['nope']]) {
      const r = await run(args, null)
      expect(r.code).toBe(args[0] === '--help' ? 0 : 2)
      const lines = r.text.split('\n')
      const verbs = [...CLOUD_VERBS, ...CLOUD_HIDDEN_VERBS]
      const width = Math.max(...verbs.map((v) => v.usage.length))
      expect(lines).toEqual(['usage:', ...verbs.map((v) => `  agentop cloud ${v.usage.padEnd(width)}  ${v.summary}`)])
      expect(r.asked).toEqual([])
    }
  })
})

describe('the verbs', () => {
  test('logout --forget still dispatches after the configured URL is removed', async () => {
    const r = await run(['logout', '--forget'], { ok: true, forgotten: true }, {})
    expect(r.asked).toEqual(['cloud-forget'])
    expect(r.code).toBe(0)
    expect(r.text).toContain('forgotten')
  })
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
