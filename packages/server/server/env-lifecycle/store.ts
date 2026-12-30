/**
 * DOCKER.AMBIENTES slice 0 — the cleanup records on disk: `<dataDir>/cleanups/<id>.json`, one file per cleanup, 0600,
 * written whole and renamed. One file each (not one book) because several processes clean at once: the launcher that
 * ends a run, the server's sweep and `agentop env clean`; no writer ever rewrites another one's record.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { expiredRecords, finishRecord, newSteps, procVerdict, setStep, type CleanupRecord, type CleanupStep, type CleanupStepId, type CleanupTrigger, type ProcIdentity, type ProcNow, type ProcVerdict } from './record'
import { parseStat, procReader } from '../docker-env/session-proof'

export const cleanupsDir = (dataDir: string) => join(dataDir, 'cleanups')
/**
 * `<base>/<rel>` with `base` resolved, or null when any piece of `rel` is a symlink or climbs out. Everything the
 * lifecycle writes or removes passes here, so a link planted in our folders never leads a cleanup outside them.
 */
export function confined(base: string, rel: string): string | null {
  const parts = rel.split('/')
  if (parts.some(p => !p || p === '.' || p === '..')) return null
  let cur: string
  try { cur = realpathSync(base) } catch { return null }
  for (const p of parts) {
    cur = join(cur, p)
    try { if (lstatSync(cur).isSymbolicLink()) return null } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null }
  }
  return cur
}

/** `confined`, for a writer: the path to write to, or a throw BEFORE anything is opened, created or removed. */
export function ourPath(base: string, rel: string): string {
  const p = confined(base, rel)
  if (!p) throw new Error(`${join(base, rel)} is or crosses a symbolic link: refused`)
  return p
}

/** The synchronous removal, for a `finally`: true when nothing is left there. A link is never followed, and never thrown about. */
export function dropConfined(base: string, rel: string): boolean {
  const p = confined(base, rel)
  if (!p) return false
  try { rmSync(p, { recursive: true, force: true }); return true } catch { return false }
}

/** Remove one path under `base`. Throws when it is not really there under it, or could not be removed. */
export async function removeConfined(base: string, rel: string): Promise<void> {
  const p = confined(base, rel)
  if (!p) throw new Error(`${join(base, rel)} is or crosses a symbolic link: not removed`)
  await rm(p, { recursive: true, force: true })
}

/**
 * PROVENANCE. A directory a run creates carries this file, written by the launcher right after `mkdtemp`: which run, what
 * the directory is for, its own name and inode, and the launcher that made it. A name, an age or an owner uid is never
 * proof that a directory is ours; without a marker that matches the directory it sits in, a sweep keeps it.
 */
export const RUN_MARKER = '.agentop-run'
export type MarkedKind = 'home' | 'tmp' | 'ctl'
export interface RunMarker { v: 1; run: string; kind: MarkedKind; dir: string; ino: number; launcher: ProcIdentity }

/** Sign a directory we have just created. `wx`: a file already there is somebody else's and is never replaced. */
export function markRunDir(path: string, kind: MarkedKind, run: string): void {
  const dir = ourPath(dirname(path), basename(path))
  const marker: RunMarker = { v: 1, run, kind, dir: basename(dir), ino: lstatSync(dir).ino, launcher: ownIdentity() }
  writeFileSync(join(dir, RUN_MARKER), JSON.stringify(marker), { flag: 'wx', mode: 0o600 })
}

/** The marker of a directory of ours, or null: absent, a link, another user's, malformed, or written for another directory. */
export function readRunMarker(path: string, uid = process.getuid?.() ?? -1): RunMarker | null {
  try {
    const st = lstatSync(path), file = join(path, RUN_MARKER), f = lstatSync(file)
    if (!st.isDirectory() || !f.isFile() || f.uid !== uid || f.size > 4096) return null
    const m = JSON.parse(readFileSync(file, 'utf8')) as RunMarker
    if (m?.v !== 1 || typeof m.run !== 'string' || !['home', 'tmp', 'ctl'].includes(m.kind) || !m.launcher) return null
    return m.dir === basename(path) && m.ino === st.ino ? m : null
  } catch { return null }
}

export const RECORDS_MAX = { run: 50, session: 100 }
const SAFE_ID = /^cl-[a-z0-9-]{1,60}$/

const text = (read: () => string): string | null => { try { return read().trim() || null } catch { return null } }
const here = () => ({
  boot: text(() => readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')),
  ns: text(() => readlinkSync('/proc/self/ns/pid')),
})

export const ownIdentity = (pid = process.pid): ProcIdentity => ({ pid, start: procReader()(pid)?.start ?? null, ...here() })

const GONE = new Set(['ENOENT', 'ESRCH'])
/** The kernel saying "no such thing", as opposed to a read that failed and therefore proves nothing. */
export const isGone = (e: unknown): boolean => GONE.has((e as NodeJS.ErrnoException)?.code ?? '')

/** One pid as `/proc` shows it now. Only ENOENT/ESRCH is "no such process". */
export function procNow(pid: number, procRoot = '/proc'): ProcNow {
  try { return parseStat(readFileSync(`${procRoot}/${pid}/stat`, 'utf8')) ?? 'unreadable' } catch (e) { return isGone(e) ? null : 'unreadable' }
}

/** What `/proc` shows of the processes of one user, and which of them could not be read. */
export interface ProcView {
  readable: { pid: number; cwd: string; text: string }[]
  /** A process of this user whose cwd, environment or arguments the kernel would not show. `start` = null: not even when it began. */
  unreadable: { pid: number; start: number | null }[]
}

/**
 * Every process of `uid` except this one, or null when there is no reading them at all (another OS, no `/proc`). A process
 * that is GONE is skipped; one that could not be read is listed as such, so a caller never takes it for "uses nothing".
 * Other users' processes are out of reach by design: they are not of our runs, which never change user.
 */
export function processView(uid = process.getuid?.() ?? -1, procRoot = '/proc'): ProcView | null {
  if (process.platform !== 'linux') return null
  let pids: string[]
  try { pids = readdirSync(procRoot).filter(n => /^\d+$/.test(n)) } catch { return null }
  const out: ProcView = { readable: [], unreadable: [] }
  for (const n of pids) {
    const pid = Number(n)
    if (pid === process.pid) continue
    let start: number | null = null
    try {
      const owner = /^Uid:\s+(\d+)/m.exec(readFileSync(`${procRoot}/${n}/status`, 'utf8'))
      if (owner && Number(owner[1]) !== uid) continue
      const now = procNow(pid, procRoot)
      if (now === null) continue
      start = now === 'unreadable' ? null : now.start
      const cwd = readlinkSync(`${procRoot}/${n}/cwd`)
      const text = [cwd, ...['environ', 'cmdline'].map(f => readFileSync(`${procRoot}/${n}/${f}`, 'utf8'))].join('\0')
      if (!owner) throw new Error('no owner')
      out.readable.push({ pid, cwd, text })
    } catch (e) { if (!isGone(e)) out.unreadable.push({ pid, start }) }
  }
  return out
}

/** Unreadable processes that may belong to what `since` started: any that began before it, on the same boot, cannot. */
export function mayBelong(view: ProcView, since: Pick<ProcIdentity, 'start' | 'boot'>): number {
  if (since.boot && here().boot && since.boot !== here().boot) return 0
  return view.unreadable.filter(p => p.start === null || since.start === null || p.start >= since.start).length
}

/** When a process began, in epoch ms, from its start ticks; null when the boot time cannot be read. */
export function startedAtMs(start: number | null): number | null {
  if (start === null) return null
  try { const m = /^btime (\d+)/m.exec(readFileSync('/proc/stat', 'utf8')); return m ? Number(m[1]) * 1000 + start * 10 : null } catch { return null }
}

/** Off Linux there is no start time: the pid alone answers, and a pid that exists is believed alive. */
export function processVerdict(p: ProcIdentity | undefined): ProcVerdict {
  if (!p) return 'unknown'
  if (process.platform === 'linux') return procVerdict(p, here(), procNow(p.pid))
  try { process.kill(p.pid, 0); return 'alive' } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' ? 'alive' : 'dead' }
}

function write(dataDir: string, r: CleanupRecord): void {
  if (!SAFE_ID.test(r.id)) throw new Error('not a cleanup record id')
  mkdirSync(ourPath(dataDir, 'cleanups'), { recursive: true, mode: 0o700 })
  // `wx` with a random name: a file or link planted at the temp path makes the write fail, it is never followed.
  const tmp = ourPath(dataDir, `cleanups/.${r.id}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(tmp, JSON.stringify(r), { flag: 'wx', mode: 0o600 })
  renameSync(tmp, ourPath(dataDir, `cleanups/${r.id}.json`))
}

/** Newest first. A `running` record whose cleaner is gone reads `interrupted`. */
export function readCleanups(dataDir: string, verdict: (p: ProcIdentity) => ProcVerdict = processVerdict): CleanupRecord[] {
  let names: string[]
  try { names = readdirSync(cleanupsDir(dataDir)) } catch { return [] }
  const out: CleanupRecord[] = []
  for (const n of names) {
    const id = n.slice(0, -5)
    if (!n.endsWith('.json') || !SAFE_ID.test(id)) continue
    try {
      const file = confined(dataDir, `cleanups/${n}`)
      if (!file) continue
      const r = JSON.parse(readFileSync(file, 'utf8')) as CleanupRecord
      // The id is the file's name. What the JSON claims is never used to build a path; a record that disagrees is not ours.
      if (!r || r.id !== id || !Array.isArray(r.steps) || !Array.isArray(r.refusals) || !r.target || typeof r.startedAt !== 'string') continue
      out.push(r.state === 'running' && verdict(r.cleaner) === 'dead' ? { ...r, state: 'interrupted' } : r)
    } catch { /* half a file or gone */ }
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

export function pruneCleanups(dataDir: string): void {
  for (const id of expiredRecords(readCleanups(dataDir), RECORDS_MAX)) {
    const file = SAFE_ID.test(id) ? confined(dataDir, `cleanups/${id}.json`) : null
    if (file) rmSync(file, { force: true })
  }
}

/**
 * An environment that stayed, and why, in the history the screen and the CLI read. The same answer again (every sweep asks)
 * adds nothing: the record already there stands. Null when there is nowhere to write it.
 */
export function recordRefusal(dataDir: string | null, target: CleanupRecord['target'], trigger: CleanupTrigger, refusals: CleanupRecord['refusals']): CleanupRecord | null {
  if (!dataDir || !refusals.length) return null
  const last = readCleanups(dataDir).find(r => r.target.kind === target.kind && r.target.id === target.id)
  if (last?.state === 'refused' && JSON.stringify(last.refusals) === JSON.stringify(refusals)) return last
  const log = new CleanupLog(dataDir, target, trigger)
  for (const r of refusals) log.refuse(r.code, r.detail)
  return log.finish()
}

/**
 * The one writer of a record while its cleanup runs. Every step change is on disk before the next one starts, so a
 * reader polling it sees real progress. A disk that refuses the record never stops the cleanup itself.
 */
export class CleanupLog {
  record: CleanupRecord
  constructor(private readonly dataDir: string | null, target: CleanupRecord['target'], trigger: CleanupTrigger, skip: Partial<Record<CleanupStepId, string>> = {}) {
    this.record = {
      id: `cl-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`, target, trigger,
      startedAt: new Date().toISOString(), state: 'running', cleaner: ownIdentity(), refusals: [], steps: newSteps(skip),
    }
    this.save()
  }
  private save() { if (this.dataDir) try { write(this.dataDir, this.record) } catch { /* the record is a report, never a gate */ } }
  step(id: CleanupStepId, patch: Partial<Omit<CleanupStep, 'id'>>) { this.record = setStep(this.record, id, patch); this.save() }
  refuse(code: string, detail: string) { this.record = { ...this.record, refusals: [...this.record.refusals, { code, detail }] }; this.save() }
  snapshot(s: NonNullable<CleanupRecord['snapshot']>) { this.record = { ...this.record, snapshot: s }; this.save() }
  finish(): CleanupRecord {
    this.record = finishRecord(this.record, new Date().toISOString())
    this.save()
    if (this.dataDir) try { pruneCleanups(this.dataDir) } catch { /* next time */ }
    return this.record
  }
}
