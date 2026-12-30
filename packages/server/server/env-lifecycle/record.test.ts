import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupProgress, describeRecord, expiredRecords, finishRecord, freedBytes, newSteps, procVerdict, setStep, type CleanupRecord } from './record'
import { CleanupLog, cleanupsDir, ownIdentity, processVerdict, readCleanups, RECORDS_MAX } from './store'

const me = { pid: 10, start: 5, boot: 'b1', ns: 'n1' }
const here = { boot: 'b1', ns: 'n1' }
const rec = (over: Partial<CleanupRecord> = {}): CleanupRecord => ({
  id: 'cl-1', target: { kind: 'session', id: 's1' }, trigger: 'request', startedAt: '2026-12-29T10:00:00.000Z', state: 'running', cleaner: me, refusals: [], steps: newSteps(), ...over,
})

describe('procVerdict: a process is itself only with the same start time, boot and pid namespace', () => {
  test('same process alive; gone dead; recycled pid dead', () => {
    expect(procVerdict(me, here, { start: 5 })).toBe('alive')
    expect(procVerdict(me, here, null)).toBe('dead')
    expect(procVerdict(me, here, { start: 6 })).toBe('dead')
  })
  test('another boot is dead even when the pid exists; another pid namespace is unknown, never dead', () => {
    expect(procVerdict(me, { boot: 'b2', ns: 'n1' }, { start: 5 })).toBe('dead')
    expect(procVerdict(me, { boot: 'b1', ns: 'n2' }, null)).toBe('unknown')
  })
  test('a pid that could not be read is unknown, never dead', () => {
    expect(procVerdict(me, here, 'unreadable')).toBe('unknown')
    expect(procVerdict(me, { boot: 'b2', ns: 'n1' }, 'unreadable')).toBe('dead') // the machine restarted since
  })
  test('nothing recorded or an impossible pid is unknown', () => {
    expect(procVerdict(undefined, here, null)).toBe('unknown')
    expect(procVerdict({ ...me, pid: 0 }, here, null)).toBe('unknown')
  })
  test('this very process is alive; an ended one is dead', async () => {
    expect(processVerdict(ownIdentity())).toBe('alive')
    const p = Bun.spawn(['sleep', '30'])
    const id = ownIdentity(p.pid)
    expect(processVerdict(id)).toBe('alive')
    p.kill(); await p.exited
    expect(processVerdict(id)).toBe('dead')
  })
})

describe('the record says only what happened', () => {
  test('a step never reached is skipped, not done; a failed step makes the cleanup failed', () => {
    let r = setStep(rec(), 'gates', { state: 'done' })
    r = finishRecord(setStep(r, 'volumes', { state: 'failed', detail: 'busy' }), 'x')
    expect(r.state).toBe('failed')
    expect(r.steps.find(s => s.id === 'verify')).toMatchObject({ state: 'skipped', detail: 'not reached' })
    expect(cleanupProgress(r)).toBeLessThan(100)
    expect(describeRecord(r)).toContain('incomplete — volumes: busy')
  })
  test('a refusal is refused, with its words', () => {
    const r = finishRecord(rec({ refusals: [{ code: 'nao_enviado', detail: '2 commits' }] }), 'x')
    expect(r.state).toBe('refused')
    expect(describeRecord(r)).toContain('kept — nao_enviado: 2 commits')
  })
  test('progress counts the steps that apply and is 100 only when done; the copy is not freed space', () => {
    let r = rec({ steps: newSteps({ network: 'none', worktree: 'none', processes: 'none', containers: 'none', gates: 'none' }) })
    expect(cleanupProgress(r)).toBe(0)
    r = setStep(setStep(r, 'snapshot', { state: 'done', bytes: 100 }), 'volumes', { state: 'done', bytes: 7 })
    expect(cleanupProgress(r)).toBe(50)
    expect(freedBytes(r)).toBe(7)
    r = setStep(setStep(r, 'cache', { state: 'done' }), 'verify', { state: 'done' })
    expect(cleanupProgress(r)).toBe(99)
    expect(cleanupProgress(finishRecord(r, 'x'))).toBe(100)
  })
  test('old records go, the last one of a session and a running one stay', () => {
    const at = (i: number) => `2026-12-29T10:00:${String(i).padStart(2, '0')}.000Z`
    const all = [
      rec({ id: 'a', state: 'done', startedAt: at(1), target: { kind: 'session', id: 'old' } }),
      rec({ id: 'b', state: 'done', startedAt: at(2), target: { kind: 'session', id: 's' } }),
      rec({ id: 'c', state: 'done', startedAt: at(3), target: { kind: 'session', id: 's' } }),
      rec({ id: 'r1', state: 'done', startedAt: at(1), target: { kind: 'run', id: 'x' } }),
      rec({ id: 'r0', state: 'running', startedAt: at(0), target: { kind: 'run', id: 'z' } }),
      rec({ id: 'r2', state: 'done', startedAt: at(2), target: { kind: 'run', id: 'y' } }),
    ]
    expect(expiredRecords(all, { run: 1, session: 1 }).sort()).toEqual(['b', 'r1'])
  })
})

describe('the store', () => {
  const withDir = async (f: (d: string) => void | Promise<void>) => { const d = mkdtempSync(join(tmpdir(), 'cleanups-')); try { await f(d) } finally { rmSync(d, { recursive: true, force: true }) } }
  test('every step is on disk before the next: a reader sees it while it runs, 0600, no temp file left', () => withDir(d => {
    const log = new CleanupLog(d, { kind: 'run', id: 'x' }, 'run-end')
    log.step('processes', { state: 'done', count: 3 })
    const seen = readCleanups(d)[0]!
    expect(seen.state).toBe('running')
    expect(seen.steps.find(s => s.id === 'processes')).toMatchObject({ state: 'done', count: 3 })
    log.finish()
    expect(readCleanups(d)[0]!.state).toBe('done')
    const files = readdirSync(cleanupsDir(d))
    expect(files).toHaveLength(1)
    expect(statSync(join(cleanupsDir(d), files[0]!)).mode & 0o777).toBe(0o600)
  }))
  test('a running record whose cleaner is gone reads interrupted; unknown does not', () => withDir(d => {
    new CleanupLog(d, { kind: 'run', id: 'x' }, 'sweep')
    expect(readCleanups(d, () => 'dead')[0]!.state).toBe('interrupted')
    expect(readCleanups(d, () => 'unknown')[0]!.state).toBe('running')
  }))
  test('junk files are ignored and a missing data dir never stops the cleanup', () => withDir(d => {
    new CleanupLog(d, { kind: 'run', id: 'x' }, 'sweep').finish()
    writeFileSync(join(cleanupsDir(d), 'cl-bad.json'), '{')
    writeFileSync(join(cleanupsDir(d), 'other.json'), '{}')
    expect(readCleanups(d)).toHaveLength(1)
    expect(new CleanupLog(null, { kind: 'run', id: 'x' }, 'sweep').finish().state).toBe('done')
    expect(new CleanupLog('/proc/nope', { kind: 'run', id: 'x' }, 'sweep').finish().state).toBe('done')
  }))
  test('the number of kept records is bounded', () => withDir(d => {
    for (let i = 0; i < RECORDS_MAX.run + 5; i++) new CleanupLog(d, { kind: 'run', id: `x${i}` }, 'run-end').finish()
    expect(readCleanups(d).length).toBe(RECORDS_MAX.run)
  }))
})
