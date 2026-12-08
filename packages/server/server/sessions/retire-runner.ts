/**
 * Carries out pending retire requests (ATOMIC SPAWN §2.2) — on the SERVER's hub, never a poller of its
 * own.
 *
 * `createRetireRunner` consumes each snapshot the process's `session-hub.ts` produces (one poll, every
 * reader shares it), keeps the per-session QUIET STREAK in memory (two consecutive `waiting` polls,
 * `quietForMs` long) and asks the pure `retire-plan.ts` what to do. The expensive probes — the
 * transcript's unsettled background tasks and the pane's process tree — run only for a row whose
 * activity already says quiet. A kill happens ONCE: snapshots are consumed one at a time, the row's
 * request is re-read from the registry right before acting, and it is cleared in the same step that
 * marks the session ended.
 *
 * It runs only in the server process (`startRetireRunner` refuses elsewhere): one killer per machine.
 * With no server the request just waits on the row — `agentop session retire` says so.
 *
 * All IO is injected, so `retire-runner.test.ts` drives it with a fake backend and a fake clock.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { HarnessId } from '@agentistics/core'
import type { EngineHolds } from '@agentistics/engine-api'
import type { SessionSnapshot } from './sessions-host'
import type { SessionHub } from './session-hub'
import type { SessionView } from './session-view'
import type { ManagedSession, RetireRequest } from './types'
import type { SessionPatch } from './registry'
import {
  MIN_QUIET_FOR_MS, activityReasons, decideRetire, effectiveDeadline, extendedDeadline, nextStreak, retireNoteText, retireReasonsText,
  type HoldObservation, type QuietStreak, type RetireDecision,
} from './retire-plan'
import type { HarnessTranscript } from './harness-transcript'
import { ORPHAN_WORKER_SWEEP_EVERY_MS, clockOf, sweepOrphanWorkers, taskLeaderOf, type OrphanRow } from './orphan-worker-notice'
import { OVERDUE_SWEEP_EVERY_MS, overdueLabel, sweepOverdue } from './overdue-reaction'
import { WORK_CHILDREN_TRUSTED, type WorkChildrenResult } from './work-children'

export interface RetireRunnerDeps {
  readRegistry(): Promise<ManagedSession[]>
  patch(id: string, patch: SessionPatch): Promise<boolean>
  /** `backend.kill` — true when the backend confirms the pane is gone. */
  kill(id: string, endReason: 'final' | 'handoff'): Promise<boolean>
  /** A hub poll that starts after this call; never a cached activity read. */
  readFresh(): Promise<SessionSnapshot>
  /** Marks the row ended (`registry.retireSession`). */
  markEnded(id: string): Promise<void>
  fileInFolder(folderId: string, row: { id: string; conversationId?: string }): Promise<boolean>
  /** The finished folder a retired hand-off predecessor is filed in; `undefined` = none. Absent = not wired. */
  finishedFolder?(row: { id: string; conversationId?: string }): Promise<string | undefined>
  /** Unsettled background tasks in the row's transcript; `null` = cannot be read. */
  bgTasks(row: ManagedSession): Promise<number | null>
  /** The row's work children. */
  children(row: ManagedSession): Promise<WorkChildrenResult>
  /**
   * What holds the row: `none`, `held` (since when, and the engine's own sentence) or `unknown` when it
   * could not be read — which holds the retire like a hold does. Absent dep = nothing holds sessions on this host.
   */
  hold?(row: ManagedSession): Promise<HoldObservation>
  /**
   * Whatever holds `row` is told ONCE that the leadership passed to the successor. Resolves true when it
   * was told. Absent dep = nothing to tell it with.
   */
  announceHandoff?(row: ManagedSession, successorId: string): Promise<boolean>
  /** A comment on the row's task (best effort). */
  comment(taskId: string, body: string): Promise<void>
  /** A user-facing notification (expire / cancel / retire). */
  notify(level: 'info' | 'warning', title: string, message: string, code: string, meta: Record<string, unknown>): void
  /** Poll the fleet now (the kill is a fleet event). */
  refresh(id: string): void
  now(): number
  log?(line: string): void
}

export interface RetireRunner {
  /** One hub snapshot. Calls are queued: never two consumes at once. */
  consume(snap: SessionSnapshot): Promise<void>
}

const running = (v: SessionView | undefined): boolean =>
  v !== undefined && v.status === 'running' && v.activity !== 'exited'

const nameOf = (r: ManagedSession): string => (r.label ? `${r.label} (${r.id})` : r.id)

export function createRetireRunner(d: RetireRunnerDeps): RetireRunner {
  const streaks = new Map<string, QuietStreak>()
  const missingSuccessors = new Map<string, { at: number; polls: number }>()
  const missingRows = new Map<string, { at: number; polls: number }>()
  const missingPastGrace = (row: ManagedSession, req: RetireRequest, at: number): boolean =>
    at > Math.max(Date.parse(row.createdAt), Date.parse(req.requestedAt)) + PREDECESSOR_GRACE_MS
  const lostRows = new Map<string, { at: number; polls: number }>()
  const confirm = (map: Map<string, { at: number; polls: number }>, id: string, at: number): boolean => {
    const prev = map.get(id)
    const polls = prev ? prev.polls + Number(at > prev.at) : 1
    map.set(id, { at: Math.max(at, prev?.at ?? at), polls })
    return polls >= 2
  }
  const heldReported = new Set<string>()
  let queue: Promise<void> = Promise.resolve()
  const log = d.log ?? (() => {})

  async function act(row: ManagedSession, req: RetireRequest, decision: RetireDecision): Promise<void> {
    if (decision.action === 'none' || decision.action === 'wait') return
    // Re-read: the request may have been cancelled or replaced since the snapshot's registry read.
    const fresh = (await d.readRegistry()).find(m => m.id === row.id)
    if (!fresh?.retire || fresh.retire.requestedAt !== req.requestedAt || fresh.retire.expiredAt) return
    const who = nameOf(fresh)
    const succ = req.successorId ? ` after hand-off to ${req.successorId}` : ''
    const notes = 'notes' in decision ? decision.notes.map(n => retireNoteText(n, fresh.harness)) : []

    if (decision.action === 'retire') {
      if (decision.kill) {
        const snap = await d.readFresh()
        const view = snap.sessions.find(v => v.id === row.id)
        const successor = req.successorId ? snap.sessions.find(v => v.id === req.successorId) : undefined
        const streak = nextStreak(streaks.get(row.id) ?? null, view?.activity, snap.polledAtMs)
        if (!snap.unavailable) {
          if (streak) streaks.set(row.id, streak)
          else streaks.delete(row.id)
        }
        // A hold can start in the gap between the decision and here: something live taking the session is the
        // one thing that must never be cut, so it is asked again right before the kill.
        if (d.hold && (await d.hold(fresh).catch((): HoldObservation => ({ state: 'unknown' }))).state !== 'none') return
        // No further probes between this activity check and the kill operation (which records the
        // end decision before removing the pane, just like the CLI/web kill paths).
        // A FORCED hand-off (past its hard deadline) skips the quiet re-check — being busy is exactly
        // why it is forced — but still needs the row running and the successor alive.
        if (snap.unavailable || !running(view) ||
          (req.successorId && (!successor || ['exited', 'lost', 'closed'].includes(successor.status) || successor.activity === 'exited')) ||
          (!decision.forced && (activityReasons(req, { activity: view?.activity, streak }).length ||
            d.now() >= effectiveDeadline(req)))) return
      }
      if (!decision.kill) {
        const snap = await d.readFresh()
        const view = snap.sessions.find(v => v.id === row.id)
        if (snap.unavailable) return
        if (view) {
          missingRows.delete(row.id)
          if (!['exited', 'lost', 'closed'].includes(view.status)) { lostRows.delete(row.id); return }
          if (view.status === 'lost' && !confirm(lostRows, row.id, snap.polledAtMs)) return
        } else if (!missingPastGrace(fresh, req, snap.polledAtMs) ||
          !confirm(missingRows, row.id, snap.polledAtMs)) return
      }
      // A retire with a successor is a hand-off (the successor works in the same directory), never a final end.
      if (decision.kill && !(await d.kill(row.id, req.successorId ? 'handoff' : 'final'))) {
        log(`[retire] could not confirm ${row.id} was killed — the request is kept`)
        return
      }
      await d.markEnded(row.id)
      await d.patch(row.id, { retire: null })
      streaks.delete(row.id)
      let filed = ''
      const rowRef = { id: row.id, ...(fresh.conversationId ? { conversationId: fresh.conversationId } : {}) }
      // A hand-off files the predecessor in the task's FINISHED folder (the one beside where it sat).
      const folderId = req.folderId ?? (req.successorId ? await d.finishedFolder?.(rowRef).catch(() => undefined) : undefined)
      if (folderId) {
        const ok = await d.fileInFolder(folderId, rowRef).catch(() => false)
        filed = ok ? '' : ' (could not move it to its finished folder)'
      }
      const how = !decision.kill ? ' (it had already stopped)'
        : decision.forced ? ` at its hand-off deadline although ${retireReasonsText(decision.reasons ?? [])}`
          : ' once it was idle'
      const body = `Session ${who} retired${succ}${how}${filed}.${notes.length ? ` Note: ${notes.join('; ')}.` : ''}`
      log(`[retire] ${body}`)
      if (fresh.taskId) await d.comment(fresh.taskId, body).catch(() => {})
      d.notify('info', 'Session retired', body, 'retire.done', { id: row.id, label: fresh.label ?? row.id, successorId: req.successorId ?? '', reason: '' })
      d.refresh(row.id)
      return
    }
    if (decision.action === 'cancel') {
      await d.patch(row.id, { retire: null })
      streaks.delete(row.id)
      const body = `Retire of ${who} cancelled: its successor ${req.successorId} is no longer running, so the task keeps its current session.`
      log(`[retire] ${body}`)
      if (fresh.taskId) await d.comment(fresh.taskId, body).catch(() => {})
      d.notify('warning', 'Retire cancelled', body, 'retire.cancelled', { id: row.id, label: fresh.label ?? row.id, successorId: req.successorId ?? '', reason: 'successor-dead' })
      return
    }
    // expire
    const why = retireReasonsText(decision.reasons)
    await d.patch(row.id, { retire: { ...req, expiredAt: new Date(d.now()).toISOString(), expiredReason: why } })
    streaks.delete(row.id)
    const body = `Session ${who} was NOT retired: the deadline passed while ${why}. Nothing was killed; end it by hand when it is done (\`agentop session kill ${row.id}\`).`
    log(`[retire] ${body}`)
    if (fresh.taskId) await d.comment(fresh.taskId, body).catch(() => {})
    d.notify('warning', 'Retire expired', body, 'retire.expired', { id: row.id, label: fresh.label ?? row.id, successorId: req.successorId ?? '', reason: decision.reasons[0]?.code ?? 'deadline', reasons: decision.reasons.map(r => r.code) })
  }

  /**
   * What a hold does to a pending request, besides holding it: the deadline follows the hold (a held
   * request is never expired, so it fires after the hold ends) and whatever holds it is told the leadership passed —
   * both ONCE, and both written on the request so a restart does not repeat them.
   */
  async function holdByHold(
    row: ManagedSession, req: RetireRequest, hold: HoldObservation, successorAlive: boolean | null, now: number,
  ): Promise<void> {
    try {
      const fresh = (await d.readRegistry()).find(m => m.id === row.id)
      if (!fresh?.retire || fresh.retire.requestedAt !== req.requestedAt || fresh.retire.expiredAt) return
      const who = nameOf(fresh)
      const extended = extendedDeadline(fresh.retire, now)
      const say = hold.state === 'held' && !!req.successorId && successorAlive !== false && !fresh.retire.handoffNoticeAt && !!d.announceHandoff
      const said = say ? await d.announceHandoff!(fresh, req.successorId!).catch(() => false) : false
      if (extended || said) {
        await d.patch(row.id, { retire: {
          ...fresh.retire,
          ...(extended ? { deadlineAt: extended, holdExtendedAt: new Date(now).toISOString() } : {}),
          ...(said ? { handoffNoticeAt: new Date(now).toISOString() } : {}),
        } })
      }
      if (!heldReported.has(req.requestedAt + row.id)) {
        heldReported.add(req.requestedAt + row.id)
        const body = `Retire of ${who} is HELD: ${hold.state === 'held' ? `${hold.sentence.en} (since ${new Date(hold.since).toISOString()})` : 'whether something live is using it could not be read'}. Nothing was killed; it is carried out once the hold ends.`
        log(`[retire] ${body}`)
        if (fresh.taskId) await d.comment(fresh.taskId, body).catch(() => {})
        d.notify('info', 'Retire held', body, 'retire.held', { id: row.id, label: fresh.label ?? row.id, successorId: req.successorId ?? '' })
      }
    } catch (e) {
      log(`[retire] ${row.id}: hold bookkeeping failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  async function consumeOne(snap: SessionSnapshot): Promise<void> {
    // A failed poll hands back the PREVIOUS list: it says nothing new and must not advance a streak.
    if (snap.unavailable) return
    const registry = await d.readRegistry()
    const pending = registry.filter(r => r.retire && !r.retire.expiredAt)
    const ids = new Set(pending.map(r => r.id))
    for (const id of [...streaks.keys()]) if (!ids.has(id)) streaks.delete(id)
    for (const id of missingRows.keys()) if (!ids.has(id)) missingRows.delete(id)
    for (const id of lostRows.keys()) if (!ids.has(id)) lostRows.delete(id)
    const successors = new Set(pending.map(r => r.retire!.successorId))
    for (const id of missingSuccessors.keys()) if (!successors.has(id)) missingSuccessors.delete(id)
    if (pending.length === 0) return
    const views = new Map(snap.sessions.map(v => [v.id, v]))
    const now = d.now()
    for (const row of pending) {
      const req = { ...row.retire!, quietForMs: Math.max(MIN_QUIET_FOR_MS, row.retire!.quietForMs) }
      let successorAlive: boolean | null = null
      if (req.successorId) {
        const sv = views.get(req.successorId)
        const sr = registry.find(r => r.id === req.successorId)
        if (sv) {
          missingSuccessors.delete(req.successorId)
          successorAlive = !['exited', 'lost', 'closed'].includes(sv.status) && sv.activity !== 'exited'
        } else if (sr?.endedAt) successorAlive = false
        else if (snap.polledAtMs > Math.max(Date.parse(sr?.createdAt ?? req.requestedAt), Date.parse(req.requestedAt)) + SUCCESSOR_GRACE_MS) {
          successorAlive = confirm(missingSuccessors, req.successorId, snap.polledAtMs) ? false : null
        } else missingSuccessors.delete(req.successorId)
      }
      const v = views.get(row.id)
      const streak = nextStreak(streaks.get(row.id) ?? null, v?.activity, snap.polledAtMs)
      if (streak) streaks.set(row.id, streak)
      else streaks.delete(row.id)
      // A missing row needs two distinct polls past birth/request grace; presence resets it.
      const missingStopped = !v && missingPastGrace(row, req, snap.polledAtMs) &&
        confirm(missingRows, row.id, snap.polledAtMs)
      if (v || !missingPastGrace(row, req, snap.polledAtMs)) missingRows.delete(row.id)
      const stopped = missingStopped || (!!v && (v.status === 'exited' || v.status === 'closed' ||
        (v.status === 'lost' && confirm(lostRows, row.id, snap.polledAtMs))))
      if (v?.status !== 'lost') lostRows.delete(row.id)
      const base = {
        running: !stopped,
        ...(v?.activity ? { activity: v.activity } : {}),
        streak,
        childrenTrusted: WORK_CHILDREN_TRUSTED[row.harness as HarnessId] ?? false,
        successorAlive,
      }
      // A hold is read for every pending row, running or not: it is one in-process lookup, and it is what
      // holds the retire (and moves the deadline) however busy or quiet the row looks.
      const hold: HoldObservation = base.running && base.successorAlive !== false && d.hold
        ? await d.hold(row).catch((): HoldObservation => ({ state: 'unknown' }))
        : { state: 'none' }
      if (hold.state !== 'none') await holdByHold(row, req, hold, successorAlive, now)
      // The probes cost a transcript read and a /proc walk: only for a row the activity says is quiet.
      const probe = base.running && base.successorAlive !== false && hold.state === 'none' && activityReasons(req, base).length === 0
      const [bgTasksRunning, children] = probe
        ? await Promise.all([d.bgTasks(row).catch(() => null), d.children(row).catch(() => null)])
        : [null, null]
      const decision = decideRetire(req, { ...base, bgTasksRunning, children, hold }, now)
      try {
        await act(row, req, decision)
      } catch (e) {
        log(`[retire] ${row.id}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }

  return {
    consume(snap) {
      const next = queue.then(() => consumeOne(snap))
      queue = next.catch(() => undefined)
      return next
    },
  }
}

/**
 * The MCP launches a harness was CONFIGURED with, so its MCP servers are not read as work children.
 * `agentop mcp` is excluded for every harness by `work-children.ts` itself. claude reads its
 * `~/.claude.json` + the project's `.mcp.json` (the same parsers the MCP panel uses). The others are
 * `null`: their measured idle trees (work-children.ts, 2026-10-16) held only `agentop mcp`, and
 * nobody has written their MCP config reader for this — an extra MCP server configured there reads as
 * a work child, which can only delay a retire, never cause a wrong kill.
 */
export const MCP_COMMAND_SOURCES: Record<HarnessId, ((cwd: string) => Promise<string[]>) | null> = {
  claude: claudeMcpCommands,
  codex: null,
  gemini: null,
  copilot: null,
  antigravity: null,
  kimi: null,
  opencode: null,
  hermes: null,
}

async function claudeMcpCommands(cwd: string): Promise<string[]> {
  const { HOME_DIR } = await import('../config')
  const { serversFromClaudeJson, serversFromMcpJson, mergeScopes } = await import('../mcp-config')
  const json = async (f: string): Promise<unknown> => {
    try { return JSON.parse(await readFile(f, 'utf-8')) } catch { return null }
  }
  const dir = path.isAbsolute(cwd) ? cwd : undefined
  const servers = mergeScopes([
    ...serversFromClaudeJson(await json(path.join(HOME_DIR, '.claude.json')), dir),
    ...(dir ? serversFromMcpJson(await json(path.join(dir, '.mcp.json')), dir) : []),
  ])
  return servers.filter(s => s.command).map(s => [s.command!, ...(s.args ?? [])].join(' '))
}

/**
 * Attach the runner to the server's hub. Server process only (one killer per machine); never throws.
 * BACKGROUND demand, like the event producer: it keeps the hub ticking at its idle rate while nothing
 * moves, and costs nothing beyond one registry read per poll while no request is pending.
 */
export async function startRetireRunner(log: (line: string) => void = console.log): Promise<{ stop(): void } | null> {
  const { isServerProcess } = await import('./shared-snapshot')
  if (!isServerProcess()) return null
  let off: (() => void) | null = null
  let stopped = false
  // Same delay as the event producer: the hub lives behind `cli-start`, and importing it while the
  // server answers its first `/api/data` would compete with the app's first paint.
  const t = setTimeout(() => {
    void attachRetireRunner(log).then(o => { if (stopped) o?.(); else off = o })
  }, 3_000)
  return { stop() { stopped = true; clearTimeout(t); off?.() } }
}

/** What a test may stand in for: the server's hub and the fleet's send door (the overdue reaction's two outside edges). */
export interface AttachOverrides {
  /** The overdue notices (one prompt or bell PER late item) are OFF in production since 2.254.1: 400 late items sent 400 notices. Tests turn them on. */
  overdueNotices?: boolean
  hub?: Pick<SessionHub, 'subscribe' | 'observe' | 'refresh'>
  fleetAction?: typeof import('./fleet-web').runFleetAction
}

export async function attachRetireRunner(log: (line: string) => void, over: AttachOverrides = {}): Promise<(() => void) | null> {
  try {
    const [{ ensureSessionHub }, reg, { resolveBackend }, { fileInFolder, finishedFolderFor },{ readProcTree, workChildren }, { exeName }, { HARNESS_TRANSCRIPTS }, { broadcastNotification }, { kickFleet }] =
      await Promise.all([
        import('../cli-start'), import('./registry'), import('./index'), import('./cli-folder'),
        import('./work-children'), import('./process-conversation'), import('./harness-transcript'),
        import('../sse'), import('./fleet-web'),
      ])
    const backend = await resolveBackend()
    const hub = over.hub ?? await ensureSessionHub()
    const runner = createRetireRunner({
      readRegistry: reg.readRegistry,
      patch: reg.patchSession,
      // A hold that starts after the runner's own check is stopped by the guard inside the kill: the request is kept, never expired.
      kill: (id, endReason) => reg.killAndRetireSession(id, () => backend.kill(id), undefined, { endReason }).catch(e => { if (e instanceof reg.HoldError) return false; throw e }),
      readFresh: () => hub.refresh(),
      markEnded: id => reg.retireSession(id),
      fileInFolder: (f, row) => fileInFolder(f, row),
      finishedFolder: row => finishedFolderFor(row),
      async bgTasks(row) {
        return readRetireBgTasks(row, HARNESS_TRANSCRIPTS)
      },
      async children(row) {
        const pid = (await backend.listPanePids?.())?.get(row.id)
        if (pid === undefined) return paneLessChildren(row)
        const [tree, paneExe, mcp] = await Promise.all([
          readProcTree(pid), exeName(pid), MCP_COMMAND_SOURCES[row.harness]?.(row.cwd).catch(() => []) ?? [],
        ])
        return workChildren(tree, pid, row.harness, { paneExe, mcpCommands: mcp })
      },
      async comment(taskId, body) {
        const { addComment } = await import('./task-web')
        await addComment(taskId, { author: 'agentop', body })
      },
      hold: row => probeHoldOf(row),
      announceHandoff: (row, successorId) => announceHandoffOf(row, successorId),
      notify: (level, title, message, code, meta) => broadcastNotification({ type: level, title, message, code, meta }),
      refresh: id => kickFleet(id),
      now: () => Date.now(),
      log,
    })
    const off = hub.subscribe(snap => { void runner.consume(snap).catch(() => {}) }, { background: true })
    log('[retire] carrying out retire requests on the server\'s poller')
    // CUSTODIA.WORKER-ORFAO: a live worker whose leader ended with no successor is told once — a passive observer of the same
    // poll (no demand of its own), independent of custody rule C.
    const offOrphans = hub.observe(orphanWorkerObserver(log))
    // OVERDUE.REACAO is OFF unless a caller asks for it: one notice per item flooded every leader and the bell. The board and
    // the calendar still show what is late. It comes back as one digest per day.
    const offOverdue = over.overdueNotices === true ? hub.observe(overdueObserver(log, over.fleetAction)) : () => {}
    return () => { off(); offOrphans(); offOverdue() }
  } catch (e) {
    log(`[retire] not started: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}

/*
 * CUSTODIA.WORKER-ORFAO — the wiring around the pure `orphan-worker-notice.ts`. It lives here, beside the runner it is
 * attached by, because a new module may not import a writer (`delivery/doors.lint`). It rides the server's one fleet poller
 * as a passive observer, at most once a minute, independent of custody rule C. It reads the fleet, the registry and the
 * stored roles; it writes only each worker's own mark, a bell notice or a message to a task's live leader. A snapshot that
 * carries `unavailable`, an unreadable registry or an unreadable roles document decides NOTHING (an unreadable fleet must
 * never read as "the leader is dead").
 */
async function orphanRowsOf(snap: SessionSnapshot): Promise<OrphanRow[] | null> {
  if (snap.unavailable) return null
  const [{ readRegistry, registryUnreadable }, { loadRoles, defaultRoleDeps, roleOfRow, rolesDocUnreadable, leadsOfRows }] =
    await Promise.all([import('./registry'), import('./session-roles')])
  const roleDeps = await defaultRoleDeps()
  if (await registryUnreadable() || await rolesDocUnreadable(roleDeps.dataDir)) return null
  const registry = await readRegistry()
  const doc = await loadRoles(roleDeps)
  const views = new Map(snap.sessions.map(v => [v.id, v]))
  const leads = leadsOfRows(doc, registry)
  return registry.map(r => {
    const v = views.get(r.id)
    const ended = r.endedAt ? Date.parse(r.endedAt) : NaN
    const role = roleOfRow(doc.roles, r)
    return {
      id: r.id,
      alive: !r.endedAt && v?.status === 'running',
      // The stored role wins (a demotion counts); the spawn-time flag only fills in when none is stored.
      leader: (role ?? (r.leader ? 'leader' : undefined)) === 'leader',
      title: v?.label ?? r.label ?? r.harnessName,
      taskId: r.taskId,
      conversationId: r.conversationId,
      parentSessionId: r.parentSessionId,
      parentConversationId: r.parentConversationId,
      handoffTo: r.handoffTo,
      mark: r.orphanNotice,
      ...(Number.isFinite(ended) ? { endedMs: ended } : {}),
      ...(r.lastSeenMs !== undefined ? { lastSeenMs: r.lastSeenMs } : {}),
      ...(leads.get(r.id) ? { leads: leads.get(r.id) } : {}),
    }
  })
}

/** The hub observer: throttled, single flight (inside the sweep), never throws. */
function orphanWorkerObserver(log: (line: string) => void): (snap: SessionSnapshot) => void {
  let lastMs = -Infinity
  return snap => {
    const now = Date.now()
    if (now - lastMs < ORPHAN_WORKER_SWEEP_EVERY_MS) return
    lastMs = now
    void (async () => {
      const [{ patchSession }, { broadcastNotification }, { runFleetAction }] =
        await Promise.all([import('./registry'), import('../sse'), import('./fleet-web')])
      const plan = await sweepOrphanWorkers({
        now,
        rows: await orphanRowsOf(snap).catch(() => null),
        saveMark: (id, orphanNotice) => patchSession(id, { orphanNotice }),
        messageLeader: async (id, text) => (await runFleetAction('en', { action: 'prompt', id, text })).ok,
        notifyOwner: async n => broadcastNotification({ type: 'info', code: 'session.orphan_worker', meta: { sessionId: n.workerId, title: n.title, since: clockOf(n.since) } }),
      })
      for (const n of plan?.notices ?? []) log(`[orphan-worker] ${n.workerId} has had no leader since ${clockOf(n.since)} — told ${plan?.ledger[n.workerId]?.to ?? 'nobody yet (retried next sweep)'}`)
    })().catch(() => {})
  }
}

/** The door the overdue reaction prompts a leader through: the fleet's own `runFleetAction`, unless a test stands in. */
export async function overdueSender(over?: AttachOverrides['fleetAction']): Promise<NonNullable<AttachOverrides['fleetAction']>> {
  return over ?? (await import('./fleet-web')).runFleetAction
}

/**
 * OVERDUE.REACAO — the wiring around the pure `overdue-reaction.ts`. A passive observer of the server's one fleet poller, at
 * most every `OVERDUE_SWEEP_EVERY_MS`. A snapshot that carries `unavailable` or an unreadable registry decides NOTHING (an
 * unreadable fleet must never read as "no leader"); the board's own writes live in `task-web.ts` (`delivery/doors.lint`).
 */
function overdueObserver(log: (line: string) => void, fleetAction?: AttachOverrides['fleetAction']): (snap: SessionSnapshot) => void {
  let lastMs = -Infinity
  /** Deliveries whose durable stamp could not be written: this process still never sends them twice. */
  const unstamped = new Map<string, string>()
  return snap => {
    const now = Date.now()
    if (now - lastMs < OVERDUE_SWEEP_EVERY_MS) return
    lastMs = now
    void (async () => {
      const rows = await orphanRowsOf(snap).catch(() => null)
      if (rows === null) return
      const [{ overdueItems, overdueDeliveredTo, stampOverdueSent, recordOverdueReaction, markOverdueReaction }, { broadcastNotification }, send] =
        await Promise.all([import('./task-web'), import('../sse'), overdueSender(fleetAction)])
      const done = await sweepOverdue({
        now,
        items: await overdueItems().catch(() => null),
        leaderOf: async taskId => taskLeaderOf({ id: '', alive: true, leader: false, taskId }, rows),
        messageLeader: async (id, text) => (await send('en', { action: 'prompt', id, text })).ok,
        notifyOwner: async r => {
          const meta = { taskId: r.taskId, itemId: r.id, title: overdueLabel(r), dueDate: r.dueDate, daysLate: r.daysLate }
          const stored = await broadcastNotification(r.overdueKind === 'estimated'
            ? { type: 'warning', code: 'task.estimate_passed', meta }
            : { type: 'warning', code: 'task.overdue', meta })
          if (!stored) throw new Error('the bell notice was not stored')
        },
        deliveredTo: overdueDeliveredTo,
        stampSent: stampOverdueSent,
        unstamped,
        record: recordOverdueReaction,
        mark: markOverdueReaction,
      })
      for (const d of done ?? []) log(`[overdue] ${d.reaction.kind} ${d.reaction.id} is ${d.reaction.daysLate}d late — told ${d.to}`)
    })().catch(() => {})
  }
}

/**
 * LIDER.PASSAGEM — the children answer for a row with NO tmux pane. A STRUCTURED session (its harness
 * over its own protocol: `structuredDriver`) never has one, so its tree was "unreadable" on EVERY poll,
 * which on a trusted harness (claude) blocks forever — 55 of 59 real hand-off retires expired that way.
 * For a structured row the honest answer is `unmeasured` (a note, never a block: its turns are stated by
 * the protocol itself). A PANE row whose pid could not be read stays `unreadable` and keeps blocking.
 */
export function paneLessChildren(row: Pick<ManagedSession, 'structuredDriver'>): WorkChildrenResult {
  return row.structuredDriver ? { checked: false, reason: 'unmeasured' } : { checked: false, reason: 'unreadable' }
}

/** The engine's holds on THIS server process (`null`: no engine, or an engine without holds — nothing can hold a session). */
async function holdsOf(): Promise<EngineHolds | null> {
  const { engine, loadEngine } = await import('../engine/load')
  await loadEngine() // a rejection is an engine that could not be read — the caller says `unknown`, never "no hold"
  return engine()?.holds ?? null
}

async function probeHoldOf(row: ManagedSession): Promise<HoldObservation> {
  const { probeHold } = await import('./hold-state')
  // Only an engine KNOWN to have no holds means none; one that could not be read is unknown (and unknown holds).
  let holds: EngineHolds | null
  try { holds = await holdsOf() } catch { return { state: 'unknown' } }
  return probeHold(row, holds)
}

async function announceHandoffOf(row: ManagedSession, successorId: string): Promise<boolean> {
  const holds = await holdsOf().catch(() => null)
  if (!holds?.handoff) return false
  const reg = await import('./registry')
  const title = (await reg.readRegistry()).find(m => m.id === successorId)?.label
  const out = await holds.handoff({ id: row.id, ...(row.conversationId ? { conversationId: row.conversationId } : {}) }, { successorId, ...(title ? { successorTitle: title } : {}) })
  return out.announced
}

/** A successor can be born after the poll started; allow the registry's birth grace. */
export const SUCCESSOR_GRACE_MS = 30_000
export const PREDECESSOR_GRACE_MS = 30_000
export const RETIRE_TRANSCRIPT_MAX_BYTES = 64 * 1024 * 1024

export const BG_TASKS_APPLICABLE: Record<HarnessId, boolean> = {
  claude: true, codex: false, gemini: false, copilot: false,
  antigravity: false, kimi: false, opencode: false, hermes: false,
}

export async function readRetireBgTasks(
  row: ManagedSession,
  readers: Record<HarnessId, HarnessTranscript | null>,
): Promise<number | null> {
  if (!BG_TASKS_APPLICABLE[row.harness]) return 0
  const reader = readers[row.harness]
  if (!reader || !row.conversationId) return null
  try {
    const p = await reader.resolve({ conversationId: row.conversationId, cwd: row.cwd })
    if (!p) return null
    const window = await reader.read(p, Number.MAX_SAFE_INTEGER, { maxBytes: RETIRE_TRANSCRIPT_MAX_BYTES })
    return window.older ? null : window.turns.filter(t => t.task?.running).length
  } catch { return null }
}
