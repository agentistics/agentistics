/**
 * DOCKER.AMBIENTES slice 0c — when a SESSION's environment may end, and ending it: its Docker containers and volumes
 * (`docker-env/session-clean.ts`), then its worktree.
 *
 * Never while an agent is unfinished: the session has ended, its work is committed AND on the remote (asked of the
 * remote itself, not of a local tracking ref), and its piece was delivered. The same questions are asked of every folder
 * its environment was made for, the main checkout included; that one is never cleaned, and a folder that is gone proves
 * nothing about what still exists: then only our own registration is closed. A person or a verified leader may ask
 * before the delivery, never before the work is saved. A worktree goes only through `applyClean` (git's own removal,
 * no --force, the branch stays) and only once its piece is settled; otherwise the step says why it stayed.
 */
import { existsSync } from 'node:fs'
import { dirname, sep } from 'node:path'
import { featureOn, normalizeGitRemote, type TaskStatusDef } from '@agentistics/core'
import type { WorktreeTarget } from '../flows/host-ops'
import { abandonedRun, cleanDockerSession, dockerEntries, dockerEntry, dockerLeft, expireDocker, ledgerRefusals, linkedRoot, pruneEntry, settleInstalls, unrecorded } from '../docker-env/session-clean'
import type { SessionEntry } from '../docker-env/ledger'
import { freedBytes, type CleanupRecord, type CleanupTrigger } from './record'
import { sweepRunsNow } from './runs'
import { CleanupLog, processView, recordRefusal, startedAtMs } from './store'
import { realDataDir } from '../cli-run'

/** A session just ended may still be handing over, or about to be reopened. */
export const SETTLE_MS = 10 * 60_000
/** A session kept by a gate is not asked about again before this (each answer costs git calls to the remote). */
export const RETRY_MS = 6 * 3_600_000

export interface SessionRow { id: string; cwd: string; label?: string; createdAt?: string; endedAt?: string; parentSessionId?: string; taskId?: string; subtaskId?: string; conversationId?: string }
export interface Delivery { settled: boolean; handedBack: boolean }
export interface SessionCleanDeps {
  /** `docker-env`. Off, nothing is judged, recorded or removed. */
  flag: boolean
  env: Record<string, string | undefined>
  now: number
  dataDir: string
  rows(): Promise<readonly SessionRow[]>
  target(id: string): Promise<WorktreeTarget>
  git(cwd: string, args: string[], timeoutMs?: number): Promise<string>
  delivery(row: SessionRow): Promise<Delivery>
  /**
   * Processes working in a folder, and those that could not be read and began after `since` (so they may be). Null = there
   * is no telling here. `inside` says whether a cwd counts.
   */
  processes(inside: (cwd: string) => boolean, since: number): Promise<{ live: number; unreadable: number } | null>
  tree(path: string): Promise<{ dirty: boolean; keepsIgnored: boolean }>
  /** `applyClean` on one worktree; the sentences it answers are what it could not do. */
  removeWorktree(repo: string, path: string): Promise<string[]>
}
export interface Refusal { code: string; detail: string }
export interface SessionPlan {
  refusals: Refusal[]
  docker: boolean
  /** Nothing of the Docker environment exists any more: only its registration is closed. */
  prune?: boolean
  /** The linked worktree git confirmed, for the empty folders agentop made in it. */
  root?: string
  /** It had a worktree of its own to judge. */
  folder?: boolean
  worktree: { repo: string; path: string } | null
  /** Why the worktree step will not run. */
  worktreeWhy: string
  label?: string
}
export interface SessionCleanResult { dryRun: boolean; targets: { kind: string; path: string }[]; kept: { path: string; why: string }[]; cleaned: CleanupRecord[] }

const liveDocker = (e: SessionEntry | undefined): e is SessionEntry => !!e && e.state !== 'removido'
const under = (p: string, root: string) => p === root || p.startsWith(root + sep)

/** Is this commit on the remote? Asked of the remote: a branch deleted after its merge still answers through its PR ref. */
export async function onRemote(git: SessionCleanDeps['git'], cwd: string, head: string, branch: string): Promise<Refusal | null> {
  const url = await git(cwd, ['remote', 'get-url', 'origin']).then(s => s.trim(), () => '')
  if (!normalizeGitRemote(url)) return { code: 'sem_remoto', detail: 'the repository has no remote to have saved it on' }
  let refs: [string, string][]
  try { refs = (await git(cwd, ['ls-remote', 'origin'], 30_000)).split('\n').filter(Boolean).map(l => l.split('\t') as [string, string]) } catch { return { code: 'remoto_inacessivel', detail: 'the remote did not answer, so it is unknown whether the work is there' } }
  if (refs.some(([sha]) => sha === head)) return null
  const ends = refs.filter(([, ref]) => ref === 'HEAD' || (branch && ref === `refs/heads/${branch}`)).map(([sha]) => sha)
  for (const sha of new Set(ends)) if (await git(cwd, ['merge-base', '--is-ancestor', head, sha]).then(() => true, () => false)) return null
  return { code: 'nao_enviado', detail: `commit ${head.slice(0, 9)} is not on the remote` }
}

/** A folder agents make worktrees in, below a checkout: what happens there is another folder's business. */
const nested = (cwd: string, root: string) => /^\/(\.claude\/worktrees|\.worktrees)\/[^/]+/.test(cwd.slice(root.length))

/** Every gate on ONE existing folder, whatever kind it is: nobody works in it, and what it holds is committed and on the remote. */
async function folderGates(path: string, main: boolean, id: string, rows: readonly SessionRow[], since: number, d: SessionCleanDeps): Promise<Refusal | null> {
  const inside = (cwd: string) => under(cwd, path) && !(main && nested(cwd, path))
  if (rows.some(r => r.id !== id && !r.endedAt && inside(r.cwd))) return { code: 'sessao_viva', detail: 'another open session works in the same folder' }
  const born = rows.filter(r => inside(r.cwd)).map(r => Date.parse(r.createdAt ?? '')).filter(Number.isFinite)
  const p = await d.processes(inside, Math.min(since, ...born))
  if (!p) return { code: 'processos_ilegiveis', detail: 'cannot tell whether a process uses the folder' }
  if (p.live) return { code: 'processo_vivo', detail: `${p.live} process(es) still run in its folder` }
  if (p.unreadable) return { code: 'processos_ilegiveis', detail: `${p.unreadable} process(es) could not be read and may be using the folder` }
  if ((await d.tree(path)).dirty) return { code: 'nao_commitado', detail: 'its folder has uncommitted changes' }
  const at = await Promise.all([d.git(path, ['rev-parse', 'HEAD']), d.git(path, ['branch', '--show-current'])]).catch(() => null)
  if (!at) return { code: 'pasta_ilegivel', detail: 'could not read the commit of its folder' }
  return onRemote(d.git, path, at[0].trim(), at[1].trim())
}

/** The folder is gone, so nothing can say whether its work was saved: what still exists in Docker stays. */
async function goneFolder(plan: SessionPlan, id: string, d: SessionCleanDeps): Promise<SessionPlan> {
  if (!plan.docker) return plan
  const left = await dockerLeft(d.dataDir, id, d.env)
  if (left === null) plan.refusals.push({ code: 'docker_inacessivel', detail: 'its folder is gone and Docker did not say whether anything of it is left' })
  else if (left) plan.refusals.push({ code: 'pasta_ausente', detail: 'its folder is gone, so nothing proves its work was saved; its Docker volumes stay' })
  else plan.prune = true
  return plan
}

/** Everything that decides, read only. `requested` = a person or a verified leader named this session. */
export async function planSession(id: string, requested: boolean, d: SessionCleanDeps): Promise<SessionPlan> {
  const entry = dockerEntry(d.dataDir, id)
  const docker = liveDocker(entry)
  const rows = await d.rows()
  const row = rows.find(r => r.id === id)
  const plan: SessionPlan = { refusals: [], docker, worktree: null, worktreeWhy: 'the session has no worktree of its own', ...(row?.label ? { label: row.label } : {}) }
  const no = (code: string, detail: string) => { plan.refusals.push({ code, detail }); return plan }
  if (docker) plan.refusals.push(...ledgerRefusals(entry, d.now))
  if (plan.refusals.length) return plan
  if (!row) {
    if (!docker) return no('sessao_desconhecida', 'no such session, and no environment of that name')
    plan.worktreeWhy = 'the session is no longer registered'
    if (!entry.root || !existsSync(entry.root)) return goneFolder(plan, id, d)
    plan.root = linkedRoot(entry.root)
    const r = await folderGates(entry.root, !plan.root, id, rows, Date.parse(entry.createdAt), d)
    if (r) plan.refusals.push(r)
    return plan
  }
  if (!row.endedAt) return no('sessao_aberta', 'the session has not ended')
  if (!requested && d.now - Date.parse(row.endedAt) < SETTLE_MS) return no('encerrada_agora', 'the session ended a moment ago')
  const delivery = await d.delivery(row)
  if (!requested && !delivery.settled && !delivery.handedBack) return no('sem_entrega', 'its work was not handed over yet')
  const t = await d.target(id)
  if (t.kind === 'refused') return no('pasta_nao_verificada', t.reason)
  const since = Math.min(...[row.createdAt, entry?.createdAt].map(x => Date.parse(x ?? '')).filter(Number.isFinite), d.now)
  // The environment may have been made for another folder than the one the session is registered at: that one is asked too.
  if (docker && entry.root && entry.root !== t.path && existsSync(entry.root)) {
    const r = await folderGates(entry.root, !linkedRoot(entry.root), id, rows, since, d)
    if (r) { plan.refusals.push(r); return plan }
  }
  if (t.kind === 'gone') { plan.worktreeWhy = 'the folder is already gone'; return goneFolder(plan, id, d) }
  if (t.kind === 'shared') {
    plan.worktreeWhy = 'it worked in the main checkout, which is never cleaned'
    const r = docker ? await folderGates(t.path, true, id, rows, since, d) : null
    if (r) plan.refusals.push(r)
    return plan
  }
  plan.folder = true
  if (t.liveSessions.length) return no('sessao_viva', 'another open session works in the same folder')
  if (t.processCheck !== 'ok') return no('processos_ilegiveis', 'cannot tell whether a process uses the folder')
  if (t.liveProcesses) return no('processo_vivo', `${t.liveProcesses} process(es) still run in its folder`)
  const held = await folderGates(t.path, false, id, rows, since, d)
  if (held) { plan.refusals.push(held); return plan }
  const tree = await d.tree(t.path)
  plan.root = t.path
  // The worktree is judged apart: Docker may go while the folder waits for the release.
  const home = dirname(t.path)
  const others = rows.filter(r => r.id !== id && under(r.cwd, t.path))
  plan.worktreeWhy = !delivery.settled ? 'its piece is not published or done yet'
    : home !== `${t.rootPath}/.worktrees` && home !== `${t.rootPath}/.claude/worktrees` ? 'it is not in a folder agents make worktrees in'
      : tree.keepsIgnored ? 'it holds ignored files no build brings back'
        : (await Promise.all(others.map(r => d.delivery(r)))).some(x => !x.settled) ? 'another session of the same folder has unfinished work' : ''
  if (!plan.worktreeWhy) plan.worktree = { repo: t.rootPath, path: t.path }
  return plan
}

/** One session. A dry run (and any call from inside a throwaway) removes nothing. */
export async function cleanSession(id: string, o: { apply: boolean; requested: boolean; trigger?: CleanupTrigger }, d: SessionCleanDeps): Promise<SessionCleanResult> {
  const out: SessionCleanResult = { dryRun: !o.apply || !!d.env.AGENTISTICS_THROWAWAY, targets: [], kept: [], cleaned: [] }
  if (!d.flag) return { ...out, dryRun: true }
  const plan = await planSession(id, o.requested, d)
  const target = { kind: 'session' as const, id, ...(plan.label ? { label: plan.label } : {}) }
  const trigger = o.trigger ?? 'request'
  // What stayed goes to the history with its reason. A session that ended a moment ago, or a name nobody has, is not a refusal.
  const say = (refusals: Refusal[]) => { if (!out.dryRun) recordRefusal(d.dataDir, target, trigger, refusals.filter(r => r.code !== 'encerrada_agora' && r.code !== 'sessao_desconhecida')) }
  if (plan.refusals.length) { out.kept.push(...plan.refusals.map(r => ({ path: id, why: `${r.code}: ${r.detail}` }))); say(plan.refusals); return out }
  if (plan.prune) {
    out.kept.push({ path: id, why: `${plan.worktreeWhy}; nothing of its Docker environment is left, so only its registration is closed` })
    if (!out.dryRun) pruneEntry(d.dataDir, id, d.now)
    return out
  }
  if (plan.docker) out.targets.push({ kind: 'docker', path: id })
  if (plan.worktree) out.targets.push({ kind: 'worktree', path: plan.worktree.path }); else out.kept.push({ path: id, why: plan.worktreeWhy })
  if (!out.targets.length && plan.folder) say([{ code: 'pasta_mantida', detail: plan.worktreeWhy }])
  if (out.dryRun || !out.targets.length) return out
  const log = new CleanupLog(d.dataDir, target, trigger)
  log.step('gates', { state: 'done' })
  let ok = true
  try {
    ok = await cleanDockerSession({ dataDir: d.dataDir, sid: id, env: d.env, log, now: d.now, ...(plan.root ? { root: plan.root } : {}) })
    if (!plan.docker) log.step('cache', { state: 'skipped', detail: 'it has no Docker environment' })
    if (!ok) log.step('worktree', { state: 'skipped', detail: 'the environment was not fully removed' })
    else if (!plan.worktree) log.step('worktree', { state: 'skipped', detail: plan.worktreeWhy })
    else {
      log.step('worktree', { state: 'running' })
      // Asked again: the copy above may have taken minutes, and somebody may have come back to the folder.
      const again = await planSession(id, o.requested, d)
      const problems = again.worktree?.path === plan.worktree.path ? await d.removeWorktree(plan.worktree.repo, plan.worktree.path) : [again.refusals[0]?.detail ?? again.worktreeWhy]
      const left = existsSync(plan.worktree.path)
      log.step('worktree', !problems.length && !left ? { state: 'done', count: 1, detail: 'the branch was kept' } : { state: 'skipped', detail: problems[0] ?? 'git kept it' })
      if (!plan.docker) log.step('verify', { state: 'done' })
    }
  } catch (e) { log.step('verify', { state: 'failed', detail: String((e as Error).message).slice(0, 160) }) }
  out.cleaned.push(log.finish())
  return out
}

const waiting = new Map<string, number>()
/** Test seam. */
export const forgetWaiting = (): void => waiting.clear()

/** Every ended worker and every Docker environment whose session is over, plus throwaway environments whose launcher died. */
export async function sweepSessions(o: { dryRun?: boolean }, d: SessionCleanDeps): Promise<SessionCleanResult> {
  const out: SessionCleanResult = { dryRun: o.dryRun === true || !!d.env.AGENTISTICS_THROWAWAY, targets: [], kept: [], cleaned: [] }
  if (!d.flag) return { ...out, dryRun: true }
  // A ledger that cannot be trusted (a link in our own folder) stops the sweep before anything is touched.
  let entries: ReturnType<typeof dockerEntries>
  try { if (!out.dryRun) settleInstalls(d.dataDir, d.now); entries = dockerEntries(d.dataDir) } catch (x) { out.kept.push({ path: 'docker', why: `pasta_insegura: ${(x as Error).message}` }); return out }
  for (const [sid, e] of entries.filter(([, e]) => abandonedRun(e, d.now))) {
    if ((waiting.get(sid) ?? 0) > d.now) continue
    out.targets.push({ kind: 'docker', path: sid })
    if (out.dryRun) continue
    const log = new CleanupLog(d.dataDir, { kind: 'run', id: sid }, 'sweep', { gates: 'a throwaway keeps nothing', worktree: 'the run never owns one' })
    const ok = await cleanDockerSession({ dataDir: d.dataDir, sid, env: d.env, log, now: d.now, ...(linkedRoot(e.root) ? { root: e.root } : {}) }).catch(x => { log.step('verify', { state: 'failed', detail: String((x as Error).message).slice(0, 160) }); return false })
    if (!ok) waiting.set(sid, d.now + RETRY_MS)
    out.cleaned.push(log.finish())
  }
  const rows = await d.rows()
  const ids = new Set(entries.filter(([, e]) => !e.perRun && liveDocker(e)).map(([sid]) => sid))
  // A worker (somebody's session started it) that ended and whose folder is still there; never a session a person opened.
  for (const r of rows) if (r.endedAt && r.parentSessionId && /\/(\.claude\/worktrees|\.worktrees)\/[^/]+(\/|$)/.test(r.cwd) && existsSync(r.cwd)) ids.add(r.id)
  for (const id of ids) {
    if (!o.dryRun && (waiting.get(id) ?? 0) > d.now) continue
    const r = await cleanSession(id, { apply: !out.dryRun, requested: false, trigger: 'sweep' }, d)
    out.targets.push(...r.targets); out.kept.push(...r.kept); out.cleaned.push(...r.cleaned)
    if (!out.dryRun && !r.kept.some(k => k.why.startsWith('encerrada_agora')) && (r.kept.length || r.cleaned.some(c => c.state !== 'done'))) waiting.set(id, d.now + RETRY_MS)
  }
  if (!out.dryRun) await expireDocker(d.dataDir, d.now)
  if (entries.length) for (const v of await unrecorded(d.dataDir, d.env)) out.kept.push({ path: v, why: 'orfao_sem_registro: it has our label and no record says who made it' })
  return out
}

/** The machine's own facts. */
export async function defaultSessionCleanDeps(): Promise<SessionCleanDeps> {
  const [host, { readRegistry }, clean] = await Promise.all([import('../flows/host-ops'), import('../sessions/registry'), import('../clean/clean-io')])
  const wt = host.defaultWorktreeTargetDeps()
  return {
    flag: featureOn('docker-env'), env: process.env, now: Date.now(), dataDir: realDataDir(),
    rows: readRegistry,
    target: id => host.worktreeTarget(id, wt),
    git: wt.git,
    tree: path => clean.treeState(path, {}),
    processes: async (inside, since) => {
      const v = processView()
      return v && {
        live: v.readable.filter(p => inside(p.cwd.replace(/ \(deleted\)$/, ''))).length,
        unreadable: v.unreadable.filter(p => { const at = startedAtMs(p.start); return at === null || at >= since - 2_000 }).length,
      }
    },
    removeWorktree: async (repo, path) => {
      const f = (await clean.worktreeFacts(repo, { lowPriority: true })).find(x => x.path === path)
      return f && !f.isMain && !f.locked && !f.missing ? clean.applyClean([{ facts: f, action: { kind: 'remove', frees: 0 } }], { timeoutMs: 600_000 }) : ['git no longer lists it as a removable worktree']
    },
    delivery: async row => deliveryOf(row, (await (await import('../sessions/task-source')).loadTaskBoardShared()).book),
  }
}

interface BookLike {
  tasks: readonly { id: string; status: string }[]
  subtasks: readonly { id: string; status: string }[]
  comments: readonly { kind?: string; sessionId?: string; taskId: string; subtaskId?: string }[]
  statuses?: readonly Pick<TaskStatusDef, 'id' | 'stage'>[]
}
/** After the worker's part: with the leader, or on its way to being released. */
const HANDED = new Set(['leader', 'merge', 'ci', 'completed'])
/**
 * PURE. Settled = its piece is done or published. Handed back = past the worker with a handback of THIS session on it:
 * an intermediate handback leaves the piece in progress, so the pair never reads a pause as a delivery.
 */
export function deliveryOf(row: SessionRow, book: BookLike): Delivery {
  const piece = row.subtaskId ? book.subtasks.find(s => s.id === row.subtaskId) : book.tasks.find(t => t.id === row.taskId)
  if (!piece) return { settled: false, handedBack: false }
  const stage = book.statuses?.find(s => s.id === piece.status)?.stage ?? (piece.status === 'in_review' ? 'leader' : piece.status === 'done' ? 'published' : 'none')
  const me = new Set([row.id, row.conversationId].filter(Boolean))
  const said = book.comments.some(c => c.kind === 'handback' && !!c.sessionId && me.has(c.sessionId) && (row.subtaskId ? c.subtaskId === row.subtaskId : c.taskId === row.taskId))
  return { settled: piece.status === 'done' || stage === 'published', handedBack: HANDED.has(stage) && said }
}

/** One session by its id, its conversation, or an id prefix only one of them has. */
export function resolveSession(ref: string, rows: readonly SessionRow[], ledger: readonly string[]): string {
  const exact = rows.find(r => r.id === ref || r.conversationId === ref)
  if (exact) return exact.id
  const hit = [...new Set([...rows.map(r => r.id), ...ledger])].filter(id => id === ref || (ref.length >= 6 && id.startsWith(ref)))
  return hit.length === 1 ? hit[0]! : ref
}

/** What the notice says; the web words it. `null` = nothing a person must hear about (a kept environment shows on its session). */
export function cleanedNotice(r: CleanupRecord): { type: 'success'; code: string; meta: Record<string, unknown> } | null {
  if (r.target.kind !== 'session' || r.state !== 'done') return null
  return { type: 'success', code: 'env.cleaned', meta: { session: r.target.id, name: r.target.label ?? r.target.id, freed: freedBytes(r), copy: r.snapshot?.verified === true, record: r.id } }
}
async function tell(r: SessionCleanResult): Promise<SessionCleanResult> {
  const notes = r.cleaned.flatMap(c => cleanedNotice(c) ?? [])
  if (notes.length) {
    const { broadcastNotification } = await import('../sse')
    for (const n of notes) await broadcastNotification(n)
  }
  return r
}

let turn: Promise<unknown> = Promise.resolve()
/** One at a time in this process: the timer and a person may both ask. */
const inTurn = <T>(f: () => Promise<T>): Promise<T> => { const r = turn.then(f); turn = r.catch(() => {}); return r }

/** Where this session's own environment stands. */
export const environmentNow = (id: string): 'docker' | 'removed' | 'none' => { const e = (() => { try { return dockerEntry(realDataDir(), id) } catch { return undefined } })(); return !e ? 'none' : e.state === 'removido' ? 'removed' : 'docker' }

/** The lifecycle is off: nothing was read, and nothing is claimed to be left. */
const nothing = (): SessionCleanResult => ({ dryRun: true, targets: [], kept: [], cleaned: [] })

/** A person or a verified leader named this session. */
export const cleanSessionNow = (ref: string, apply: boolean): Promise<SessionCleanResult> => inTurn(async () => {
  if (!featureOn('docker-env')) return nothing()
  const d = await defaultSessionCleanDeps()
  return tell(await cleanSession(resolveSession(ref, await d.rows(), dockerEntries(d.dataDir).map(([sid]) => sid)), { apply, requested: true }, d))
})

/** Everything a crash or an ended session left. With `docker-env` off there is no sweep at all, not even a look. */
export const sweepNow = (o: { dryRun?: boolean } = {}): Promise<SessionCleanResult> => inTurn(async () => {
  if (!featureOn('docker-env')) return nothing()
  const runs = await sweepRunsNow(o)
  const s = await tell(await sweepSessions(o, await defaultSessionCleanDeps()))
  return { dryRun: runs.dryRun && s.dryRun, targets: [...runs.targets, ...s.targets], kept: [...runs.kept, ...s.kept], cleaned: [...runs.cleaned, ...s.cleaned] }
})
