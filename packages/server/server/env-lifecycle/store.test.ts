/** DOCKER.AMBIENTES slice 0 — nothing the lifecycle writes or removes leaves our own folders, links included. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CleanupLog, cleanupsDir, confined, dropConfined, markRunDir, mayBelong, ourPath, ownIdentity, processView, procNow, pruneCleanups, readCleanups, readRunMarker, recordRefusal, RECORDS_MAX, removeConfined, RUN_MARKER } from './store'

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

describe('a record names itself only by its file', () => {
  const put = (file: string, over: object) => { mkdirSync(cleanupsDir(base), { recursive: true }); writeFileSync(join(cleanupsDir(base), file), JSON.stringify({ target: { kind: 'run', id: 'r' }, state: 'done', steps: [], refusals: [], startedAt: '1', cleaner: {}, ...over })) }
  test('an id inside that climbs out is never read, pruned or written', () => {
    const victim = join(base, 'victim.json'); writeFileSync(victim, 'x')
    // The oldest of more than the limit, so the pruning WOULD pick it.
    put('cl-0-evil.json', { id: '../victim', startedAt: '0' })
    for (let i = 0; i < RECORDS_MAX.run + 2; i++) put(`cl-${i}-ok.json`, { id: `cl-${i}-ok`, startedAt: `2${String(i).padStart(3, '0')}` })
    expect(readCleanups(base).some(r => r.id.includes('..'))).toBe(false)
    pruneCleanups(base)
    expect([readFileSync(victim, 'utf8'), readCleanups(base).length]).toEqual(['x', RECORDS_MAX.run])
    const log = new CleanupLog(base, { kind: 'run', id: 'r' }, 'sweep')
    log.record = { ...log.record, id: '../victim' }; log.step('verify', { state: 'done' })
    expect(readFileSync(victim, 'utf8')).toBe('x')
  })
  test('a record swapped for a link while its cleanup runs is not written through', () => {
    const log = new CleanupLog(base, { kind: 'run', id: 'r' }, 'run-end'), file = join(cleanupsDir(base), `${log.record.id}.json`)
    rmSync(file); symlinkSync(join(out, 'keep'), file)
    log.step('gates', { state: 'done' }); log.finish()
    expect(readFileSync(join(out, 'keep'), 'utf8')).toBe('x')
  })
  test('one record that is a link to a file elsewhere is not read, and pruning leaves its target', () => {
    writeFileSync(join(out, 'cl-1-x.json'), JSON.stringify({ id: 'cl-1-x', target: { kind: 'run', id: 'r' }, state: 'done', steps: [], refusals: [], startedAt: '1', cleaner: {} }))
    mkdirSync(cleanupsDir(base)); symlinkSync(join(out, 'cl-1-x.json'), join(cleanupsDir(base), 'cl-1-x.json'))
    expect(readCleanups(base)).toEqual([])
    pruneCleanups(base)
    expect(existsSync(join(out, 'cl-1-x.json'))).toBe(true)
  })
  test('the same refusal again is one line of history; a new reason is another', () => {
    const say = (detail: string) => recordRefusal(base, { kind: 'session', id: 's' }, 'sweep', [{ code: 'nao_enviado', detail }])
    const a = say('x')!
    expect([say('x')!.id, readCleanups(base).length]).toEqual([a.id, 1])
    say('y')
    expect(readCleanups(base).map(r => r.state)).toEqual(['refused', 'refused'])
    expect(recordRefusal(null, { kind: 'run', id: 'r' }, 'sweep', [{ code: 'x', detail: '' }])).toBeNull()
  })
})

describe('writing and removing at our own paths', () => {
  test('a link on the way throws before a writer, and the synchronous removal answers false', () => {
    symlinkSync(out, join(base, 'l'))
    expect(() => ourPath(base, 'l/new')).toThrow('symbolic link')
    expect([dropConfined(base, 'l'), dropConfined(base, 'l/keep'), dropConfined(base, '../x')]).toEqual([false, false, false])
    untouched()
    mkdirSync(join(base, 'd')); expect([dropConfined(base, 'd'), existsSync(join(base, 'd'))]).toEqual([true, false])
  })
  test('a mark proves only the directory it was written in', () => {
    const d = join(base, 'home-Ab12Cd'); mkdirSync(d); markRunDir(d, 'home', 'home-Ab12Cd')
    expect(readRunMarker(d)).toMatchObject({ run: 'home-Ab12Cd', kind: 'home', launcher: { pid: process.pid } })
    expect(() => markRunDir(d, 'home', 'other')).toThrow()
    expect(readRunMarker(d, 424242)).toBeNull()
    renameSync(d, join(base, 'home-Zz12Cd')); expect(readRunMarker(join(base, 'home-Zz12Cd'))).toBeNull()
    mkdirSync(d); writeFileSync(join(d, RUN_MARKER), readFileSync(join(base, 'home-Zz12Cd', RUN_MARKER))); expect(readRunMarker(d)).toBeNull()
    writeFileSync(join(d, RUN_MARKER), 'junk'); expect(readRunMarker(d)).toBeNull()
  })
})

describe.if(process.platform === 'linux')('a process that could not be read is not a process that is gone', () => {
  const uid = process.getuid!()
  const proc = (pid: number, o: { stat?: string | null; environ?: boolean; owner?: number }) => {
    const p = join(base, 'proc', String(pid)); mkdirSync(p, { recursive: true })
    writeFileSync(join(p, 'status'), `Name:\tx\nUid:\t${o.owner ?? uid}\t0\t0\t0\n`)
    if (o.stat === null) mkdirSync(join(p, 'stat')); else writeFileSync(join(p, 'stat'), o.stat ?? `${pid} (x) S 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 77 0 0`)
    symlinkSync('/work', join(p, 'cwd')); writeFileSync(join(p, 'cmdline'), 'x\0')
    // A directory where a file is expected fails with EISDIR: unreadable, and not ENOENT.
    if (o.environ === false) mkdirSync(join(p, 'environ')); else writeFileSync(join(p, 'environ'), 'A=1')
  }
  test('each case of the view', () => {
    proc(11, {}); proc(12, { environ: false }); proc(13, { stat: null }); proc(14, { owner: uid + 1, environ: false }); proc(15, {}); rmSync(join(base, 'proc/15/environ'))
    const v = processView(uid, join(base, 'proc'))!
    expect(v.readable.map(p => [p.pid, p.cwd] as const).sort((a, b) => a[0] - b[0])).toEqual([[11, '/work'], [13, '/work']])
    expect(v.unreadable).toEqual([{ pid: 12, start: 77 }])
    expect([procNow(11, join(base, 'proc')), procNow(13, join(base, 'proc')), procNow(99, join(base, 'proc'))]).toMatchObject([{ start: 77 }, 'unreadable', null])
    expect(processView(uid, join(base, 'none'))).toBeNull()
  })
  test('it may belong to a run unless it began before it, or on another boot', () => {
    const v = { readable: [], unreadable: [{ pid: 1, start: 10 }, { pid: 2, start: 30 }, { pid: 3, start: null }] }
    const boot = ownIdentity().boot
    expect([mayBelong(v, { start: 20, boot }), mayBelong(v, { start: 5, boot }), mayBelong(v, { start: null, boot }), mayBelong(v, { start: 20, boot: 'another' })]).toEqual([2, 3, 3, 0])
  })
})
