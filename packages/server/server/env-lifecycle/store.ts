/**
 * DOCKER.AMBIENTES slice 0 — the cleanup records on disk: `<dataDir>/cleanups/<id>.json`, one file per cleanup, 0600,
 * written whole and renamed. One file each (not one book) because several processes clean at once: the launcher that
 * ends a run, the server's sweep and `agentop env clean`; no writer ever rewrites another one's record.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { expiredRecords, finishRecord, newSteps, procVerdict, setStep, type CleanupRecord, type CleanupStep, type CleanupStepId, type CleanupTrigger, type ProcIdentity, type ProcVerdict } from './record'
import { procReader } from '../docker-env/session-proof'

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

/** Remove one path under `base`. Throws when it is not really there under it, or could not be removed. */
export async function removeConfined(base: string, rel: string): Promise<void> {
  const p = confined(base, rel)
  if (!p) throw new Error(`${join(base, rel)} is or crosses a symbolic link: not removed`)
  await rm(p, { recursive: true, force: true })
}

export const RECORDS_MAX = { run: 50, session: 100 }
const SAFE_ID = /^cl-[a-z0-9-]{1,60}$/

const text = (read: () => string): string | null => { try { return read().trim() || null } catch { return null } }
const here = () => ({
  boot: text(() => readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')),
  ns: text(() => readlinkSync('/proc/self/ns/pid')),
})

export const ownIdentity = (pid = process.pid): ProcIdentity => ({ pid, start: procReader()(pid)?.start ?? null, ...here() })

/** Off Linux there is no start time: the pid alone answers, and a pid that exists is believed alive. */
export function processVerdict(p: ProcIdentity | undefined): ProcVerdict {
  if (!p) return 'unknown'
  if (process.platform === 'linux') return procVerdict(p, here(), procReader()(p.pid))
  try { process.kill(p.pid, 0); return 'alive' } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' ? 'alive' : 'dead' }
}

function write(dataDir: string, r: CleanupRecord): void {
  const dir = confined(dataDir, 'cleanups')
  if (!dir) throw new Error('the cleanup records folder is a symbolic link')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = join(dir, `.${r.id}.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify(r), { mode: 0o600 })
  renameSync(tmp, join(dir, `${r.id}.json`))
}

/** Newest first. A `running` record whose cleaner is gone reads `interrupted`. */
export function readCleanups(dataDir: string, verdict: (p: ProcIdentity) => ProcVerdict = processVerdict): CleanupRecord[] {
  let names: string[]
  try { names = readdirSync(cleanupsDir(dataDir)) } catch { return [] }
  const out: CleanupRecord[] = []
  for (const n of names) {
    if (!n.endsWith('.json') || !SAFE_ID.test(n.slice(0, -5))) continue
    try {
      const r = JSON.parse(readFileSync(join(cleanupsDir(dataDir), n), 'utf8')) as CleanupRecord
      if (!r || !Array.isArray(r.steps) || !Array.isArray(r.refusals) || !r.target || typeof r.startedAt !== 'string') continue
      out.push(r.state === 'running' && verdict(r.cleaner) === 'dead' ? { ...r, state: 'interrupted' } : r)
    } catch { /* half a file or gone */ }
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

export function pruneCleanups(dataDir: string): void {
  const dir = confined(dataDir, 'cleanups')
  if (dir) for (const id of expiredRecords(readCleanups(dataDir), RECORDS_MAX)) rmSync(join(dir, `${id}.json`), { force: true })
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
