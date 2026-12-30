/**
 * DOCKER.AMBIENTES slice 0 — the sweep of what `agentop run` left behind when it could not clean up itself (SIGKILL,
 * OOM, a machine that went down). Runs when the server starts and periodically, only with `docker-env` on.
 *
 * What may be removed, and the proof that it is ours and unused:
 *  - a REGISTERED run whose launcher is provably dead (pid + start time + boot + pid namespace) and whose home carries
 *    the mark its launcher wrote (`RUN_MARKER`: run id, name, inode). Its processes are found by the run's own HOME;
 *  - a run's home, temp or control directory that no registration names: the same mark, its launcher dead, older than a
 *    day, and its path in no process's cwd, environment or arguments.
 * A name, an age or an owner is never the proof. "Could not tell" and "could not read" keep, and the reason goes to the
 * history. Inside a throwaway nothing is removed at all: its /tmp and pids are not the machine's.
 */
import { lstatSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { featureOn } from '@agentistics/core'
import { hiddenUsers, launcherVerdict, readStates, realDataDir, runKept, runPaths, runTmpRoots, stateRoot, stopState, type ThrowawayState } from '../cli-run'
import type { CleanupRecord } from './record'
import { CleanupLog, processVerdict, readCleanups, readRunMarker, recordRefusal, removeConfined, type ProcView } from './store'
import { seenNow, type Seen } from './unread'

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
  /** `docker-env`. Off, the sweep does not exist: nothing is read, listed or removed. */
  flag: boolean
  /** Where the short per-run temp and control directories live. */
  tmpRoots: string[]
  /** This user's processes, and which of them could not be read; null = there is no reading them here. */
  processes: Seen['processes']
  units: Seen['units']
  uid: number
}

export function defaultRunSweepDeps(dataDir: string | null): RunSweepDeps {
  const uid = process.getuid?.() ?? -1
  return { env: process.env, now: Date.now(), dataDir, flag: featureOn('docker-env'), tmpRoots: runTmpRoots(uid), ...seenNow, uid }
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
  if (!d.flag) return out
  let seen: ProcView | null | undefined
  const view = () => seen === undefined ? (seen = d.processes()) : seen
  const root = stateRoot()
  const named = new Set<string>()
  const registered = async (s: ThrowawayState) => {
    for (const p of [s.home, s.tmp, s.ctl]) if (typeof p === 'string') named.add(p)
    const p = runPaths(s, d.tmpRoots)
    const why = 'refused' in p ? p.refused : runKept(s, p, view(), d.units)
    if ('refused' in p || why) {
      const path = 'refused' in p ? String(s.home) : p.home
      out.kept.push({ path, why: why! })
      // A run that is simply alive is not news; one that is over and stays is.
      if (!out.dryRun && launcherVerdict(s) === 'dead') recordRefusal(d.dataDir, { kind: 'run', id: basename(path).slice(0, 60), label: String(s.name).slice(0, 60) }, 'sweep', [{ code: 'sem_prova', detail: why! }])
      return
    }
    out.targets.push({ kind: 'run', path: p.home })
    if (!out.dryRun) { const r = await stopState(s, 'sweep', d); if (r) out.cleaned.push(r) }
  }
  // One registration that makes no sense is kept and said; it never stops the ones after it.
  for (const s of readStates()) await registered(s).catch(e => { out.kept.push({ path: String(s?.name), why: `the registration could not be judged: ${String((e as Error)?.message).slice(0, 120)}` }) })
  const homes = list(root).filter(n => /-[A-Za-z0-9]{6}$/.test(n) && !n.endsWith('.json')).map(n => join(root, n))
  const temps = d.tmpRoots.flatMap(r => list(r).filter(n => /^agr-(ctl-)?([A-Za-z0-9]{1,12}-)?[A-Za-z0-9]{6}$/.test(n)).map(n => join(r, n)))
  const old = [...homes.map(path => ({ kind: 'home' as const, path })), ...temps.map(path => ({ kind: 'tmp' as const, path }))]
    .filter(t => !named.has(t.path) && oldOwnDir(t.path, d))
  const why = (t: { kind: 'home' | 'tmp'; path: string }): string | null => {
    const m = readRunMarker(t.path, d.uid)
    if (!m || (m.kind === 'home') !== (t.kind === 'home')) return 'it does not carry the mark of a run of ours'
    const verdict = processVerdict(m.launcher)
    if (verdict !== 'dead') return verdict === 'alive' ? 'the run that made it is alive' : 'cannot tell whether the run that made it is alive'
    const v = view()
    return v?.readable.some(x => x.text.includes(t.path)) ? 'a process still uses it' : hiddenUsers(m.run, [t.path], v, d.units)
  }
  const free = old.filter(t => { const w = why(t); if (w) out.kept.push({ path: t.path, why: w }); return !w })
  const stay = out.kept.filter(k => old.some(t => t.path === k.path))
  const target = { kind: 'run' as const, id: 'leftovers', label: 'leftovers of runs that crashed' }
  out.targets.push(...free)
  if (out.dryRun) return out
  const refusals = [...new Set(stay.map(k => k.why))].map(w => ({ code: 'sem_prova', detail: `${stay.filter(k => k.why === w).map(k => basename(k.path)).sort().slice(0, 5).join(', ')}: ${w}` }))
  if (!free.length) { recordRefusal(d.dataDir, target, 'sweep', refusals); return out }
  const log = new CleanupLog(d.dataDir, target, 'sweep', {
    gates: 'a throwaway keeps nothing', snapshot: 'a throwaway keeps nothing', processes: 'none uses them', containers: 'not a Docker environment',
    volumes: 'not a Docker environment', network: 'none was held', worktree: 'the run never owns one',
  })
  log.step('cache', { state: 'running' })
  const failed: string[] = []
  for (const t of free) {
    // Asked again, of the processes as they are now: the removals before this one took their time.
    seen = undefined
    if (why(t)) failed.push(t.path)
    else await removeConfined(dirname(t.path), basename(t.path)).catch(() => { failed.push(t.path) })
  }
  log.step('cache', failed.length ? { state: 'failed', count: free.length - failed.length, detail: `could not remove ${failed.length}` } : { state: 'done', count: free.length, ...(refusals.length ? { detail: `kept ${stay.length}: ${refusals.map(r => r.detail).join('; ')}`.slice(0, 300) } : {}) })
  log.step('verify', { state: failed.length ? 'failed' : 'done' })
  out.cleaned.push(log.finish())
  return out
}
