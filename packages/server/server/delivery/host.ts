/**
 * delivery/host.ts — the machine's side of the delivery service: the board, the fleet's composer, the
 * owner's bell, the engine bus. Every import is lazy so `agentop flow gate …` in a CLI loads only what the
 * one gate it runs needs. The decisions live in `machine.ts` / `gates.ts` / `service.ts`; nothing here decides.
 */
import { createDeliveryService, type DeliveryBoard, type DeliveryDeps, type DeliveryNotify, type DeliveryService } from './service'
import { defaultGateFacts } from './gates'
import { execGit } from './classify-host'
import { createDeliveryStore } from './store'
import { PHASE_STATUS, type DeliveryRecord, type Phase } from './machine'
import { boardReviewTargets } from './review-board'
import { flowContext } from './guard'

/** Uses the same pedidos view as the leader briefing and the existing MCP flow reader. */
export async function readOwnerRequests(): Promise<import('./service').OwnerRequestFact[] | null> {
  const { prepareOwnerRequestFlows } = await import('../flows/owner-message')
  if (!(await prepareOwnerRequestFlows())) return []
  const { engine } = await import('../engine/load')
  const view = await engine()?.flows?.read?.('pedidos', {}) as { pedidos?: import('./service').OwnerRequestFact[] } | null | undefined
  return Array.isArray(view?.pedidos) ? view.pedidos : null
}

/** The Live stage each phase must read as, so a created status is found again by the same reading. */
const LIVE_STAGE: Record<Phase, string> = {
  fila: 'queue', executando: 'running', qa: 'qa', ajuste: 'adjust', revisao_lider: 'leader', pr_merge: 'merge', ci: 'ci', publicado: 'published', bloqueado: 'blocked',
}

/** True when `id` names a TASK that no subtask shares the id with (the vigia keys a task-level piece by its task id). */
async function isTaskPiece(id: string): Promise<boolean> {
  const { loadTaskBoardShared } = await import('../sessions/task-source')
  const { book } = await loadTaskBoardShared()
  return !book.subtasks.some(s => s.id === id) && book.tasks.some(t => t.id === id)
}

export function defaultDeliveryBoard(): DeliveryBoard {
  const web = () => import('../sessions/task-web')
  return {
    async setPhaseStatus(subtaskId, phase) {
      const m = await web()
      const { storedStageOf } = await import('@agentistics/core')
      const want = PHASE_STATUS[phase]
      const statuses = await m.listStatuses()
      // The phase's status is found by its STORED stage (S0c) — a relabelled status is never mistaken for another stage.
      let id = statuses.find(s => s.id === want.id)?.id ?? statuses.find(s => storedStageOf(s) === LIVE_STAGE[phase])?.id
      if (!id) {
        const made = await m.createStatus({ label: want.label, color: want.color })
        if (!made.ok) return { ok: false, message: made.message }
        id = made.status.id
      }
      // A TASK-level piece (BLOQUEIO.ORFAO: a blocked task with no subtasks) is keyed by the task id and moves the task itself.
      if (await isTaskPiece(subtaskId)) {
        const moved = await m.markTask(subtaskId, id as never, 'flow:entrega', { guard: flowContext() })
        return moved.ok ? { ok: true } : { ok: false, message: moved.message }
      }
      const out = await m.patchSubtask(subtaskId, { status: id as never }, flowContext())
      return out.ok ? { ok: true } : { ok: false, message: out.message }
    },
    async setCi(subtaskId, ci) { await (await web()).setSubtaskCi(subtaskId, ci, flowContext()) },
    async logStep(taskId, subtaskId, step, actor) { await (await web()).logSubtaskStep(taskId, subtaskId, step, actor) },
    async comment(taskId, subtaskId, body) { await (await web()).addComment(taskId, { author: 'flow:entrega', body, ...(subtaskId === taskId ? {} : { subtaskId }) }) },
    async subtaskFinished(subtaskId) {
      const { loadTaskBoardShared } = await import('../sessions/task-source')
      const { book } = await loadTaskBoardShared()
      return (book.subtasks.find(s => s.id === subtaskId) ?? book.tasks.find(t => t.id === subtaskId))?.status === 'done'
    },
    async stage(subtaskId, draft) {
      const { normalizeStagedSession } = await import('@agentistics/core')
      const normalized = normalizeStagedSession(draft)
      if (!normalized) return { ok: false, message: 'bad_staged_session: a staged session needs a prompt (and an absolute cwd, when given)' }
      const out = await (await web()).patchSubtask(subtaskId, { stagedSession: normalized }, flowContext())
      return out.ok ? { ok: true } : { ok: false, message: out.message }
    },
  }
}

export function defaultDeliveryNotify(): DeliveryNotify {
  return {
    async session(sessionId, text, header) {
      const { runFleetAction } = await import('../sessions/fleet-web')
      // A system QUESTION (`fila · confirmar`) carries its own header line inside `text`; every other nudge wears the standard one.
      const body = header === undefined ? `[from flow entrega · nudge]\n${text}` : text
      const out = await runFleetAction('en', { action: 'prompt', id: sessionId, text: body })
      return out.ok
    },
    async owner(text, kind) {
      const notify = (await (await import('../away')).defaultAwayDeps()).notify
      notify?.(text, kind === 'decisao' ? 'flow:entrega:decisao' : 'flow:entrega')
    },
  }
}

/** Autonomous mode: the global away state, or the delivery leader's own per-session `away`. */
export async function deliveryAutonomous(leaderSessionId?: string): Promise<boolean> {
  const [{ readPreferences }, { awayActive, parseAwayState }] = await Promise.all([import('../preferences'), import('@agentistics/core')])
  if (awayActive(parseAwayState((await readPreferences() as { away?: unknown }).away), Date.now())) return true
  if (!leaderSessionId) return false
  const row = (await (await import('../sessions/registry')).readRegistry()).find(r => r.id === leaderSessionId)
  return (row as { away?: boolean } | undefined)?.away === true
}

export async function emitEvent(type: string, payload: Record<string, unknown>, bus?: { emit?(event: { type: string; id: string; payload: Record<string, unknown> }): Promise<unknown> }) {
  try {
    const flows = bus ?? (await import('../engine/load')).engine()?.flows
    // The engine's delivery timer already holds its serial bus while calling this service.
    // Queue courtesy events without waiting on that same bus; the delivery record is durable first.
    void flows?.emit?.({ type, id: `${type}:${String(payload.subtarefa ?? '')}:${Date.now()}`, payload }).catch(() => {})
  } catch { /* the record is authoritative; the bus is a courtesy */ }
  try { (await import('../sse')).broadcastFlowsChanged() } catch { /* a CLI has no SSE */ }
}

async function spawnStaged(r: DeliveryRecord, staged: Record<string, unknown>): Promise<{ ok: true; sessionId: string } | { ok: false; message: string }> {
  const { runFleetSpawn } = await import('../sessions/fleet-web')
  const out = await runFleetSpawn('en', {
    harness: staged.harness, cwd: staged.cwd, prompt: staged.prompt, model: staged.model, effort: staged.effort,
    ...(staged.account ? { account: staged.account } : {}),
    taskId: r.taskId, subtaskId: r.subtaskId, gateTaskId: r.taskId, gateSubtaskId: r.subtaskId,
    ...(typeof staged.label === 'string' ? { label: staged.label } : {}),
    ...(r.leaderSessionId ? { parent: r.leaderSessionId } : {}),
  })
  if (!out.ok || !out.id) return { ok: false, message: out.message }
  const filed = await (await import('../sessions/task-web')).attachSession(r.taskId, out.id, { subtaskId: r.subtaskId })
  if (!filed.ok) return { ok: false, message: `started ${out.id} but could not file it: ${(filed as { reason?: string }).reason ?? '?'}` }
  return { ok: true, sessionId: out.id }
}

async function mergePr(r: DeliveryRecord): Promise<{ ok: true; mergeSha: string; pr: number } | { ok: false; message: string }> {
  const facts = defaultGateFacts()
  const sessions = await facts.sessions()
  const author = sessions.find(s => s.id === r.authorSessionId)
  const cwd = author?.rootPath ?? author?.cwd
  if (!cwd) return { ok: false, message: 'the repository of the delivery is not known' }
  const ref = r.pr ? String(r.pr) : r.branch
  if (!ref) return { ok: false, message: 'no PR or branch recorded' }
  try {
    const view = JSON.parse(await facts.gh(cwd, ['pr', 'view', ref, '--json', 'number,headRefOid,state'])) as { number: number; headRefOid: string; state: string }
    if (r.qaSha && view.headRefOid !== r.qaSha) return { ok: false, message: `the PR head ${view.headRefOid.slice(0, 9)} is not the sha QA approved (${r.qaSha.slice(0, 9)})` }
    if (view.state !== 'MERGED') await facts.gh(cwd, ['pr', 'merge', String(view.number), '--squash', '--match-head-commit', view.headRefOid])
    const done = JSON.parse(await facts.gh(cwd, ['pr', 'view', String(view.number), '--json', 'state,mergeCommit'])) as { state: string; mergeCommit?: { oid?: string } }
    if (done.state !== 'MERGED' || !done.mergeCommit?.oid) return { ok: false, message: `PR #${view.number} is ${done.state}, not merged` }
    return { ok: true, mergeSha: done.mergeCommit.oid, pr: view.number }
  } catch (e) {
    return { ok: false, message: (e instanceof Error ? e.message : String(e)).split('\n').slice(0, 2).join(' ') }
  }
}

/** The name a person gave an account (nickname, else the harness's own label); never the raw id. */
async function accountNameOf(harness: string, account: string): Promise<string | null> {
  const { readAccounts } = await import('../harness-accounts')
  const row = (await readAccounts()).accounts.find(a => a.id === account && a.harness === harness)
  return row ? (row.nickname?.trim() || row.label?.trim() || null) : null
}

/** PURE. A git remote as the `owner/name` gh takes; null when it is not one (a local path, another forge's odd form). */
export function repoSlug(remoteKey: string | null | undefined): string | null {
  const m = /^github\.com\/([^/]+\/[^/]+)$/.exec(remoteKey ?? '')
  return m ? m[1]! : null
}

/** The repository each directory belongs to, once per process: a card's sessions name a handful of worktrees. */
const repoOfCwd = new Map<string, string | null>()
async function slugOfCwd(cwd: string): Promise<string | null> {
  const known = repoOfCwd.get(cwd)
  if (known !== undefined) return known
  const [{ existsSync }, { dirname }, { normalizeGitRemote }, { getGitRemote }] = await Promise.all([import('node:fs'), import('node:path'), import('@agentistics/core'), import('../git')])
  // A removed worktree still names its repository through the folder that held it (`<repo>/.worktrees/<name>`); a path that no longer leads anywhere says nothing.
  let dir = cwd
  for (let up = 0; up < 6 && dir !== dirname(dir) && !existsSync(dir); up++) dir = dirname(dir)
  const slug = existsSync(dir) ? repoSlug(normalizeGitRemote((await getGitRemote(dir).catch(() => '')) ?? '')) : null
  repoOfCwd.set(cwd, slug)
  return slug
}

/**
 * Board subtasks shown In review / PR · merge / CI (the backfill adopts the ones with no delivery record). Group members excluded.
 * Each carries the facts of ITS OWN work: when it last handed back and which repositories its worker sessions ran in (H4: a card is
 * never compared with somebody else's PRs). A card with no such session has `repos: []`: nothing can be proven for it.
 */
async function boardReviewPieces(): Promise<import('./service').ReviewPiece[]> {
  const [{ loadTaskBoardShared }, { readRegistry }] = await Promise.all([import('../sessions/task-source'), import('../sessions/registry')])
  const { book } = await loadTaskBoardShared()
  const subs = boardReviewTargets(book)
  const ids = new Set(subs.map(s => s.id))
  const { hintsFromHandbacks } = await import('./batch-proof')
  const lastHandback = new Map<string, string>()
  const handbacks = new Map<string, Array<{ body: string; createdAt: string }>>()
  for (const c of book.comments) {
    const id = c.subtaskId ?? c.taskId
    if (!ids.has(id) || c.kind !== 'handback') continue
    if (c.createdAt > (lastHandback.get(id) ?? '')) lastHandback.set(id, c.createdAt)
    ;(handbacks.get(id) ?? handbacks.set(id, []).get(id)!).push(c)
  }
  const cwds = new Map<string, Set<string>>()
  const recorded = new Map<string, Set<string>>()
  for (const r of await readRegistry().catch(() => [])) {
    const sub = (r as { subtaskId?: string; taskId?: string }).subtaskId ?? (r as { taskId?: string }).taskId
    if (!sub || !ids.has(sub) || (r as { role?: string }).role === 'leader') continue
    // The repository recorded at spawn (the one moment the directory is provably there) outranks asking git now.
    if (r.repo?.repo?.includes('/')) (recorded.get(sub) ?? recorded.set(sub, new Set()).get(sub)!).add(r.repo.repo)
    else if (r.cwd) (cwds.get(sub) ?? cwds.set(sub, new Set()).get(sub)!).add(r.cwd)
  }
  const out: import('./service').ReviewPiece[] = []
  const subById = new Map(book.subtasks.map(x => [x.id, x]))
  const taskById = new Map(book.tasks.map(x => [x.id, x]))
  const { pieceProofFacts } = await import('./piece-proof-facts')
  for (const s of subs) {
    const repos = new Set<string>(recorded.get(s.id) ?? [])
    for (const cwd of cwds.get(s.id) ?? []) { const slug = await slugOfCwd(cwd); if (slug) repos.add(slug) }
    const handbackAt = lastHandback.get(s.id)
    // What its delivery declared: its HANDBACKS only. Notes and every other comment are talk about the work, never a statement of what shipped (H1).
    const ordered = (handbacks.get(s.id) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const hints = hintsFromHandbacks(ordered.map(c => ({ body: c.body, ...(Date.parse(c.createdAt) ? { atMs: Date.parse(c.createdAt) } : {}) })))
    // LIVE.COLUNAS-PRESAS C1: the registry is not the only witness of where the work lives — the piece's own provenance
    // (stamped at handback/kill), the task's repository and the commits its handback declared (resolved in the product clones).
    const facts = pieceProofFacts({
      repos: [...repos], hints,
      provenance: subById.get(s.id)?.provenance,
      taskRepo: taskById.get(s.taskId)?.repo,
      declared: await resolveDeclaredCommits(ordered.map(c => c.body)),
    })
    out.push({ id: s.id, taskId: s.taskId, title: s.title, status: s.status, hasOpenChildren: s.hasOpenChildren, ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}), ...(s.createdAt ? { createdAt: s.createdAt } : {}), ...(handbackAt ? { handbackAt } : {}), repos: facts.repos, hints: facts.hints })
  }
  return out
}

/**
 * LIVE.COLUNAS-PRESAS (flow side) — the IO of `sessions/piece-provenance.ts`: stamp the piece of this registry row with where its
 * work lives, while the row is still there. Called at the worker's handback (`session-message.ts`) and just before any kill
 * (`registry.ts` `killAndRetireSession`). Bounded in time, never throws; read through the task world, written through the
 * guarded `patchSubtask` door as the in-process host (`flowContext`). A test run never reaches the real board through here.
 */
export async function stampProvenanceOfSession(id: string, timeoutMs = 8_000): Promise<void> {
  if (process.env.AGENTISTICS_TEST_RUNNER_PID) return
  const work = (async () => {
    const [{ readRegistry }, { recordPieceProvenance }, { loadTaskBoardShared }, { deliveredShasIn }, { existsSync }] = await Promise.all([
      import('../sessions/registry'), import('../sessions/piece-provenance'), import('../sessions/task-source'), import('../sessions/task-live'),
      import('node:fs'),
    ])
    const row = (await readRegistry()).find(m => m.id === id)
    if (!row?.subtaskId) return
    // A leader row (spawned as one) files no piece of its own work; its stored role is not read here (no store reach from this door).
    const role = (row as { leader?: boolean }).leader ? 'leader' : undefined
    await recordPieceProvenance({ ...row, ...(role ? { role } : {}) }, {
      exists: existsSync,
      git: async (cwd, args) => { try { return (await execGit(cwd, args)).trim() } catch { return null } },
      repoOf: async cwd => slugOfCwd(cwd),
      subtask: async sid => (await loadTaskBoardShared()).book.subtasks.find(s => s.id === sid) ?? null,
      handbacks: async sid => (await loadTaskBoardShared()).book.comments.filter(c => c.subtaskId === sid && c.kind === 'handback').sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(c => c.body),
      declared: deliveredShasIn,
      write: async (sid, provenance) => { await (await import('../sessions/task-web')).patchSubtask(sid, { provenance }, flowContext()) },
      now: () => new Date().toISOString(),
    })
  })().catch(() => undefined)
  await Promise.race([work, new Promise(r => setTimeout(r, timeoutMs))])
}

/** short sha -> where it resolved (memo: a positive answer is permanent, a miss is asked again after 10 minutes). */
const declaredMemo = new Map<string, { repo: string; full: string } | { missAt: number }>()
const DECLARED_MISS_MS = 10 * 60_000

/**
 * The commits the NEWEST handback naming any declared, resolved to full ids in the PRODUCT clones this machine has (found
 * through the sessions store, the same way the Live's own lookup finds them). A commit no clone knows yields nothing.
 */
async function resolveDeclaredCommits(bodies: readonly string[]): Promise<Array<{ repo: string; full: string }>> {
  const { deliveredShasIn } = await import('../sessions/task-live')
  let shas: string[] = []
  for (const b of bodies) { const d = deliveredShasIn(b); if (d.length) shas = d }
  if (shas.length === 0) return []
  const clones = await productClones()
  const out: Array<{ repo: string; full: string }> = []
  for (const sha of shas) {
    const hit = declaredMemo.get(sha)
    if (hit && 'repo' in hit) { out.push(hit); continue }
    if (hit && Date.now() - hit.missAt < DECLARED_MISS_MS) continue
    let found: { repo: string; full: string } | null = null
    for (const [repo, dir] of clones) {
      const full = (await execGit(dir, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]).catch(() => null))?.trim()
      if (full && /^[0-9a-f]{40}$/.test(full)) { found = { repo, full }; break }
    }
    if (declaredMemo.size > 5000) declaredMemo.clear()
    declaredMemo.set(sha, found ?? { missAt: Date.now() })
    if (found) out.push(found)
  }
  return out
}

/** [repo, one local clone] for each product repository this machine holds a checkout of. */
let clonesMemo: { at: number; list: Array<[string, string]> } | null = null
async function productClones(): Promise<Array<[string, string]>> {
  if (clonesMemo && Date.now() - clonesMemo.at < DECLARED_MISS_MS) return clonesMemo.list
  const [{ loadTaskWorld }, { knownRepos }, { DEFAULT_RELEASE_REPO }, { ENGINE_REPO }, { existsSync }] = await Promise.all([
    import('../sessions/task-source'), import('../sessions/release-repos'), import('./gates'), import('./batch-proof'), import('node:fs'),
  ])
  const { byRemote } = knownRepos((await loadTaskWorld()).metas.values())
  const list: Array<[string, string]> = []
  for (const repo of [DEFAULT_RELEASE_REPO, ENGINE_REPO]) {
    const dir = (byRemote.get(`github.com/${repo}`) ?? []).find(d => existsSync(d))
    if (dir) list.push([repo, dir])
  }
  clonesMemo = { at: Date.now(), list }
  return list
}

/** `<dataDir>/delivery-proof-cache.json`: what gh already answered, so a restart resumes the reconcile instead of starting over. A cache: never a source of truth. */
function proofCacheFile(): { load(): Promise<unknown>; save(doc: unknown): Promise<void>; stamp(): Promise<string | null> } {
  const path = async () => (await import('node:path')).join(process.env.AGENTISTICS_DIR ?? (await import('node:path')).join(process.env.HOME ?? '', '.agentistics'), 'delivery-proof-cache.json')
  return {
    async load() { return JSON.parse(await (await import('node:fs/promises')).readFile(await path(), 'utf8')) },
    async stamp() {
      const st = await (await import('node:fs/promises')).stat(await path()).catch(() => null)
      return st ? `${st.mtimeMs}:${st.size}` : null
    },
    async save(doc) {
      const fs = await import('node:fs/promises')
      const p = await path()
      const { durableWrite } = await import('../durable-file')
      await durableWrite(p, JSON.stringify(doc), 0o600)
    },
  }
}

/** Only the running server reconciles by itself: it asks for it at boot, so `agentop flow tick` (a CLI one-shot) never does (L3). */
let autoReconcileEnabled = false
export function enableAutoReconcile(): void { autoReconcileEnabled = process.env.AGENTISTICS_AUTO_RECONCILE !== '0' }

/** Whether the board would let this piece be marked done (a session is filed under it): the same rule `markTask`/`patchSubtask` apply. */
async function pieceHasSession(id: string): Promise<boolean> {
  const { loadTaskWorld } = await import('../sessions/task-source')
  const { rowsOfTask, subtaskHasSession } = await import('../sessions/task-report')
  const w = await loadTaskWorld()
  const task = w.book.tasks.find(t => t.id === id)
  if (task) return rowsOfTask(task, w.rollupRows).length > 0
  const sub = w.book.subtasks.find(s => s.id === id)
  if (!sub) return false
  if (sub.parentGroupId) return true // a group member is exempt from the gate
  return subtaskHasSession({ id: sub.taskId }, id, w.rollupRows)
}

/** `pieceHasSession` for many ids with ONE world load: the preview asked once per piece and reloaded the board every time (11 s). */
async function piecesWithSession(ids: readonly string[]): Promise<Set<string>> {
  const { loadTaskWorld } = await import('../sessions/task-source')
  const { rowsOfTask, subtaskHasSession } = await import('../sessions/task-report')
  const w = await loadTaskWorld()
  const out = new Set<string>()
  for (const id of ids) {
    const task = w.book.tasks.find(t => t.id === id)
    if (task) { if (rowsOfTask(task, w.rollupRows).length > 0) out.add(id); continue }
    const sub = w.book.subtasks.find(s => s.id === id)
    if (!sub) continue
    if (sub.parentGroupId || subtaskHasSession({ id: sub.taskId }, id, w.rollupRows)) out.add(id)
  }
  return out
}

/** `antigas`: closes a record-less old piece — done (completed without release proof) or abandoned (archived). Never deletes. */
async function closeLegacyPiece(subtaskId: string, to: 'done' | 'abandoned'): Promise<{ ok: true } | { ok: false; message: string }> {
  const m = await import('../sessions/task-web')
  if (to === 'abandoned' && !(await m.listStatuses()).some(s => s.id === 'abandoned')) {
    const made = await m.createStatus({ label: 'Abandoned', color: '#6b7280' })
    if (!made.ok) return { ok: false, message: made.message }
    if (made.status.id !== 'abandoned') return { ok: false, message: `the board has no "abandoned" status and the one just created is ${made.status.id}` }
  }
  // Re-read at the write boundary: children may have opened after the dialog was built.
  const { book } = await (await import('../sessions/task-source')).loadTaskBoardShared()
  const { subtaskDone } = await import('../sessions/task-model')
  const task = book.tasks.find(t => t.id === subtaskId)
  if (book.subtasks.some(s => (task ? s.taskId === task.id : s.parentGroupId === subtaskId) && !subtaskDone(s.status))) return { ok: false, message: 'this piece has open subtasks; decide them first' }
  const out = task
    ? await m.markTask(subtaskId, to, 'flow:antigas', { guard: flowContext() })
    : await m.patchSubtask(subtaskId, { status: to as never }, flowContext())
  return out.ok ? { ok: true } : { ok: false, message: ('guard' in out && out.guard ? out.guard.message : out.message) ?? 'board refused the change' }
}

/**
 * S7a (§5.2.6): the PROJECT of each piece — see `custody-project.ts` (Task.repo → the repo of the piece's sessions → the sidebar
 * folder → unknown). ONE read of the board, the registry and the folders; the rule itself is pure and tested there.
 */
export async function custodyProjectsOf(pieces: ReadonlyArray<{ taskId: string; subtaskId: string }>): Promise<ReadonlyMap<string, string>> {
  const [{ loadTaskBoardShared }, { readRegistry }, { resolveCustodyProjects }, prefs] = await Promise.all([import('../sessions/task-source'), import('../sessions/registry'), import('./custody-project'), import('../preferences')])
  const { book } = await loadTaskBoardShared()
  const registry = await readRegistry().catch(() => [])
  const groups = ((await prefs.readPreferences().catch(() => ({}))) as { sessionGroups?: { groups: never[] } }).sessionGroups ?? { groups: [] }
  return resolveCustodyProjects({
    pieces,
    taskRepos: new Map(book.tasks.map(t => [t.id, (t as { repo?: string }).repo ?? ''] as const)),
    sessions: registry.map(r => ({ id: r.id, conversationId: r.conversationId, taskId: r.taskId, subtaskId: r.subtaskId, repo: r.repo?.repo })),
    groups: groups as never,
  })
}

/**
 * ENTREGA.GARANTIDA S7b (§5.2.3–4) — what a SESSION reads of the custody: the check-in lists the pieces it holds and its project's
 * queue, and a leader STARTING in a project discovers that queue in its SessionStart context. Two channels, deliberately apart:
 *   DISCOVERY   computed once, at the session's start, from the store; information only, it grants nothing, and the context is
 *               never changed afterwards;
 *   ASSIGNMENT  the custody tick (`custody-tick.ts`) assigns the piece and MESSAGES the custodian. That is the authority `leads()`
 *               and the wakes read; when the two disagree (the queue moved after the start), the assignment wins.
 * Rule C `on` only: `off`/`shadow` and any read failure yield nothing. The decision is `custody.ts` (pure); this only reads (the
 * records through the service, never a write). It lives here rather than in a module of its own because every importer of a
 * store-capable module is pinned by the writer-ceiling lint (`doors.lint.test.ts`).
 */
export interface CustodyViewDeps {
  /** Where `guarantees.json` lives (the data dir). Default: the delivery store's own directory. */
  dataDir?: string
  records?(): Promise<readonly DeliveryRecord[]>
  /** The project resolver the tick uses (`custodyProjectsOf`). */
  projectsOf?(pieces: ReadonlyArray<{ taskId: string; subtaskId: string }>): Promise<ReadonlyMap<string, string>>
}
/** The custody `sessionId` holds and the queue of its own task's project. `null` = rule C is not on, or nothing could be read. */
export async function readCustodyView(who: { sessionId: string; taskId?: string }, deps: CustodyViewDeps = {}): Promise<import('./custody').CustodyView | null> {
  try {
    const [{ dirname }, { ruleCState }, { custodyViewFor }] = await Promise.all([import('node:path'), import('./guard-host'), import('./custody')])
    const dataDir = deps.dataDir ?? dirname(createDeliveryStore().path)
    if ((await ruleCState(dataDir)) !== 'on') return null
    const records = deps.records ? await deps.records() : await deliveryService().list()
    const projectsOf = deps.projectsOf ?? custodyProjectsOf
    const project = who.taskId ? (await projectsOf([{ taskId: who.taskId, subtaskId: who.taskId }])).get(who.taskId) ?? '' : ''
    return custodyViewFor(records, who.sessionId, new Set(project ? [project] : []))
  } catch { return null }
}
/** S7b (§5.2.4): a LEADER's SessionStart context gains the queue of its project. Anything else, or nothing queued: unchanged. */
export async function withCustodyDiscovery<T extends { sessionId?: string; role?: string; taskId?: string }>(i: T, deps: CustodyViewDeps = {}): Promise<T & { custodyQueue?: string }> {
  if (i.role !== 'leader' || !i.taskId) return i
  const view = await readCustodyView({ sessionId: i.sessionId ?? '', taskId: i.taskId }, deps)
  const section = view ? (await import('./custody')).custodyDiscoverySection(view.queue) : ''
  return section ? { ...i, custodyQueue: section } : i
}

let cached: DeliveryService | null = null
/** The process's delivery service (one store path, one set of deps). */
/** The sweep's board: imported only when a tick runs it, so a CLI verb that never ticks loads none of the task store. */
function lazySweep(): NonNullable<DeliveryDeps['sweep']> {
  return {
    tasks: async () => (await import('../sessions/task-source')).openTaskStore(),
  }
}

/**
 * The process's delivery dependencies, before `overrides`. Exported so a test can read what production wires (B.2 S1,
 * QA S2: the `criteria` binding of the pr_merge gate is asserted on THIS object, so dropping it fails a test).
 */
export function deliveryDeps(overrides: Partial<DeliveryDeps> = {}): DeliveryDeps {
  const store = overrides.store ?? createDeliveryStore()
  const facts = overrides.facts ?? defaultGateFacts()
  return {
    store, facts, board: defaultDeliveryBoard(), notify: defaultDeliveryNotify(),
    // S1b: the classification host — the registered sessions' checkouts + a GIT_*-free git. Without it every real door
    // (CLI, HTTP, MCP) answered 501 `classify_unavailable`.
    classify: { sessions: () => facts.sessions(), git: execGit },
    // S1c: evidence uploads become TaskFiles of the piece's task (kind `evidence`); a `fileId` may only name one of THAT task.
    evidenceFiles: {
      read: async fileId => (await import('../sessions/task-web')).fetchFileWithTask(fileId),
      create: async o => (await import('../sessions/task-web')).attachFile(o.taskId, { name: o.name, bytes: o.bytes, kind: o.kind, author: o.author }),
      remove: async fileId => (await import('../sessions/task-web')).removeFile(fileId),
    },
    // B.2 S1 (AC-24): the piece's open acceptance criteria, read at the entry to pr_merge.
    criteria: { pending: async subtaskId => (await import('../sessions/task-web')).pieceOpenCriteria(subtaskId) },
    autonomous: deliveryAutonomous, emit: emitEvent, spawn: spawnStaged, merge: mergePr, requests: readOwnerRequests, accountName: accountNameOf, now: () => Date.now(),
    reviewPieces: boardReviewPieces, closeLegacy: closeLegacyPiece, hasSession: pieceHasSession, hasSessions: piecesWithSession,
    oldPieces: async () => (await import('../sessions/task-web')).liveAntigaPieces(),
    autoReconcile: () => autoReconcileEnabled,
    proofStore: proofCacheFile(),
    // S2b: the guard sweep reads and repairs the board itself (rule A shadow/on only; off does nothing).
    sweep: lazySweep(),
    // S7a: the custody clocks (rule C only; off does nothing).
    custody: { tasks: async () => (await import('../sessions/task-source')).openTaskStore(), projectsOf: custodyProjectsOf, orphanAfterHours: async () => ((await (await import('../preferences')).readPreferences()) as { delivery?: { orphanAfterHours?: unknown } }).delivery?.orphanAfterHours },
    log: line => console.log(line),
    ...overrides,
  }
}

export function deliveryService(overrides: Partial<DeliveryDeps> = {}): DeliveryService {
  if (cached && Object.keys(overrides).length === 0) return cached
  const svc = createDeliveryService(deliveryDeps(overrides))
  // Cache persistence follows the existing background cadence. A Live GET never writes
  // forecasts to the book, and persisting the anchor requires no extra per-piece probes.
  if (Object.keys(overrides).length === 0) {
    const tick = svc.tick
    svc.tick = async (...args: Parameters<typeof tick>) => {
      const result = await tick(...args)
      await (await import('../sessions/task-web')).persistLiveForecastAnchors().catch(() => {})
      return result
    }
  }
  if (Object.keys(overrides).length === 0) cached = svc
  return svc
}
