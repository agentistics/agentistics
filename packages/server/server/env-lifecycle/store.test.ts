/** DOCKER.AMBIENTES slice 0 — nothing the lifecycle writes or removes leaves our own folders, links included. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CleanupLog, cleanupsDir, confined, pruneCleanups, readCleanups, RECORDS_MAX, removeConfined } from './store'

let base: string, out: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'agentistics-conf-')); out = mkdtempSync(join(tmpdir(), 'agentistics-out-'))
  writeFileSync(join(out, 'keep'), 'x')
})
afterEach(() => { for (const d of [base, out]) rmSync(d, { recursive: true, force: true }) })
const untouched = () => expect(readdirSync(out)).toEqual(['keep'])

describe('confined', () => {
  test('a plain path is answered with its base resolved, existing or not', () => {
    mkdirSync(join(base, 'a'))
    expect(confined(base, 'a')).toBe(join(realpathSync(base), 'a'))
    expect(confined(base, 'a/new/x')).toBe(join(realpathSync(base), 'a/new/x'))
    symlinkSync(base, join(out, 'to-base')) // the base itself may be reached through a link: it is resolved
    expect(confined(join(out, 'to-base'), 'a')).toBe(join(realpathSync(base), 'a'))
    rmSync(join(out, 'to-base'))
  })
  test('climbing out, an absolute or empty piece, a missing base', () => {
    for (const rel of ['..', 'a/../..', '/etc', '', 'a//b', '.']) expect([rel, confined(base, rel)]).toEqual([rel, null])
    expect(confined(join(base, 'none'), 'a')).toBeNull()
  })
  test('a link anywhere on the way is refused and its target kept', async () => {
    symlinkSync(out, join(base, 'leaf')); mkdirSync(join(base, 'd')); symlinkSync(out, join(base, 'd', 'mid'))
    for (const rel of ['leaf', 'd/mid', 'd/mid/keep']) {
      expect(confined(base, rel)).toBeNull()
      await expect(removeConfined(base, rel)).rejects.toThrow('symbolic link')
    }
    untouched()
  })
  test('a link INSIDE a removed folder goes as a link', async () => {
    mkdirSync(join(base, 'd')); symlinkSync(out, join(base, 'd', 'in'))
    await removeConfined(base, 'd')
    expect(existsSync(join(base, 'd'))).toBe(false)
    untouched()
  })
})

describe('the records folder', () => {
  const rec = () => new CleanupLog(base, { kind: 'run', id: 'r' }, 'run-end').finish()
  test('replaced by a link: nothing is written or pruned through it, and the cleanup itself goes on', () => {
    for (let i = 0; i < RECORDS_MAX.run + 3; i++) writeFileSync(join(out, `cl-${i}-x.json`), JSON.stringify({ id: `cl-${i}-x`, target: { kind: 'run', id: 'r' }, state: 'done', steps: [], refusals: [], startedAt: String(1000 + i), cleaner: {} }))
    symlinkSync(out, cleanupsDir(base))
    const before = readdirSync(out).length
    expect(rec().state).toBe('done')
    pruneCleanups(base)
    expect(readdirSync(out).length).toBe(before)
  })
  test('in its place, it is written and read back', () => { rec(); expect(readCleanups(base)).toHaveLength(1) })
})
