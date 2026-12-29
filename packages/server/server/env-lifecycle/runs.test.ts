import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readState, stateRoot, statePath, stopState, type ThrowawayState } from '../cli-run'
import { ORPHAN_MIN_AGE_MS, sweepRuns, type RunSweepDeps } from './runs'
import { ownIdentity, readCleanups } from './store'

let root = '', data = '', tmpRoot = ''
const old = { HOME: process.env.HOME, DIR: process.env.AGENTISTICS_DIR }
const linux = process.platform === 'linux'
const LATER = ORPHAN_MIN_AGE_MS + 60_000

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sweep-'))
  data = join(root, 'data'); tmpRoot = join(root, 't')
  mkdirSync(data); mkdirSync(tmpRoot)
  process.env.HOME = root; process.env.AGENTISTICS_DIR = data
  mkdirSync(stateRoot(), { recursive: true })
})
afterEach(() => {
  process.env.HOME = old.HOME
  if (old.DIR === undefined) delete process.env.AGENTISTICS_DIR; else process.env.AGENTISTICS_DIR = old.DIR
  rmSync(root, { recursive: true, force: true })
})

const deps = (over: Partial<RunSweepDeps> = {}): RunSweepDeps => ({ env: {}, now: Date.now(), dataDir: data, tmpRoots: [tmpRoot], processText: () => [], uid: process.getuid?.() ?? -1, ...over })
const dead = { pid: 2 ** 22 - 7, start: 1, boot: ownIdentity().boot, ns: ownIdentity().ns }
function run(name: string, over: Partial<ThrowawayState> = {}): ThrowawayState {
  const home = join(stateRoot(), `${name}-abc123`)
  mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'f'), 'x')
  const s: ThrowawayState = { name, home, apiPort: 59100, webPort: 59101, startedAt: new Date().toISOString(), command: ['true'], launcher: dead, ...over }
  writeFileSync(statePath(name), JSON.stringify(s))
  return s
}

describe.if(linux)('sweepRuns: registered runs', () => {
  test('a run whose launcher died is removed, its processes too, and the record says so', async () => {
    const s = run('crashed')
    const left = Bun.spawn(['sleep', '60'], { env: { ...process.env, HOME: s.home } })
    const r = await sweepRuns({}, deps())
    expect(existsSync(s.home)).toBe(false)
    expect(existsSync(statePath('crashed'))).toBe(false)
    await left.exited
    expect(left.signalCode).not.toBeNull()
    expect(r.cleaned[0]).toMatchObject({ state: 'done', trigger: 'sweep', target: { kind: 'run', label: 'crashed' } })
    const onDisk = readCleanups(data)[0]!
    expect(onDisk.steps.find(x => x.id === 'processes')).toMatchObject({ state: 'done', count: 1 })
  })
  test('a live launcher keeps everything, even a run still starting; so does one we cannot judge', async () => {
    const live = run('live', { launcher: ownIdentity() })
    const starting = run('starting', { launcher: ownIdentity(), starting: true, apiPort: 0 })
    const other = run('other', { launcher: { ...dead, ns: 'pid:[1]' } })
    const r = await sweepRuns({}, deps({ now: Date.now() + LATER }))
    for (const s of [live, starting, other]) expect(existsSync(s.home)).toBe(true)
    expect(r.cleaned).toEqual([])
    expect(r.kept.map(k => k.why).sort()).toEqual(['cannot tell whether its launcher is alive', 'the run is alive', 'the run is alive'])
  })
  test('the recorded pid is never signalled by the sweep: it may be somebody else by now', async () => {
    const stranger = Bun.spawn(['sleep', '60'], { detached: true } as never)
    try {
      run('recycled', { pid: stranger.pid })
      await sweepRuns({}, deps())
      await Bun.sleep(100)
      expect(() => process.kill(stranger.pid, 0)).not.toThrow()
      expect(stranger.exitCode).toBeNull()
    } finally { stranger.kill() }
  })
  test('a registration that points outside the registry, or at a unit that is not a run, removes nothing', async () => {
    const outside = join(root, 'precious'); mkdirSync(outside)
    run('evil', { home: outside })
    run('dots', { home: join(stateRoot(), '..', 'x') })
    const u = run('unit', { unit: 'agentop-server.service' })
    const r = await sweepRuns({}, deps())
    expect(existsSync(outside)).toBe(true)
    expect(existsSync(u.home)).toBe(true)
    expect(r.cleaned).toEqual([])
  })
  test('a dry run, and any call from inside a throwaway, removes nothing and lists it', async () => {
    const s = run('crashed')
    for (const [o, d] of [[{ dryRun: true }, deps()], [{}, deps({ env: { AGENTISTICS_THROWAWAY: '1' } })]] as const) {
      const r = await sweepRuns(o, d)
      expect(r.dryRun).toBe(true)
      expect(r.targets).toEqual([{ kind: 'run', path: s.home }])
      expect(existsSync(s.home)).toBe(true)
    }
    expect(readCleanups(data)).toEqual([])
  })
  test('ending an old run whose name was taken again keeps the new run registered', async () => {
    const first = run('same')
    const home = join(stateRoot(), 'same-zzz999'); mkdirSync(home)
    writeFileSync(statePath('same'), JSON.stringify({ ...first, home, launcher: ownIdentity() }))
    await stopState(first, 'sweep')
    expect(JSON.parse(readFileSync(statePath('same'), 'utf8')).home).toBe(home)
    expect(existsSync(home)).toBe(true)
  })
  test('a run still starting has no address: readState answers null until its command starts', () => {
    run('s', { starting: true, apiPort: 0 })
    expect(readState('s')).toBeNull()
    run('s')
    expect(readState('s')?.apiPort).toBe(59100)
  })
})

describe.if(linux)('sweepRuns: leftovers no registration names', () => {
  const orphan = (base: string, n: string) => { const p = join(base, n); mkdirSync(p); writeFileSync(join(p, 'f'), 'x'); return p }
  test('old unregistered homes and temp dirs go; one record covers them', async () => {
    const a = orphan(stateRoot(), 'gone-Ab12Cd'), b = orphan(tmpRoot, 'agr-Ab12Cd'), c = orphan(tmpRoot, 'agr-ctl-Ab12Cd')
    const r = await sweepRuns({}, deps({ now: Date.now() + LATER }))
    for (const p of [a, b, c]) expect(existsSync(p)).toBe(false)
    expect(r.cleaned).toHaveLength(1)
    expect(r.cleaned[0]!.steps.find(s => s.id === 'cache')).toMatchObject({ state: 'done', count: 3 })
  })
  test('a young one, one in use, a symlink, another shape and another user stay', async () => {
    const young = orphan(tmpRoot, 'agr-Young1')
    expect((await sweepRuns({}, deps())).targets).toEqual([])
    const used = orphan(tmpRoot, 'agr-Used01'), shape = orphan(tmpRoot, 'mine-Ab12Cd'), ports = orphan(stateRoot(), 'ports')
    const real = orphan(root, 'real'); symlinkSync(real, join(tmpRoot, 'agr-Link01'))
    const now = Date.now() + LATER
    const r = await sweepRuns({}, deps({ now, processText: () => [`TMPDIR=${used}\0`] }))
    expect(existsSync(used)).toBe(true); expect(existsSync(shape)).toBe(true); expect(existsSync(ports)).toBe(true)
    expect(existsSync(join(real, 'f'))).toBe(true)
    expect(existsSync(join(tmpRoot, 'agr-Link01'))).toBe(true)
    expect(existsSync(young)).toBe(false)
    expect(r.kept).toContainEqual({ path: used, why: 'a process still uses it' })
    const mine = orphan(tmpRoot, 'agr-Mine01')
    expect((await sweepRuns({}, deps({ now, uid: 424242 }))).targets).toEqual([])
    expect(existsSync(mine)).toBe(true)
  })
  test('processes that cannot be read keep every leftover', async () => {
    const a = orphan(tmpRoot, 'agr-Ab12Cd')
    const r = await sweepRuns({}, deps({ now: Date.now() + LATER, processText: () => null }))
    expect(existsSync(a)).toBe(true)
    expect(r.kept[0]!.why).toContain('cannot read')
  })
  test("a live run's temp dirs are never leftovers, however old", async () => {
    const t = orphan(tmpRoot, 'agr-Live01'), c = orphan(tmpRoot, 'agr-ctl-Live01')
    run('live', { launcher: ownIdentity(), tmp: t, ctl: c })
    await sweepRuns({}, deps({ now: Date.now() + LATER }))
    expect(existsSync(t)).toBe(true); expect(existsSync(c)).toBe(true)
  })
})
