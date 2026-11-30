// The CLI half of PV.4c: argument parsing and the conversation with the service, with the service stubbed.
import { describe, expect, test } from 'bun:test'
import { cliStrings } from '../cli-i18n'
import { confirmCloudDestination, parseBackupArgs, runRestoreCloud } from '../cli-backup'
import { parseCloudArgs, runCloud } from '../cli-cloud'
import type { CloudAsk } from './backup-destination'

describe('arguments', () => {
  test('--to cloud / --to disk / --confirm', () => {
    expect(parseBackupArgs(['--to', 'cloud'])).toMatchObject({ kind: 'run', to: 'cloud' })
    expect(parseBackupArgs(['--to', 'cloud', '--confirm'])).toMatchObject({ to: 'cloud', confirmCloud: true })
    expect(parseBackupArgs(['--to', 'disk'])).toMatchObject({ to: 'disk' })
    expect(parseBackupArgs(['--to', 'floppy']).kind).toBe('error')
    expect(parseBackupArgs([])).not.toHaveProperty('to')
  })
  test('cloud keys', () => {
    expect(parseCloudArgs(['keys', 'setup'])).toEqual({ kind: 'keys', verb: 'setup' })
    expect(parseCloudArgs(['keys', 'recover'])).toEqual({ kind: 'keys', verb: 'recover' })
    expect(parseCloudArgs(['keys', 'nope']).kind).toBe('error')
  })
})

describe('agentop cloud keys setup', () => {
  const words = Array.from({ length: 24 }, (_, i) => `word${i + 1}`)
  const run = async (typedFor: (p: number) => string) => {
    const calls: { op: string }[] = []
    const out: string[] = []
    const err: string[] = []
    const code = await runCloud(['keys', 'setup'], {
      prefs: async () => ({}), serviceDown: 'down', out: l => out.push(l), err: l => err.push(l),
      ask: async req => {
        calls.push(req)
        if (req.op === 'cloud-keys-setup-begin') return { ok: true, handle: 'h', words, positions: [2, 9, 17] }
        if (req.op === 'cloud-keys-setup-commit') {
          const typed = req.typed as string[]
          return [2, 9, 17].every((p, i) => typed[i] === words[p - 1]) ? { ok: true, fingerprint: 'ffff' } : { ok: false, code: 'wrong_words', sentence: 'Those are not the words at those positions.' }
        }
        return { ok: false, code: 'x', sentence: 'x' }
      },
      prompt: async q => typedFor(Number(/(\d+)$/.exec(q)![1])),
    })
    return { code, out, err, calls }
  }

  test('shows the words once with the warning, asks for three, then commits', async () => {
    const r = await run(p => words[p - 1]!)
    expect(r.code).toBe(0)
    const text = r.out.join('\n')
    expect(text).toContain('not even us')
    expect(text).toContain('word24')
    // Every word whole: a point-free `.map(clean)` once passed the index as the length limit (PV.9h B3).
    for (const w of words) expect(text).toMatch(new RegExp(`\\b${w}\\b`))
    expect(r.calls.map(c => c.op)).toEqual(['cloud-keys-setup-begin', 'cloud-keys-setup-commit'])
  })
  test('wrong words: asks again (up to three tries) and fails with the sentence', async () => {
    const r = await run(() => 'nope')
    expect(r.code).toBe(1)
    expect(r.calls.filter(c => c.op === 'cloud-keys-setup-commit')).toHaveLength(3)
    expect(r.err.join(' ')).toContain('not the words')
  })
})

describe('the confirmation', () => {
  test('says where, asks, then raises the vault step-up; declining sends nothing', async () => {
    const ops: string[] = []
    const ask: CloudAsk = async req => { ops.push(req.op); return req.op === 'cloud-keys-status' ? { ok: true, cloudUrl: 'https://cloud.test', workspaceId: 'w' } : { ok: true } }
    const lines: string[] = []
    expect(await confirmCloudDestination(l => lines.push(l), ask, async () => false)).toBe(false)
    expect(ops).toEqual(['cloud-keys-status'])
    expect(lines.join('\n')).toContain('https://cloud.test')
    ops.length = 0
    expect(await confirmCloudDestination(() => {}, ask, async () => true)).toBe(true)
    expect(ops).toEqual(['cloud-keys-status', 'cloud-backup-confirm'])
  })
})

describe('agentop restore cloud', () => {
  const s = cliStrings('en')
  const snap = (id: string, machineId: string, createdAt: string) => ({ id, machineId, createdAt, totalBytes: 10 })
  const stub = (listed: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const ops: string[] = []
    const ask: CloudAsk = async req => {
      ops.push(req.op)
      if (req.op === 'cloud-keys-status') return { ok: true, local: true, cloud: true, ...extra }
      if (req.op === 'cloud-backup-list') return { ok: true, machineId: 'm1', overQuota: false, recoverable: [], ...listed }
      return { ok: false, code: 'stop', sentence: 'stop here' }
    }
    return { ask, ops }
  }
  const quiet = async (argv: string[], deps: Parameters<typeof runRestoreCloud>[3]) => {
    const log: string[] = []
    const origErr = console.error
    const errs: string[] = []
    console.error = (...a: unknown[]) => { errs.push(a.join(' ')) }
    try { return { code: await runRestoreCloud(argv, l => log.push(l), s, deps), log, errs } } finally { console.error = origErr }
  }

  test('--list shows every machine, marks this one, and tells Free users what needs an upgrade', async () => {
    const { ask } = stub({ backups: [snap('ab-1', 'm1', '2026-11-28'), snap('ab-2', 'm2', '2026-11-27')], recoverable: [{ id: 'ab-3', createdAt: '2026-11-01', recoverableUntil: '2026-12-01' }] })
    const r = await quiet(['--list'], { ask })
    expect(r.code).toBe(0)
    const text = r.log.join('\n')
    expect(text).toContain('machine m1 (this one)')
    expect(text).toContain('machine m2')
    expect(text).toContain('only be recovered with an upgrade')
  })
  test('several machines and no --from: refuses to guess and names the flag', async () => {
    const { ask } = stub({ backups: [snap('ab-1', 'm1', '2026-11-28'), snap('ab-2', 'm2', '2026-11-27')] })
    const r = await quiet([], { ask })
    expect(r.code).toBe(1)
    expect(r.errs.join('\n')).toContain('--from m2')
  })
  test('only recoverable snapshots on Free: "upgrade to recover"', async () => {
    const { ask } = stub({ backups: [], recoverable: [{ id: 'ab-3', createdAt: 'x', recoverableUntil: 'y' }] })
    const r = await quiet([], { ask })
    expect(r.code).toBe(1)
    expect(r.errs.join(' ')).toContain('upgrade to recover')
  })
  test('declining the download downloads nothing', async () => {
    const { ask, ops } = stub({ backups: [snap('ab-1', 'm1', '2026-11-28')] })
    const r = await quiet([], { ask, yes: async () => false })
    expect(r.code).toBe(0)
    expect(ops).not.toContain('cloud-backup-download')
  })
  test('no key on this machine: asks for the words, never prints them, then goes on', async () => {
    const asked: Record<string, unknown>[] = []
    const ask: CloudAsk = async req => {
      asked.push(req)
      if (req.op === 'cloud-keys-status') return { ok: true, local: false, cloud: true }
      if (req.op === 'cloud-keys-recover') return { ok: true }
      if (req.op === 'cloud-backup-list') return { ok: true, machineId: 'm1', backups: [], recoverable: [], overQuota: false }
      return { ok: false, code: 'x', sentence: 'x' }
    }
    const r = await quiet([], { ask, words: async () => 'secret words here' })
    expect(asked.map(a => a.op)).toEqual(['cloud-keys-status', 'cloud-keys-recover', 'cloud-backup-list'])
    expect([...r.log, ...r.errs].join(' ')).not.toContain('secret words')
  })
})
