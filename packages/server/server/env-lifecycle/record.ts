/**
 * DOCKER.AMBIENTES slice 0 — what ONE cleanup did, step by step. PURE.
 *
 * Every environment agentop creates (a throwaway run, a session's Docker volumes, a worker's worktree) ends in one
 * `CleanupRecord`: the screen, the CLI and the MCP read this same record, so none of them can tell a different story.
 * A step that did not run says so (`skipped` + why); it is never drawn as done. `bytes` is absent when nobody measured it.
 */
export const CLEANUP_STEPS = ['gates', 'processes', 'snapshot', 'containers', 'volumes', 'network', 'cache', 'worktree', 'verify'] as const
export type CleanupStepId = typeof CLEANUP_STEPS[number]
export type CleanupStepState = 'pending' | 'running' | 'done' | 'skipped' | 'failed'

export interface CleanupStep { id: CleanupStepId; state: CleanupStepState; count?: number; bytes?: number; detail?: string }

/** `interrupted` is never written: a reader derives it from a `running` record whose cleaner is gone. */
export type CleanupState = 'running' | 'done' | 'refused' | 'failed' | 'interrupted'
export type CleanupTrigger = 'run-end' | 'sweep' | 'request'

export interface CleanupRecord {
  id: string
  target: { kind: 'run' | 'session'; id: string; label?: string }
  trigger: CleanupTrigger
  startedAt: string
  finishedAt?: string
  state: CleanupState
  /** Which process is doing it, so a reader can tell "running" from "the cleaner died". */
  cleaner: ProcIdentity
  /** Codes + words: what kept the environment. Non-empty ⇒ nothing was removed. */
  refusals: { code: string; detail: string }[]
  steps: CleanupStep[]
  /** The verified copy of what only existed inside the environment. */
  snapshot?: { path: string; files: number; bytes: number; verified: boolean }
}

/** A process named so that a recycled pid, another boot or another pid namespace is never mistaken for it. */
export interface ProcIdentity { pid: number; start: number | null; boot: string | null; ns: string | null }
export type ProcVerdict = 'alive' | 'dead' | 'unknown'

/** What a reader sees at a pid: a process, nothing there (`null`), or something it could not read. */
export type ProcNow = { start: number | null } | null | 'unreadable'

/** PURE. Only "no such process" proves a death; a read that failed for any other reason is `unknown`, never `dead`. */
export function procVerdict(p: ProcIdentity | undefined, here: { boot: string | null; ns: string | null }, now: ProcNow): ProcVerdict {
  if (!p || !Number.isInteger(p.pid) || p.pid <= 0) return 'unknown'
  // Another boot: whatever it was, it is gone. Same boot, another pid namespace: its pids mean nothing here.
  if (p.boot && here.boot && p.boot !== here.boot) return 'dead'
  if (p.ns && here.ns && p.ns !== here.ns) return 'unknown'
  if (now === 'unreadable') return 'unknown'
  if (!now) return 'dead'
  if (p.start !== null && now.start !== null && p.start !== now.start) return 'dead'
  return 'alive'
}

export const newSteps = (skip: Partial<Record<CleanupStepId, string>> = {}): CleanupStep[] =>
  CLEANUP_STEPS.map(id => skip[id] === undefined ? { id, state: 'pending' } : { id, state: 'skipped', detail: skip[id] })

export function setStep(r: CleanupRecord, id: CleanupStepId, patch: Partial<Omit<CleanupStep, 'id'>>): CleanupRecord {
  return { ...r, steps: r.steps.map(s => s.id === id ? { ...s, ...patch } : s) }
}

/** Close the record: a step still pending never ran, and says so. `failed` if any step failed, `refused` if a gate held. */
export function finishRecord(r: CleanupRecord, finishedAt: string): CleanupRecord {
  const steps = r.steps.map(s => s.state === 'pending' || s.state === 'running' ? { ...s, state: 'skipped' as const, detail: s.detail ?? 'not reached' } : s)
  const state: CleanupState = steps.some(s => s.state === 'failed') ? 'failed' : r.refusals.length ? 'refused' : 'done'
  return { ...r, steps, state, finishedAt }
}

/** 0..100 over the steps that apply. A finished record is 100 only when it is `done`. */
export function cleanupProgress(r: CleanupRecord): number {
  const live = r.steps.filter(s => s.state !== 'skipped')
  if (r.state === 'done') return 100
  if (!live.length) return 0
  return Math.min(99, Math.floor(100 * live.filter(s => s.state === 'done').length / live.length))
}

export const freedBytes = (r: CleanupRecord): number => r.steps.reduce((n, s) => n + (s.id === 'snapshot' || s.state !== 'done' ? 0 : s.bytes ?? 0), 0)

/** Which records to drop: the newest `max` of each kind stay, and the latest of every SESSION always stays. */
export function expiredRecords(all: readonly CleanupRecord[], max: { run: number; session: number }): string[] {
  const out: string[] = []
  for (const kind of ['run', 'session'] as const) {
    const seen = new Set<string>()
    const list = all.filter(r => r.target.kind === kind).sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    list.forEach((r, i) => {
      const latest = !seen.has(r.target.id); seen.add(r.target.id)
      if (r.state === 'running') return
      if (i >= max[kind] && !(kind === 'session' && latest && i < max.session * 5)) out.push(r.id)
    })
  }
  return out
}

/** One line for the CLI and the check-in: what was removed, or why nothing was. */
export function describeRecord(r: CleanupRecord): string {
  const who = `${r.target.kind} ${r.target.label ?? r.target.id}`
  if (r.state === 'refused') return `${who}: kept — ${r.refusals.map(x => `${x.code}: ${x.detail}`).join('; ')}`
  if (r.state === 'running') return `${who}: cleaning (${cleanupProgress(r)}%)`
  if (r.state === 'interrupted') return `${who}: interrupted at ${cleanupProgress(r)}%; the next sweep resumes it`
  const did = r.steps.filter(s => s.state === 'done' && s.count).map(s => `${s.id} ${s.count}`)
  const failed = r.steps.filter(s => s.state === 'failed').map(s => `${s.id}: ${s.detail ?? 'failed'}`)
  const copy = r.snapshot?.verified ? ' · copy verified' : ''
  return `${who}: ${failed.length ? `incomplete — ${failed.join('; ')}` : `clean${did.length ? ` · ${did.join(' · ')}` : ''}${copy}`}`
}
