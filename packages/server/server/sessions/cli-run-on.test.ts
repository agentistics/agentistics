import { describe, expect, test, spyOn } from 'bun:test'
import { parseSessionArgs } from './cli-parse'
import { runOn, type RunOnPorts } from './cli-run-on'
import { RUN_INTENT_TEXT } from '../cloud/run-intent'

function rig(env: Record<string, string | undefined>, lang: 'pt' | 'en' = 'en') {
  const out: string[] = [], err: string[] = [], opened: string[] = [], requests: Record<string, unknown>[] = []
  const ports: RunOnPorts = {
    lang, cwd: '/home/owner/project', loginEnv: { platform: 'linux', env },
    enabled: async () => true, out: l => out.push(l), err: l => err.push(l), openBrowser: async link => { opened.push(link); return true },
    ask: async h => {
      requests.push(h)
      if (h.op === 'cloud-status') return { ok: true, connected: true, cloudUrl: 'https://cloud.example', machine: { id: 'origin' } }
      if (h.op === 'cloud-account') return { ok: true, computers: { computers: [{ id: 'target', name: 'laptop' }, { id: 'other', name: 'laptop-work' }] } }
      return { ok: true }
    },
  }
  return { ports, out, err, opened, requests }
}
describe('--on is always a browser intent, never a local start', () => {
  for (const lang of ['pt', 'en'] as const) for (const env of [{}, { DISPLAY: '' }, { DISPLAY: ':1', SSH_CONNECTION: 'ssh' }, { DISPLAY: ':1', CI: '1' }]) {
    test(`no display/SSH/CI prints the ${lang} hint and starts nothing`, async () => {
      const r = rig(env, lang)
      const cmd = parseSessionArgs(['claude', '--on', 'laptop'])
      expect(cmd.kind).toBe('run-on')
      if (cmd.kind !== 'run-on') throw new Error('parse failed')
      expect(await runOn(cmd, r.ports)).toBe(0)
      expect(r.out[0]).toBe(RUN_INTENT_TEXT[lang].hint)
      expect(r.out[1]).toContain('/app/rodar#i=')
      expect(r.opened).toEqual([])
      expect(r.err).toEqual([])
      const k = new URLSearchParams(new URL(r.out[1]!).hash.slice(1)).get('k')!
      expect(JSON.stringify(r.requests)).not.toContain(k)
    })
  }
  test('display opens once; ambiguity lists matches with exit 2 and no post', async () => {
    const r = rig({ DISPLAY: ':1' })
    expect(await runOn({ kind: 'run-on', harness: 'codex', machine: 'laptop' }, r.ports)).toBe(0)
    expect(r.opened).toEqual([r.out[1]!])
    const a = rig({ DISPLAY: ':1' })
    expect(await runOn({ kind: 'run-on', harness: 'codex', machine: 'lap' }, a.ports)).toBe(2)
    expect(a.err.join('\n')).toContain('laptop-work (other)')
    expect(a.requests.some(h => h.op === 'cloud-run-intent')).toBe(false)
    a.ports.enabled = async () => false
    expect(await runOn({ kind: 'run-on', harness: 'codex', machine: 'laptop' }, a.ports)).toBe(2)
    expect(a.err.at(-1)).toBe(RUN_INTENT_TEXT.en.unlinked)
  })
  test('the real CLI dispatch never resolves or spawns a backend for --on', async () => {
    const backend = await import('./index')
    const resolve = spyOn(backend, 'resolveBackend').mockImplementation(() => { throw new Error('local backend reached') })
    try {
      const { runSession } = await import('./cli-session')
      const r = rig({})
      expect(await runSession(['claude', '--on', 'laptop'], r.ports)).toBe(0)
      r.ports.ask = async () => { throw new Error('Cloud unavailable') }
      expect(await runSession(['claude', '--on', 'laptop'], r.ports)).toBe(2)
      expect(resolve).not.toHaveBeenCalled()
    } finally { resolve.mockRestore() }
  })
  for (const lang of ['pt', 'en'] as const) {
    test(`switch OFF refuses --on without network, link or browser (${lang})`, async () => {
      const r = rig({ DISPLAY: ':1' }, lang)
      r.ports.enabled = async () => false
      expect(await runOn({ kind: 'run-on', harness: 'claude', machine: 'laptop' }, r.ports)).toBe(2)
      expect(r.requests).toEqual([])
      expect(r.opened).toEqual([])
      expect(r.out).toEqual([])
      expect(r.err).toEqual([RUN_INTENT_TEXT[lang].unlinked])
    })
    test(`unconfigured endpoint refuses before directory or intent request (${lang})`, async () => {
      for (const cloudUrl of [undefined, '', 'not-a-url']) {
        const r = rig({ DISPLAY: ':1' }, lang)
        r.ports.ask = async h => { r.requests.push(h); return { ok: true, connected: true, cloudUrl } }
        expect(await runOn({ kind: 'run-on', harness: 'claude', machine: 'laptop' }, r.ports)).toBe(2)
        expect(r.requests).toEqual([{ op: 'cloud-status' }])
        expect(r.opened).toEqual([])
        expect(r.out).toEqual([])
        expect(r.err).toEqual([RUN_INTENT_TEXT[lang].unlinked])
      }
    })
  }
  test('link follows the existing client’s configured local Cloud endpoint', async () => {
    const r = rig({})
    const ask = r.ports.ask
    r.ports.ask = async h => h.op === 'cloud-status'
      ? { ok: true, connected: true, cloudUrl: 'http://127.0.0.1:48123', machine: { id: 'origin' } }
      : ask(h)
    expect(await runOn({ kind: 'run-on', harness: 'claude', machine: 'laptop' }, r.ports)).toBe(0)
    expect(new URL(r.out[1]!).origin).toBe('http://127.0.0.1:48123')
    expect(r.requests.filter(h => h.op === 'cloud-run-intent')).toHaveLength(1)
  })
  for (const lang of ['pt', 'en'] as const) for (const code of ['invalid_body', 'unknown_machine', 'intent_exists', 'too_many_intents', 'project_too_long'] as const) {
    test(`${code} prints only its plain ${lang} sentence and exits 2`, async () => {
      const r = rig({ DISPLAY: ':1' }, lang)
      const ask = r.ports.ask
      r.ports.ask = async h => h.op === 'cloud-run-intent' ? { ok: false, code, pc: 'must-not-print', k: 'must-not-print' } : ask(h)
      expect(await runOn({ kind: 'run-on', harness: 'codex', machine: 'laptop', ...(code === 'project_too_long' ? { cwd: 'a'.repeat(741) } : {}) }, r.ports)).toBe(2)
      expect(r.err).toEqual([RUN_INTENT_TEXT[lang][code]])
      expect(r.out).toEqual([])
      expect(r.opened).toEqual([])
    })
  }
  test('missing values, batch and local prompt/title flags cannot fall through to local spawn', () => {
    for (const args of [['claude', '--on'], ['claude', '--on=box'], ['batch', '--on', 'box'], ['claude', '--on', 'box', '-p', 'hello'], ['claude', '--on', 'box', '--name', 'x'], ['claude', '--on', '--cwd', '/tmp'], ['claude', '--on', 'box', '--mode', 'auto']]) expect(parseSessionArgs(args).kind).toBe('error')
    expect(parseSessionArgs(['hermes', '--on', 'box', '--mode', 'plan'])).toEqual({ kind: 'run-on', harness: 'hermes', machine: 'box', mode: 'plan' })
  })
})
