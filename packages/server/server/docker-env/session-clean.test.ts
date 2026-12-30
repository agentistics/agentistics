/**
 * DOCKER.AMBIENTES slice 0b — ending a session's Docker environment, against the FAKE `docker` (`fake-docker.testing.ts`).
 * The copy is real: `sha256sum` and `tar` run over a host folder standing in for the `scratch` volume.
 */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { createReadStream, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENV_IMAGES } from '@agentistics/core'
import { CleanupLog, ownIdentity } from '../env-lifecycle/store'
import { abandonedRun, cleanDockerSession, expireDocker, ledgerRefusals, settleInstalls, SNAPSHOT_KEEP_MS, unrecorded } from './session-clean'
import { dockerDir, emptySession, readLedger, releaseGenerations, reservationHeld, reserveGenerations, withLedger, type SessionEntry } from './ledger'
import { copyProblem, parseManifest, tarDigests } from './tar-verify'

const digests = (p: string) => tarDigests(createReadStream(p))
setDefaultTimeout(60_000)
const FAKE_TS = join(import.meta.dir, 'fake-docker.testing.ts')
const SID = 's1', IMG = ENV_IMAGES[0]!.ref
let dir: string, data: string, repo: string, log: string, state: string, vol: string, FAKE: string, inst: string

const env = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, AGENTISTICS_DOCKER_BIN: FAKE, AGENTISTICS_FAKE_DOCKER_LOG: log, AGENTISTICS_FAKE_DOCKER_STATE: state })
const calls = (): string[][] => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
const st = (): any => JSON.parse(readFileSync(state, 'utf8'))
const setState = (f: (s: any) => void) => { const s = st(); f(s); writeFileSync(state, JSON.stringify(s)) }
const setEntry = (f: (e: SessionEntry) => void, sid = SID) => withLedger(data, l => f(l.sessions[sid]!))
const entry = (sid = SID) => readLedger(data).sessions[sid]!
const labels = (kind: string, attempt: string, sid = SID) => ({ 'agentistics.install': inst, 'agentistics.session': sid, 'agentistics.kind': kind, 'agentistics.attempt': attempt })
const scratch = `agentistics-x-scratch-${SID}`, nm = `agentistics-x-nm-${SID}-g0`
const DEAD = { pid: 2 ** 22 - 3, start: 1, boot: null, ns: null }

function container(id: string, attempt: string, lab: Record<string, string>, over: object = {}) {
  setState(s => { s.containers[id] = { argv: ['--name', `n-${id}`], Config: { Labels: lab }, Mounts: [], running: true, ...over } })
}
const clean = async (over: Partial<Parameters<typeof cleanDockerSession>[0]> = {}) => {
  const rec = new CleanupLog(data, { kind: 'session', id: SID }, 'request')
  const ok = await cleanDockerSession({ dataDir: data, sid: SID, env: env(), log: rec, root: repo, ...over })
  return { ok, rec: rec.finish() }
}
const step = (r: { steps: { id: string; state: string }[] }, id: string) => r.steps.find(s => s.id === id)!
const removed = () => calls().filter(a => a[0] === 'rm' || a[0] === 'kill' || (a[0] === 'volume' && a[1] === 'rm'))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentistics-clean-'))
  data = join(dir, 'data'); repo = join(dir, 'repo'); log = join(dir, 'docker.log'); state = join(dir, 'state.json'); vol = join(dir, 'vol')
  for (const d of [data, repo, vol, join(vol, 'home'), join(repo, 'node_modules')]) mkdirSync(d)
  writeFileSync(join(vol, '.agentistics-volume'), 'marker'); writeFileSync(join(vol, 'home', 'notes.txt'), 'only here'); writeFileSync(join(vol, 'home', 'a b\nc'), 'odd name')
  linkSync(join(vol, 'home', 'notes.txt'), join(vol, 'home', 'hard')); symlinkSync('/etc/passwd', join(vol, 'home', 'soft'))
  FAKE = join(dir, 'docker')
  writeFileSync(FAKE, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_TS}' "$@"\n`, { mode: 0o755 })
  const at = new Date().toISOString()
  inst = withLedger(data, l => {
    l.sessions[SID] = {
      ...emptySession(false, at), state: 'pronto', root: repo, mountpoints: [join(repo, 'node_modules')],
      volumes: [{ name: scratch, kind: 'scratch', attemptId: 'as', nonce: 'ns', createdAfter: at }, { name: nm, kind: 'nm', gen: 0, attemptId: 'an', nonce: 'nn', createdAfter: at }],
      containers: [{ attemptId: 'ai', name: 'i', kind: 'init', nmWritable: true, at }, { attemptId: 'ac', name: 'n-aaaaaaaaaaaa', kind: 'cmd', id: 'aaaaaaaaaaaa', nmWritable: false, at }],
    }
    return l.installId
  })
  writeFileSync(state, JSON.stringify({
    images: { [IMG]: {} }, containers: {},
    volumes: {
      [scratch]: { labels: labels('scratch', 'as'), createdAt: at, marker: JSON.stringify({ attemptId: 'as', nonce: 'ns' }), dir: vol, size: '3MB' },
      [nm]: { labels: labels('nm', 'an'), createdAt: at, marker: JSON.stringify({ attemptId: 'an', nonce: 'nn' }), size: '1GB' },
      'someone-elses': { labels: {}, createdAt: at, size: '9GB' },
    },
  }))
  const run = join(dockerDir(data), 'run', SID); mkdirSync(run, { recursive: true }); writeFileSync(join(run, 'left'), 'x')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('a session environment ends', () => {
  test('containers, volumes and run files go; what only lived inside is copied and verified; nothing else is touched', async () => {
    container('aaaaaaaaaaaa', 'ac', labels('cmd', 'ac'))
    container('ffffffffffff', 'user', {}) // the person's own container
    const { ok, rec } = await clean()
    expect(rec.refusals).toEqual([])
    expect(ok).toBe(true)
    expect(rec.state).toBe('done')
    expect(Object.keys(st().volumes)).toEqual(['someone-elses'])
    expect(st().containers['aaaaaaaaaaaa'].gone).toBe(true)
    expect(st().containers['ffffffffffff'].gone).toBeUndefined()
    expect(step(rec, 'volumes')).toMatchObject({ state: 'done', count: 2, bytes: 1_003_000_000 })
    expect(step(rec, 'containers')).toMatchObject({ state: 'done', count: 1 })
    expect(step(rec, 'network').state).toBe('skipped')
    expect(rec.snapshot).toMatchObject({ files: 3, verified: true })
    // the copy is readable back, holds the file, and not our marker
    const got = await digests(join(rec.snapshot!.path, 'scratch.tar'))
    expect([...got.files.keys()].sort()).toEqual(['./home/a b\nc', './home/hard', './home/notes.txt'])
    expect(existsSync(join(dockerDir(data), 'run', SID))).toBe(false)
    expect(existsSync(join(repo, 'node_modules'))).toBe(false)
    expect(entry()).toMatchObject({ state: 'removido', volumes: [], containers: [] })
    // by id, never by name; never a prune; node_modules before the volume that may matter
    const r = removed()
    expect(r.filter(a => a[0] !== 'volume').every(a => /^[0-9a-f]{12,}$/.test(a.at(-1)!))).toBe(true)
    expect(r.filter(a => a[0] === 'volume').map(a => a.at(-1))).toEqual([nm, scratch])
    expect(calls().flat()).not.toContain('prune')
    // again: nothing to do, and it says so
    expect((await clean()).ok).toBe(true)
  })

  test('the copy is finished and verified BEFORE any volume or container is removed', async () => {
    container('aaaaaaaaaaaa', 'ac', labels('cmd', 'ac'), { running: false })
    await clean()
    const c = calls()
    const tarAt = c.findIndex(a => a[0] === 'create' && a.at(-1)!.includes('exec tar'))
    expect(tarAt).toBeGreaterThan(0)
    expect(c.findIndex(a => a[0] === 'rm' && a.at(-1) === 'aaaaaaaaaaaa')).toBeGreaterThan(tarAt)
    expect(c.findIndex(a => a[0] === 'volume' && a[1] === 'rm')).toBeGreaterThan(tarAt)
    const tar = c[tarAt]!
    expect(tar[tar.indexOf('--user') + 1]).toBe(`${process.getuid!()}:${process.getgid!()}`)
    expect(tar.some(x => x.includes(`source=${scratch}`) && x.endsWith(',readonly'))).toBe(true)
  })
})

describe('what keeps an environment: nothing is removed, the state is given back', () => {
  const kept = async (code: string, over: Parameters<typeof clean>[0] = {}) => {
    const before = entry().state
    const { ok, rec } = await clean(over)
    expect(ok).toBe(false)
    expect(rec.state).toBe('refused')
    expect(rec.refusals.map(r => r.code)).toContain(code)
    expect(removed().filter(a => a[0] === 'volume' || a[0] === 'kill')).toEqual([])
    expect(entry().state).toBe(before)
    expect(existsSync(join(dockerDir(data), 'run', SID))).toBe(true)
  }
  const live = () => ({ execId: 'e', kind: 'cmd', launcherPid: process.pid, launcherStart: ownIdentity().start, containerAttempt: 'ac', startedAt: '', ttlSec: 1 })

  test('a command is running', async () => { setEntry(e => { e.execs.e = live() }); await kept('execucao_em_andamento') })
  test('an install is in flight', async () => { setEntry(e => { e.reservedGens = [0, 1]; e.reservedBy = ownIdentity() }); await kept('execucao_em_andamento') })
  test('an install nobody is named for', async () => { setEntry(e => { e.reservedGens = [0, 1] }); await kept('reserva_sem_dono') })
  test('another live process is cleaning it', async () => { setEntry(e => { e.state = 'limpando'; e.cleaner = ownIdentity(process.ppid) }); await kept('limpeza_em_andamento') })
  test('files on the host under a mount point', async () => { writeFileSync(join(repo, 'node_modules', 'mine'), 'x'); await kept('nm_host_nao_vazio') })
  test('a command could write node_modules', async () => { setEntry(e => { e.containers[1]!.nmWritable = true }); await kept('nm_contaminado') })
  test('Docker does not answer', async () => { setState(s => { s.down = true }); await kept('docker_inacessivel') })
  test('a container with our session label and no record of ours', async () => { container('bbbbbbbbbbbb', 'who', labels('cmd', 'who')); await kept('orfao_sem_registro') })
  test('a recorded attempt under another container id', async () => { container('bbbbbbbbbbbb', 'ac', labels('cmd', 'ac')); await kept('orfao_sem_registro') })
  test('a volume without our labels', async () => { setState(s => { s.volumes[nm].labels = {} }); await kept('volume_nao_nosso') })
  test('a volume of another session', async () => { setState(s => { s.volumes[nm].labels = labels('nm', 'an', 'other') }); await kept('volume_nao_nosso') })
  test('a volume whose marker is not ours', async () => { setState(s => { s.volumes[scratch].marker = '{}' }); await kept('volume_nao_nosso') })
  test('too big to copy', async () => { await kept('descartavel_grande', { snapshotMaxBytes: 1_000_000 }) })
  test('Docker cannot say how big it is', async () => { setState(s => { s.volumes[scratch].size = 'unknown' }); await kept('tamanho_desconhecido') })

  test('the shared download cache is not a session', async () => {
    withLedger(data, l => { l.sessions._machine = { ...emptySession(false, ''), state: 'pronto' } })
    expect((await clean({ sid: '_machine' })).rec.refusals[0]!.code).toBe('sessao_invalida')
    expect(calls()).toEqual([])
  })
})

describe('a cleanup that breaks half way', () => {
  test('a copy that fails removes no volume, leaves no half copy, and the next one finishes', async () => {
    setState(s => { s.volumes[scratch].dir = join(dir, 'nope') })
    const a = await clean()
    expect(a.ok).toBe(false)
    expect(step(a.rec, 'snapshot').state).toBe('failed')
    expect(Object.keys(st().volumes)).toContain(scratch)
    expect(existsSync(join(dockerDir(data), 'snapshots', SID, a.rec.id))).toBe(false)
    expect(entry().state).toBe('limpando') // no new command while it is half cleaned
    setState(s => { s.volumes[scratch].dir = vol })
    expect((await clean()).ok).toBe(true)
  })
  test('a volume Docker will not remove: failed, said, not marked removed', async () => {
    setState(s => { s.volumeRmFails = true })
    const { ok, rec } = await clean()
    expect(ok).toBe(false)
    expect(step(rec, 'volumes').state).toBe('failed')
    expect(entry().state).toBe('limpando')
  })
  test('a cleaner that died is taken over', async () => {
    setEntry(e => { e.state = 'limpando'; e.cleaner = DEAD })
    expect((await clean()).ok).toBe(true)
  })
})

describe('paths stay inside our folders', () => {
  test('a run folder that is a link to somewhere else is not followed', async () => {
    const out = join(dir, 'outside'); mkdirSync(out); writeFileSync(join(out, 'keep'), 'x')
    rmSync(join(dockerDir(data), 'run', SID), { recursive: true }); symlinkSync(out, join(dockerDir(data), 'run', SID))
    const { ok, rec } = await clean()
    expect(ok).toBe(false)
    expect(step(rec, 'cache').state).toBe('failed')
    expect(readdirSync(out)).toEqual(['keep'])
  })
  test('a copies folder that is a link is refused, and the volume stays', async () => {
    const out = join(dir, 'outside'); mkdirSync(out)
    symlinkSync(out, join(dockerDir(data), 'snapshots'))
    const { ok, rec } = await clean()
    expect(ok).toBe(false)
    expect(step(rec, 'snapshot').state).toBe('failed')
    expect(readdirSync(out)).toEqual([])
    expect(Object.keys(st().volumes)).toContain(scratch)
  })
  test('a mount point that became a link, one no slot of the worktree has, and one of an unverified folder are left alone', async () => {
    const out = join(dir, 'outside'); mkdirSync(out)
    rmSync(join(repo, 'node_modules'), { recursive: true }); symlinkSync(out, join(repo, 'node_modules'))
    setEntry(e => { e.mountpoints = [join(repo, 'node_modules'), out] })
    expect((await clean()).ok).toBe(true)
    expect(existsSync(out)).toBe(true)
  })
  test('without a verified worktree no folder of the project is touched', async () => {
    expect((await clean({ root: undefined })).ok).toBe(true)
    expect(existsSync(join(repo, 'node_modules'))).toBe(true)
  })
  for (const at of ['docker', 'docker/run', 'docker/opt', 'docker/ledger.json', 'docker/install-id']) test(`${at} replaced by a link: refused before Docker or the target is touched`, async () => {
    const out = join(dir, 'outside'), p = join(data, at)
    if (existsSync(p)) renameSync(p, out); else mkdirSync(out)
    symlinkSync(out, p)
    const shot = () => spawnSync('sh', ['-c', `if [ -d '${out}' ]; then cd '${out}' && find . -type f -exec sha256sum {} + | sort; else sha256sum '${out}'; fi; ls -lR '${out}'`], { encoding: 'utf8' }).stdout
    const before = shot()
    const rec = new CleanupLog(data, { kind: 'session', id: SID }, 'request')
    expect(await cleanDockerSession({ dataDir: data, sid: SID, env: env(), log: rec, root: repo }).catch(() => false)).toBe(false)
    expect(shot()).toBe(before)
    expect(removed()).toEqual([])
  })
  test('another live run over the same worktree keeps the mount point', async () => {
    withLedger(data, l => { l.sessions.other = { ...emptySession(false, ''), state: 'pronto', root: repo, execs: { e: { execId: 'e', kind: 'cmd', launcherPid: process.pid, launcherStart: ownIdentity().start, containerAttempt: 'x', startedAt: '', ttlSec: 1 } } } })
    expect((await clean()).ok).toBe(true)
    expect(existsSync(join(repo, 'node_modules'))).toBe(true)
  })
})

describe('a throwaway (per-run) environment', () => {
  test('keeps no copy; abandoned only when its launcher is provably gone', async () => {
    setEntry(e => { e.perRun = true; e.owner = DEAD })
    expect(abandonedRun(entry(), Date.now())).toBe(true)
    const { ok, rec } = await clean()
    expect(ok).toBe(true)
    expect(rec.snapshot).toBeUndefined()
    expect(abandonedRun(entry(), Date.now())).toBe(false) // already removed
    const e = { ...emptySession(true, new Date().toISOString()), state: 'pronto' as const }
    expect(abandonedRun({ ...e, owner: ownIdentity() }, Date.now())).toBe(false)
    expect(abandonedRun(e, Date.now())).toBe(false)
    expect(abandonedRun(e, Date.now() + 25 * 3_600_000)).toBe(true)
    expect(abandonedRun({ ...e, perRun: false, owner: DEAD }, Date.now())).toBe(false)
  })
  test('a host node_modules filled meanwhile does not hold it, and is not removed', async () => {
    setEntry(e => { e.perRun = true }); writeFileSync(join(repo, 'node_modules', 'mine'), 'x')
    expect(ledgerRefusals(entry())).toEqual([])
    expect((await clean()).ok).toBe(true)
    expect(existsSync(join(repo, 'node_modules', 'mine'))).toBe(true)
  })
})

describe('time', () => {
  test('copies go after 14 days, only finished ones of ours; removed rows leave the ledger', async () => {
    const base = join(dockerDir(data), 'snapshots', SID), now = Date.now()
    const mk = (id: string, at: number | null) => { mkdirSync(join(base, id), { recursive: true }); if (at !== null) writeFileSync(join(base, id, 'manifest.json'), JSON.stringify({ version: 1, sid: SID, createdAt: new Date(at).toISOString() })) }
    mk('old', now - SNAPSHOT_KEEP_MS - 1000); mk('new', now - SNAPSHOT_KEEP_MS + 60_000); mk('foreign', null)
    setEntry(e => { e.state = 'removido'; e.removedAt = new Date(now - 31 * 86_400_000).toISOString() })
    withLedger(data, l => { l.sessions.recent = { ...emptySession(false, ''), state: 'removido', removedAt: new Date(now - 86_400_000).toISOString() } })
    expect(await expireDocker(data, now)).toBe(1)
    expect(readdirSync(base).sort()).toEqual(['foreign', 'new'])
    expect(Object.keys(readLedger(data).sessions)).toEqual(['recent'])
  })
  test('a volume with our label that no record names is listed, not removed', async () => {
    setState(s => { s.volumes.stray = { labels: labels('scratch', 'zz', 'gone'), createdAt: '' } })
    expect(await unrecorded(data, env())).toEqual(['stray'])
    expect(Object.keys(st().volumes)).toContain('stray')
  })
})

describe('tar-verify: only a whole, matching archive is a copy', () => {
  const tar = (args: string[], cwd = vol) => { const p = join(dir, 'a.tar'); spawnSync('tar', ['-cf', p, ...args], { cwd }); return p }
  test('gnu and pax archives, long names, hard links', async () => {
    const long = join(vol, 'd'.repeat(120), 'e'.repeat(120)); mkdirSync(long, { recursive: true }); writeFileSync(join(long, 'ç'), 'x')
    for (const f of ['gnu', 'pax', 'posix']) {
      const { files } = await digests(tar([`--format=${f}`, '.']))
      const list = spawnSync('sh', ['-c', 'find . -type f -print0 | xargs -0 -r sha256sum -z --'], { cwd: vol }).stdout
      expect(copyProblem(parseManifest(list), files)).toBeNull()
      expect(files.size).toBe(5)
    }
  })
  test('cut short, a flipped header, a missing end', async () => {
    const p = tar(['.']); const b = readFileSync(p)
    writeFileSync(p, b.subarray(0, 700)); expect(digests(p)).rejects.toThrow('cut short')
    const c = Buffer.from(b); c[3]! ^= 1; const q = join(dir, 'q.tar'); writeFileSync(q, c); expect(digests(q)).rejects.toThrow('checksum')
    const r = join(dir, 'r.tar'); writeFileSync(r, b.subarray(0, Math.floor(b.indexOf(Buffer.alloc(1024), 1024) / 512) * 512)); expect(digests(r)).rejects.toThrow()
  })
  test('a file missing, changed or extra is a problem', () => {
    const m = new Map([['a', '1'], ['b', '2']])
    expect(copyProblem(m, new Map([['a', '1']]))).toContain('missing')
    expect(copyProblem(m, new Map([['a', '1'], ['b', '3']]))).toContain('differs')
    expect(copyProblem(m, new Map([...m, ['c', '4']]))).toContain('not in the volume')
    expect(copyProblem(m, m)).toBeNull()
    expect(() => parseManifest(Buffer.from('junk'))).toThrow()
  })
})

describe('a container is removed only by proof of who made it', () => {
  const theirs = () => st().containers['f0f0f0f0f0f0']
  for (const [name, lab] of [['no labels', {}], ['our session, another attempt', null]] as const) test(`the name of our reader was taken by a container with ${name}: it stays, and the cleanup says so`, async () => {
    setState(s => { s.nameTaken = 'read'; s.takenLabels = lab ?? labels('read', 'somebody') })
    const { ok, rec } = await clean()
    expect(ok).toBe(false)
    expect(theirs().gone).toBeUndefined()
    expect(calls().some(a => a[0] === 'rm' && a.at(-1) === 'f0f0f0f0f0f0')).toBe(false)
    expect(rec.refusals[0]!.detail).toContain('not proven ours')
  })
  test('the id Docker answers belongs to another attempt: never started, never removed', async () => {
    setState(s => { s.tamper = { attempt: 'somebody', kind: 'read' } })
    const { ok } = await clean()
    expect(ok).toBe(false)
    expect(calls().filter(a => a[0] === 'rm' || a[0] === 'start')).toEqual([])
  })
})

describe('the reservation of an install ends with the install', () => {
  const RESERVE = `import { reserveGenerations } from ${JSON.stringify(join(import.meta.dir, 'ledger.ts'))}; console.log(JSON.stringify(reserveGenerations(process.argv[1], process.argv[2], [1, 2]))); setInterval(() => {}, 1000)`
  const install = async (sid: string) => {
    const p = Bun.spawn([process.execPath, '-e', RESERVE, data, sid], { stdout: 'pipe', stderr: 'inherit' })
    const { value } = await p.stdout.getReader().read()
    expect(JSON.parse(new TextDecoder().decode(value))).toEqual({ ok: true })
    return p
  }
  test('killed mid-install: held while it lives, free once it is gone, for the envelope and for the cleanup', async () => {
    const a = await install(SID), b = await install('b')
    try {
      expect(entry().reservedBy!.pid).toBe(a.pid)
      expect(reserveGenerations(data, 'c', [1, 2])).toMatchObject({ ok: false })
      expect((await clean()).rec.refusals[0]).toMatchObject({ code: 'execucao_em_andamento', detail: 'an install is in flight' })
      a.kill('SIGKILL'); await a.exited
      expect(reserveGenerations(data, 'c', [1, 2])).toEqual({ ok: true })
      expect([entry().reservedGens, entry('b').reservedGens]).toEqual([[], [1, 2]])
      expect((await clean()).ok).toBe(true)
    } finally { a.kill('SIGKILL'); b.kill('SIGKILL'); await b.exited }
  })
  test('one whose owner cannot be judged, or that names nobody, is held whatever its age, and says why; the next install of the session ends it', async () => {
    const e = { ...emptySession(false, ''), reservedGens: [1, 2] }
    expect([reservationHeld({ ...e, reservedBy: { ...DEAD, ns: 'pid:[1]' } }), reservationHeld(e), reservationHeld({ ...e, reservedAt: '2001-01-01T00:00:00Z' })]).toEqual([true, true, true])
    setEntry(x => { x.reservedGens = [1, 2]; x.reservedAt = '2001-01-01T00:00:00Z' })
    settleInstalls(data)
    expect(entry().reservedGens).toEqual([1, 2])
    expect((await clean()).rec.refusals[0]).toMatchObject({ code: 'reserva_sem_dono' })
    reserveGenerations(data, 'b', [1, 2])
    const full = reserveGenerations(data, 'c', [1, 2])
    expect('reason' in full && full.reason).toContain(`${SID}: g1,g2 (reserved by an older version, owner unknown)`)
    releaseGenerations(data, 'b')
    expect(reserveGenerations(data, SID, [3, 4])).toEqual({ ok: true }); releaseGenerations(data, SID)
    expect([entry().reservedGens, (await clean()).ok]).toEqual([[], true])
  })
})
