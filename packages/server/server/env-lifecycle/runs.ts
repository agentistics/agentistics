/**
 * DOCKER.AMBIENTES slice 0 — the sweep of what `agentop run` left behind when it could not clean up itself (SIGKILL,
 * OOM, a machine that went down). Runs when the server starts and periodically, not only when another run begins.
 *
 * What may be removed, and the proof that it is ours and unused:
 *  - a REGISTERED run whose launcher is provably dead (pid + start time + boot + pid namespace). Its processes are
 *    found by the run's own HOME in their environment, never by name;
 *  - a home under the run registry that no registration names, older than a day, that no process uses;
 *  - `/tmp/agr-*` and `agr-ctl-*` directories of this user that no registration names, older than a day, whose path
 *    appears in no process's environment or arguments.
 * "Could not tell" keeps. Inside a throwaway nothing is removed at all: its /tmp and pids are not the machine's.
 */
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { launcherVerdict, readStates, realDataDir, stateRoot, stopState } from '../cli-run'
import type { CleanupRecord } from './record'
import { CleanupLog, readCleanups, removeConfined } from './store'

export const ORPHAN_MIN_AGE_MS = 24 * 3600_000

export interface RunSweep {
  dryRun: boolean
  /** One per run or leftover removed (empty on a dry run). */
  cleaned: CleanupRecord[]
  /** What would be / was removed, by path. */
  targets: { kind: 'run' | 'home' | 'tmp'; path: string }[]
  kept: { path: string; why: string }[]
}

export interface RunSweepDeps {
  env: Record<string, string | undefined>
  now: number
  dataDir: string | null
  /** Where the short per-run temp and control directories live. */
  tmpRoots: string[]
  /** `cwd`, `environ` and `cmdline` of every process of this user, or null when they cannot be read. */
  processText: () => string[] | null
  uid: number
}

function linuxProcessText(): string[] | null {
  if (process.platform !== 'linux') return null
  let pids: string[]
  try { pids = readdirSync('/proc').filter(n => /^\d+$/.test(n)) } catch { return null }
  const out: string[] = []
  for (const pid of pids) try { out.push(readlinkSync(`/proc/${pid}/cwd`)) } catch { /* gone or another user's */ }
  for (const pid of pids) for (const f of ['environ', 'cmdline']) { try { out.push(readFileSync(`/proc/${pid}/${f}`, 'utf8')) } catch { /* gone or another user's */ } }
  return out
}

export function defaultRunSweepDeps(dataDir: string | null): RunSweepDeps {
  const uid = process.getuid?.() ?? -1
  return { env: process.env, now: Date.now(), dataDir, tmpRoots: ['/tmp', ...(uid >= 0 ? [`/run/user/${uid}`] : [])], processText: linuxProcessText, uid }
}

export const cleanupsNow = (): CleanupRecord[] => readCleanups(realDataDir())

let sweeping: Promise<unknown> = Promise.resolve()
/** The sweep on this machine's real data dir; one at a time in this process (the boot timer and a person may both ask). */
export function sweepRunsNow(opts: { dryRun?: boolean } = {}): Promise<RunSweep> {
  const r = sweeping.then(() => sweepRuns(opts, defaultRunSweepDeps(realDataDir())))
  sweeping = r.catch(() => {})
  return r
}

/** A real directory of ours (never a symlink) older than `ORPHAN_MIN_AGE_MS`. */
function oldOwnDir(path: string, d: RunSweepDeps): boolean {
  try { const st = lstatSync(path); return st.isDirectory() && !st.isSymbolicLink() && st.uid === d.uid && d.now - Math.max(st.mtimeMs, st.ctimeMs) >= ORPHAN_MIN_AGE_MS } catch { return false }
}

const list = (dir: string): string[] => { try { return readdirSync(dir) } catch { return [] } }

export async function sweepRuns(opts: { dryRun?: boolean } = {}, d: RunSweepDeps = defaultRunSweepDeps(null)): Promise<RunSweep> {
  const out: RunSweep = { dryRun: opts.dryRun === true || !!d.env.AGENTISTICS_THROWAWAY, cleaned: [], targets: [], kept: [] }
  const root = stateRoot()
  const named = new Set<string>()
  for (const s of readStates()) {
    if (!s || typeof s.name !== 'string' || typeof s.home !== 'string') continue
    for (const p of [s.home, s.tmp, s.ctl]) if (p) named.add(p)
    if (!s.home.startsWith(root + '/') || s.home.slice(root.length + 1).includes('/') || s.home.includes('..')) { out.kept.push({ path: s.home, why: 'the home is not in the run registry' }); continue }
    if (s.unit && !/^agentistics-throwaway-[A-Za-z0-9_.-]+\.scope$/.test(s.unit)) { out.kept.push({ path: s.home, why: 'the systemd unit is not a run unit' }); continue }
    const verdict = launcherVerdict(s)
    if (verdict !== 'dead') { out.kept.push({ path: s.home, why: verdict === 'alive' ? 'the run is alive' : 'cannot tell whether its launcher is alive' }); continue }
    out.targets.push({ kind: 'run', path: s.home })
    if (!out.dryRun) out.cleaned.push(await stopState(s, 'sweep'))
  }
  const homes = list(root).filter(n => /-[A-Za-z0-9]{6}$/.test(n) && !n.endsWith('.json')).map(n => join(root, n))
  const temps = d.tmpRoots.flatMap(r => list(r).filter(n => /^agr-(ctl-)?([A-Za-z0-9]{1,12}-)?[A-Za-z0-9]{6}$/.test(n)).map(n => join(r, n)))
  const old = [...homes.map(path => ({ kind: 'home' as const, path })), ...temps.map(path => ({ kind: 'tmp' as const, path }))]
    .filter(t => !named.has(t.path) && oldOwnDir(t.path, d))
  if (!old.length) return out
  const text = d.processText()
  if (!text) { for (const t of old) out.kept.push({ path: t.path, why: 'cannot read which processes use it' }); return out }
  const free = old.filter(t => { const used = text.some(x => x.includes(t.path)); if (used) out.kept.push({ path: t.path, why: 'a process still uses it' }); return !used })
  out.targets.push(...free)
  if (out.dryRun || !free.length) return out
  const log = new CleanupLog(d.dataDir, { kind: 'run', id: 'leftovers', label: 'leftovers of runs that crashed' }, 'sweep', {
    gates: 'a throwaway keeps nothing', snapshot: 'a throwaway keeps nothing', processes: 'none uses them', containers: 'not a Docker environment',
    volumes: 'not a Docker environment', network: 'none was held', worktree: 'the run never owns one',
  })
  log.step('cache', { state: 'running' })
  const failed: string[] = []
  for (const t of free) await removeConfined(dirname(t.path), basename(t.path)).catch(() => { failed.push(t.path) })
  log.step('cache', failed.length ? { state: 'failed', count: free.length - failed.length, detail: `could not remove ${failed.length}` } : { state: 'done', count: free.length })
  log.step('verify', { state: failed.length ? 'failed' : 'done' })
  out.cleaned.push(log.finish())
  return out
}
