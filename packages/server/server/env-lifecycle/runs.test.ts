import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pruneStaleRuns, readState, stateRoot, statePath, stopState, type ThrowawayState } from '../cli-run'
import { ORPHAN_MIN_AGE_MS, sweepRuns, type RunSweepDeps } from './runs'
import { sweepNow, cleanSessionNow } from './session'
import { ownIdentity, readCleanups, RUN_MARKER, type MarkedKind } from './store'
import type { Seen, UnitFacts } from './unread'

let root = '', data = '', tmpRoot = ''
const old = { HOME: process.env.HOME, DIR: process.env.AGENTISTICS_DIR, FLAG: process.env.AGENTISTICS_DOCKER_ENV }
const linux = process.platform === 'linux'
const LATER = ORPHAN_MIN_AGE_MS + 60_000

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sweep-'))
  data = join(root, 'data'); tmpRoot = join(root, 't')
  mkdirSync(data); mkdirSync(tmpRoot)
  process.env.HOME = root; process.env.AGENTISTICS_DIR = data; process.env.AGENTISTICS_DOCKER_ENV = '1'
  mkdirSync(stateRoot(), { recursive: true })
})
afterEach(() => {
  process.env.HOME = old.HOME
  if (old.DIR === undefined) delete process.env.AGENTISTICS_DIR; else process.env.AGENTISTICS_DIR = old.DIR
  if (old.FLAG === undefined) delete process.env.AGENTISTICS_DOCKER_ENV; else process.env.AGENTISTICS_DOCKER_ENV = old.FLAG
  rmSync(root, { recursive: true, force: true })
})

const NOBODY = { readable: [], unreadable: [] }
/** Never the machine's own processes: what they are is not this test's business. */
const SEEN: Seen = { processes: () => NOBODY, units: () => new Map() }
const deps = (over: Partial<RunSweepDeps> = {}): RunSweepDeps => ({ env: {}, now: Date.now(), dataDir: data, flag: true, tmpRoots: [tmpRoot], ...SEEN, uid: process.getuid?.() ?? -1, ...over })
const dead = { pid: 2 ** 22 - 7, start: 1, boot: ownIdentity().boot, ns: ownIdentity().ns }
/** The mark a run's launcher writes in a directory it made, here by a launcher that is dead. */
function mark(path: string, kind: MarkedKind, run: string, over: object = {}) {
  const p = join(path, RUN_MARKER)
  rmSync(p, { force: true })
  writeFileSync(p, JSON.stringify({ v: 1, run, kind, dir: basename(path), ino: lstatSync(path).ino, launcher: dead, ...over }))
}
function run(name: string, over: Partial<ThrowawayState> = {}): ThrowawayState {
  const home = join(stateRoot(), `${name}-abc123`)
  mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'f'), 'x'); mark(home, 'home', basename(home))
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
    await stopState(first, 'sweep', SEEN)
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
  const bare = (base: string, n: string) => { const p = join(base, n); mkdirSync(p); writeFileSync(join(p, 'f'), 'x'); return p }
  const orphan = (base: string, n: string, over: object = {}) => { const p = bare(base, n); mark(p, base === tmpRoot ? (n.startsWith('agr-ctl-') ? 'ctl' : 'tmp') : 'home', 'gone-Ab12Cd', over); return p }
  test('old unregistered homes and temp dirs carrying our mark go; one record covers them', async () => {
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
    const r = await sweepRuns({}, deps({ now, processes: () => ({ readable: [{ pid: 1, cwd: '/', text: `TMPDIR=${used}\0` }], unreadable: [] }) }))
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
    const r = await sweepRuns({}, deps({ now: Date.now() + LATER, processes: () => null }))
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

describe.if(linux)('only what a run of ours provably made', () => {
  const later = () => deps({ now: Date.now() + LATER })
  const dir = (base: string, n: string) => { const p = join(base, n); mkdirSync(p); writeFileSync(join(p, 'f'), 'x'); return p }
  test('a directory with our shape of name, our uid and any age, but no mark, stays: and the history says why', async () => {
    const mine = [dir(stateRoot(), 'user-Ab12Cd'), dir(tmpRoot, 'agr-Ab12Cd'), dir(tmpRoot, 'agr-ctl-Ab12Cd')]
    const r = await sweepRuns({}, later())
    expect(mine.map(p => existsSync(join(p, 'f')))).toEqual([true, true, true])
    expect(r.targets).toEqual([])
    expect(r.kept.map(k => k.path).sort()).toEqual([...mine].sort())
    const rec = readCleanups(data)
    expect(rec).toHaveLength(1)
    expect(rec[0]).toMatchObject({ state: 'refused', target: { id: 'leftovers' } })
    expect(rec[0]!.refusals[0]).toMatchObject({ code: 'sem_prova' })
    expect(rec[0]!.refusals[0]!.detail).toContain('agr-Ab12Cd')
    // Every sweep asks; the same answer is one line of history, not one per half hour.
    await sweepRuns({}, later())
    expect(readCleanups(data)).toHaveLength(1)
  })
  test('a mark copied from another directory, of another kind, by a live or unknown launcher, or a link, proves nothing', async () => {
    const a = dir(tmpRoot, 'agr-Copy01'), b = dir(tmpRoot, 'agr-Kind01'), c = dir(tmpRoot, 'agr-Live01'), d = dir(tmpRoot, 'agr-Else01'), e = dir(tmpRoot, 'agr-Link01'), g = dir(tmpRoot, 'agr-Inod01')
    mark(a, 'tmp', 'r', { dir: 'agr-Other1' }); mark(b, 'home', 'r'); mark(c, 'tmp', 'r', { launcher: ownIdentity() }); mark(d, 'tmp', 'r', { launcher: { ...dead, ns: 'pid:[1]' } }); mark(g, 'tmp', 'r', { ino: 1 })
    writeFileSync(join(root, 'm'), JSON.stringify({ v: 1, run: 'r', kind: 'tmp', dir: 'agr-Link01', ino: lstatSync(e).ino, launcher: dead })); symlinkSync(join(root, 'm'), join(e, RUN_MARKER))
    const r = await sweepRuns({}, later())
    expect([a, b, c, d, e, g].map(p => existsSync(join(p, 'f')))).toEqual(Array(6).fill(true))
    expect(r.targets).toEqual([])
  })
  test('a registered run whose home lost its mark, or was swapped for another directory, stays and is reported', async () => {
    const a = run('nomark'), b = run('swapped')
    rmSync(join(a.home, RUN_MARKER))
    renameSync(b.home, join(root, 'aside')); mkdirSync(b.home); writeFileSync(join(b.home, 'precious'), 'x')
    writeFileSync(join(b.home, RUN_MARKER), readFileSync(join(root, 'aside', RUN_MARKER)))
    const r = await sweepRuns({}, deps())
    expect([existsSync(join(a.home, 'f')), existsSync(join(b.home, 'precious')), r.cleaned.length]).toEqual([true, true, 0])
    expect(readCleanups(data).filter(x => x.state === 'refused')).toHaveLength(2)
  })
})

describe.if(linux)('a process that could not be read is using it', () => {
  const uid = process.getuid!(), BASE = `/user.slice/user-${uid}.slice/user@${uid}.service`, SVC = `${BASE}/app.slice/x.service`
  const seen = (cgroup: string | null, facts?: Partial<UnitFacts>): Seen => ({
    processes: () => ({ readable: [], unreadable: [{ pid: 7, cgroup }] }), units: n => new Map(facts ? n.map(x => [x, { mainPid: 7, cgroup: SVC, cwd: '/', ...facts }]) : []),
  })
  /** A run and a leftover, swept; whether each is still there, and why. */
  const swept = async (s: Seen) => {
    const r = run('crashed'), left = join(tmpRoot, 'agr-Ab12Cd'); mkdirSync(left, { recursive: true }); mark(left, 'tmp', 'x-Ab12Cd')
    const out = await sweepRuns({}, deps({ now: Date.now() + LATER, ...s }))
    const why = out.kept.filter(k => k.path === r.home || k.path === left).map(k => k.why)
    const there = [existsSync(r.home), existsSync(left), existsSync(statePath('crashed'))]
    rmSync(r.home, { recursive: true, force: true }); rmSync(left, { recursive: true, force: true }); rmSync(statePath('crashed'), { force: true })
    return { there, why }
  }
  const WHY = '1 process(es) could not be read and may be using it', KEPT = { there: [true, true, true], why: [WHY, WHY] }, GONE = { there: [false, false, false], why: [] }
  test('whenever it began, on whatever boot: kept, with the reason in the history', async () => {
    expect(await swept(seen(null))).toEqual(KEPT)
    expect(readCleanups(data).flatMap(r => r.refusals.map(x => x.detail)).every(d => d.includes(WHY))).toBe(true)
    // The launcher ran before the last boot: that proves the launcher is over, not that nobody uses the folder now.
    const s = run('older', { launcher: { ...dead, boot: 'another' } })
    expect((await sweepRuns({}, deps(seen(null)))).kept).toEqual([{ path: s.home, why: WHY }])
    expect(existsSync(join(s.home, 'f'))).toBe(true)
  })
  test('the user manager is not; the same process in another cgroup is', async () => {
    expect(await swept(seen(`${BASE}/init.scope`))).toEqual(GONE)
    expect(await swept(seen(`${BASE}/app.slice/init.scope`))).toEqual(KEPT)
  })
  test('the main process of a service working elsewhere is not; another pid, or a service working in the folder, is', async () => {
    expect(await swept(seen(SVC, {}))).toEqual(GONE)
    expect(await swept(seen(SVC, { mainPid: 8 }))).toEqual(KEPT)
    const s = run('inside')
    expect((await sweepRuns({}, deps(seen(SVC, { cwd: s.home })))).kept).toEqual([{ path: s.home, why: WHY }])
  })
  test('one in the scope of another isolated run of ours is not; a scope we did not register, one not isolated, or its own, is', async () => {
    const scope = (n: string) => `${BASE}/app.slice/agentistics-throwaway-${n}.scope`
    const other = (n: string, isolated: boolean, signed = true) => {
      const s = run(n, { unit: `agentistics-throwaway-${n}.scope`, launcher: ownIdentity(), ...(isolated ? { ctl: mkdtempSync('/tmp/agr-ctl-') } : {}) })
      if (s.ctl && signed) mark(s.ctl, 'ctl', basename(s.home))
      return s
    }
    const a = other('isolated', true), b = other('open', false), c = other('unsigned', true, false)
    try {
      expect(await swept(seen(scope('isolated')))).toEqual(GONE)
      for (const n of ['open', 'unsigned', 'nobody']) expect([n, await swept(seen(scope(n)))]).toEqual([n, KEPT])
      const own = run('own', { unit: 'agentistics-throwaway-own.scope', ctl: a.ctl! })
      mark(a.ctl!, 'ctl', basename(own.home))
      expect((await sweepRuns({}, deps(seen(scope('own'))))).kept).toContainEqual({ path: own.home, why: WHY })
    } finally { for (const s of [a, b, c]) if (s.ctl) rmSync(s.ctl, { recursive: true, force: true }) }
  })
  test('the ordinary end of a run asks too, after ending its own processes: everything stays, registered, for the next sweep', async () => {
    const s = run('ending'), port = join(stateRoot(), 'ports', '59100')
    mkdirSync(port, { recursive: true }); writeFileSync(join(port, 'reservation.json'), JSON.stringify({ pid: 1, run: basename(s.home) }))
    const mine = Bun.spawn(['sleep', '60'], { env: { ...process.env, HOME: s.home } })
    let endedFirst = false
    const rec = await stopState(s, 'run-end', { ...seen(null), processes: () => { endedFirst = mine.killed || mine.signalCode !== null || !existsSync(`/proc/${mine.pid}/cwd`); return seen(null).processes() } })
    expect([rec!.state, existsSync(join(s.home, 'f')), existsSync(statePath('ending')), existsSync(port), endedFirst]).toEqual(['failed', true, true, true, true])
    expect(rec!.steps.find(x => x.id === 'cache')!.detail).toBe(WHY)
    expect((await stopState(s, 'run-end', { ...SEEN, processes: () => null }))!.steps.find(x => x.id === 'cache')!.detail).toContain('cannot read')
    expect((await stopState(s, 'run-end', SEEN))!.state).toBe('done')
    expect([existsSync(s.home), existsSync(statePath('ending')), existsSync(port)]).toEqual([false, false, false])
  })
  test('one that shows up between the choice and the removal keeps both', async () => {
    const s = run('late'), left = join(tmpRoot, 'agr-Ab12Cd'); mkdirSync(left); mark(left, 'tmp', 'x-Ab12Cd')
    let asked = 0
    await sweepRuns({}, deps({ now: Date.now() + LATER, processes: () => asked++ ? seen(null).processes() : NOBODY }))
    expect([existsSync(s.home), existsSync(left)]).toEqual([true, true])
  })
  test('the pruning before a run gets its ports asks the same', () => {
    const s = run('pruned')
    expect([...pruneStaleRuns(seen(null))]).toEqual([59100, 59101]); expect(existsSync(s.home)).toBe(true)
    expect([...pruneStaleRuns(SEEN)]).toEqual([]); expect(existsSync(s.home)).toBe(false)
  })
})

describe.if(linux)('a name the launcher accepts is a name the cleanup accepts', () => {
  test('_qa, .qa and a 48-letter one ending in a hyphen are swept, ended and pruned', async () => {
    for (const name of ['_qa', '.qa', 'q', `${'a'.repeat(47)}-`]) for (const how of ['sweep', 'end', 'prune']) {
      const home = join(stateRoot(), `${name.replace(/-+$/, '')}-abc123`); mkdirSync(home); mark(home, 'home', basename(home))
      const s: ThrowawayState = { name, home, apiPort: 59100, webPort: 59101, startedAt: '', command: [], launcher: dead }
      writeFileSync(statePath(name), JSON.stringify(s))
      if (how === 'sweep') await sweepRuns({}, deps()); else if (how === 'end') await stopState(s, 'run-end', SEEN); else pruneStaleRuns(SEEN)
      expect([name, how, existsSync(home), existsSync(statePath(name))]).toEqual([name, how, false, false])
    }
  })
  test('a registration with an empty, impossible or senseless content is kept and said, and the ones after it are still swept', async () => {
    const put = (file: string, o: unknown) => writeFileSync(join(stateRoot(), file), JSON.stringify(o))
    put('.json', { name: '', home: join(stateRoot(), '-abc123') }); put('-x.json', { name: '-x', home: join(stateRoot(), '-x-abc123') }); put('undefined.json', null)
    put('0.json', { name: '0', home: join(stateRoot(), '0-abc123'), launcher: 'x', tmp: 5 })
    const s = run('zz-after')
    const r = await sweepRuns({}, deps())
    expect([existsSync(s.home), r.cleaned.length, r.kept.length]).toEqual([false, 1, 4])
    expect(r.kept.map(k => k.why)).toContain('the registration has no valid name')
    const t = run('zz-again'); pruneStaleRuns(SEEN)
    expect(existsSync(t.home)).toBe(false)
  })
})

describe.if(linux)('nothing a registration says is used as a path', () => {
  const outside = (n: string) => { const p = join(root, n); mkdirSync(p); writeFileSync(join(p, 'reservation.json'), JSON.stringify({ pid: process.pid })); writeFileSync(join(p, 'keep'), 'x'); return p }
  const whole = (p: string) => existsSync(join(p, 'keep')) && existsSync(join(p, 'reservation.json'))
  for (const trigger of ['sweep', 'run-end'] as const) test(`${trigger}: reservations, temp and control folders elsewhere stay`, async () => {
    const a = outside('res'), b = outside('tmpdir'), c = outside('ctldir')
    const s = run('evil', { reservationPath: a, reservationPaths: [a], tmp: b, ctl: c })
    const rec = await stopState(s, trigger, SEEN)
    expect([whole(a), whole(b), whole(c), existsSync(s.home)]).toEqual([true, true, true, false])
    expect(rec!.steps.find(x => x.id === 'cache')!.detail).toContain('not one a run makes')
  })
  test('a name that climbs out: no state file outside the registry is read, written or removed', async () => {
    const victim = join(stateRoot(), '..', 'victim.json')
    const s = run('good')
    writeFileSync(victim, JSON.stringify({ ...s, name: '../victim' }))
    const rec = await stopState({ ...s, name: '../victim' }, 'sweep', SEEN)
    expect([existsSync(victim), existsSync(s.home), rec!.state, rec!.refusals[0]!.code]).toEqual([true, true, 'refused', 'registro_invalido'])
    // A file whose content claims another run's name is not a registration.
    writeFileSync(statePath('alias'), JSON.stringify(s))
    const r = await sweepRuns({}, deps())
    expect(r.cleaned).toHaveLength(1)
    expect(existsSync(statePath('alias'))).toBe(true)
  })
  test('the registry folder of a home replaced by a link: its target stays', async () => {
    const s = run('linked'), out = join(root, 'moved')
    renameSync(s.home, out); symlinkSync(out, s.home)
    await stopState(s, 'run-end', SEEN); await sweepRuns({}, deps())
    expect(existsSync(join(out, 'f'))).toBe(true)
  })
  test('a port reservation goes only when it names this run', async () => {
    const at = (port: number, o: object) => { const p = join(stateRoot(), 'ports', String(port)); mkdirSync(p, { recursive: true }); writeFileSync(join(p, 'reservation.json'), JSON.stringify(o)); return p }
    const s = run('ports'), mine = at(59100, { pid: 1, run: basename(s.home) }), other = at(59101, { pid: 1, run: 'other-Ab12Cd' })
    await stopState(s, 'sweep', SEEN)
    expect([existsSync(mine), existsSync(other)]).toEqual([false, true])
  })
})

describe.if(linux)('with docker-env off nothing here exists', () => {
  const tree = (p: string): string[] => readdirSync(p, { recursive: true }).map(String).sort()
  test('the sweep, a named session and the leftovers: nothing is removed, nothing is written, not even a look', async () => {
    delete process.env.AGENTISTICS_DOCKER_ENV
    run('crashed'); const left = join(tmpRoot, 'agr-Ab12Cd'); mkdirSync(left); mark(left, 'tmp', 'x')
    const before = tree(root)
    let looked = 0
    const r = await sweepRuns({}, deps({ flag: false, now: Date.now() + LATER, processes: () => { looked++; return NOBODY } }))
    expect([r.targets, r.cleaned, r.kept, looked]).toEqual([[], [], [], 0])
    for (const o of [{}, { dryRun: true }]) expect(await sweepNow(o)).toEqual({ dryRun: true, targets: [], kept: [], cleaned: [] })
    expect(await cleanSessionNow('leftovers', true)).toEqual({ dryRun: true, targets: [], kept: [], cleaned: [] })
    expect(tree(root)).toEqual(before)
  })
  test('ending and pruning a run is what 2.270.0 did: no mark is asked for, no record is kept', async () => {
    delete process.env.AGENTISTICS_DOCKER_ENV
    const s = run('plain'), t = run('stale')
    rmSync(join(s.home, RUN_MARKER)); rmSync(join(t.home, RUN_MARKER))
    expect(await stopState(s)).toBeNull()
    pruneStaleRuns()
    expect([existsSync(s.home), existsSync(statePath('plain')), existsSync(t.home), existsSync(statePath('stale'))]).toEqual([false, false, false, false])
    expect(readCleanups(data)).toEqual([])
  })
})
