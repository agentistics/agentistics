import { describe, expect, test } from 'bun:test'
import { currentTrace, markOn, newTrace, provisionMark, provisionNote, stepDurations, traceLine, withProvisionTrace } from './provision-trace'
import { whyNotStructured } from './structured-route'
import { LAUNCH_SETTLE_MS, SETTLE_MS, settleWindowMs } from './spawn-outcome'

describe('provision trace', () => {
  test('marks carry milliseconds since the request; durations are the gaps', () => {
    const t = newTrace(1000, { harness: 'claude', origin: 'web' })
    markOn(t, 'account', 1040)
    markOn(t, 'spawn', 1100)
    markOn(t, 'settled', 6100)
    expect(t.marks.map(m => [m.step, m.ms])).toEqual([['request', 0], ['account', 40], ['spawn', 100], ['settled', 5100]])
    expect(stepDurations(t)).toEqual([{ step: 'account', ms: 40 }, { step: 'spawn', ms: 60 }, { step: 'settled', ms: 5000 }])
    const line = traceLine(t)
    expect(line.startsWith('[provision] ')).toBe(true)
    expect(JSON.parse(line.slice('[provision] '.length)).totalMs).toBe(5100)
  })

  test('a mark outside a trace is a no-op; inside, every awaited layer lands on the same trace', async () => {
    provisionMark('spawn')
    expect(currentTrace()).toBeUndefined()
    const lines: string[] = []
    const out = await withProvisionTrace({ origin: 'web' }, async () => {
      await Promise.resolve()
      provisionMark('account')
      await new Promise(r => setTimeout(r, 1))
      provisionNote({ id: 'm-1', route: 'tmux', fallbackReason: 'refused: login needed' })
      provisionMark('route', 'tmux')
      return { ok: false }
    }, v => v.ok, l => lines.push(l))
    expect(out).toEqual({ ok: false })
    expect(lines.length).toBe(1)
    const t = JSON.parse(lines[0]!.slice('[provision] '.length))
    expect(t.marks.map((m: { step: string }) => m.step)).toEqual(['request', 'account', 'route', 'done'])
    expect(t).toMatchObject({ id: 'm-1', route: 'tmux', fallbackReason: 'refused: login needed', ok: false })
    expect(currentTrace()).toBeUndefined()
  })

  test('a thrown spawn is still logged, as not ok', async () => {
    const lines: string[] = []
    await expect(withProvisionTrace({}, async () => { throw new Error('boom') }, () => true, l => lines.push(l))).rejects.toThrow('boom')
    expect(JSON.parse(lines[0]!.slice('[provision] '.length)).ok).toBe(false)
  })
})

describe('why a spawn did not run structured', () => {
  const base = { flagOn: true, origin: 'web' as const, harness: 'claude' as const, engineLoaded: true, driver: 'claude-stream-json' as const }
  test('each road has its own reason', () => {
    expect(whyNotStructured(base)).toBeNull()
    expect(whyNotStructured({ ...base, origin: 'terminal' })).toBeNull()
    expect(whyNotStructured({ ...base, flagOn: false })).toBe('flag-off')
    expect(whyNotStructured({ ...base, engineLoaded: false, engineAbsent: 'load-failed' })).toBe('no-engine')
    expect(whyNotStructured({ ...base, engineLoaded: false, engineAbsent: 'api-mismatch' })).toBe('no-engine')
    expect(whyNotStructured({ ...base, engineLoaded: false, engineAbsent: 'community-build' })).toBe('engine-absent')
    expect(whyNotStructured({ ...base, engineLoaded: false })).toBe('engine-absent')
    expect(whyNotStructured({ ...base, driver: null })).toBe('no-driver')
    expect(whyNotStructured({ ...base, mode: 'plan', startModes: ['default'] })).toBe('mode')
  })
})

describe('the early-death watch after a spawn', () => {
  test('a structured session (no pane) is not watched; a tmux pane keeps its windows', () => {
    expect(settleWindowMs({ structured: true, resume: false })).toBe(0)
    expect(settleWindowMs({ structured: true, resume: true })).toBe(0)
    expect(settleWindowMs({ structured: false, resume: false })).toBe(SETTLE_MS)
    expect(settleWindowMs({ structured: false, resume: true })).toBe(LAUNCH_SETTLE_MS)
  })
})
