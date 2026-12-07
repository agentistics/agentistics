/**
 * session-message.ts — `/api/session-message`, the door `agentistics_session_message` uses so one
 * session can report to (or instruct) another.
 *
 * It holds no delivery of its own: the text goes into the target through the SAME send path the
 * composer uses (`runFleetAction({action:'prompt'})` — composer fingerprint, read receipts, the
 * refusal on an open dialog), prefixed with a one-line header naming the sender and the kind.
 * When the sender is filed on a task/subtask, the body is ALSO recorded there as a comment of that
 * kind, so the record survives the conversation.
 *
 * The sender is whoever PROVED to be a session (`session-identity.ts`); an unverified caller is
 * refused, because the header would otherwise let any process speak as any session. Dependencies are
 * injected so the rules are testable with a fake host.
 */

import { newThreadId, noticeInstruction, resolveSessionForGroup,type NoticeThreadRef } from '@agentistics/core'
import type { FleetRowForGroups } from './session-groups-web'
import { noteMessageTo } from './last-message'
import { intermediateNote, judgeHandback, type HandbackVerdict } from './handback-intent'

/**
 * `notice` is informational (a leader handover, an id/role change, an FYI): it is typed in with a header saying no reply is
 * needed, mirrored on the sender's task as a PLAIN comment at most, and never moves a subtask, never counts as delivered work
 * and never feeds the handback flow (owner, 27/11: a handover sent as `handback` read "Tarefa entregue" and cost a turn).
 */
export const MESSAGE_KINDS = ['handback', 'block', 'question', 'notice'] as const
export type MessageKind = (typeof MESSAGE_KINDS)[number]
export const isMessageKind = (v: unknown): v is MessageKind => (MESSAGE_KINDS as readonly string[]).includes(v as string)

/** One message per (sender → target) pair per window. */
export const MESSAGE_MIN_GAP_MS = 2000
/**
 * INCIDENTE.SERVER 06/12 — the route answers 504 `fleet_timeout` past this, never a hung request (the MCP client gives up at ~60 s).
 * CAVEAT: a 504 does NOT cancel the send. The delivery keeps running after the answer, so the message may still land;
 * a caller that retries on 504 can deliver it TWICE. There is no idempotent send id yet (not cheap: it needs a
 * dedupe store keyed by sender+id), so callers should check the target's conversation before repeating.
 */
export const SESSION_MESSAGE_DEADLINE_MS = 25_000

/** What the route answers: a status and a JSON body. */
export interface MessageRouteAnswer { status: number; body: MessageReply | { error: 'fleet_timeout'; message: string } }

/**
 * INCIDENTE.SERVER 06/12 — runs `send` (deps construction included) under the deadline. Past it the answer is 504
 * `fleet_timeout` with the sentence that says the message MAY still land; the timer is always cleared. Pure of the
 * route so the whole contract is testable with a short deadline.
 */
export async function answerWithinDeadline(send: () => Promise<MessageReply>, deadlineMs: number = SESSION_MESSAGE_DEADLINE_MS): Promise<MessageRouteAnswer> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>(r => { timer = setTimeout(() => r(null), deadlineMs) })
  const out = await Promise.race([send(), late]).finally(() => clearTimeout(timer))
  if (out === null) {
    return { status: 504, body: { error: 'fleet_timeout', message: `The session fleet did not answer within ${Math.round(deadlineMs / 1000)} s. The message may still be delivered: check the target before sending it again.` } }
  }
  return { status: messageStatus(out), body: out }
}

export interface MessageRequest {
  /** The target: managed id, conversation id, exact title or unique id prefix. */
  to: string
  kind: string
  body: string
  /**
   * Only with kind=handback: "I stopped on purpose, waiting for <this>" (an intermediate handback, not a final one).
   * Carried in the `session.handback` event so the engine does NOT close the worker between phases.
   */
  awaiting?: string
}

/** The longest `awaiting` / event text kept. */
export const AWAITING_MAX = 200
export const HANDBACK_TEXT_MAX = 2000

export interface SenderTask {
  taskId?: string
  subtaskId?: string
}

export interface MessageDeps {
  rows: () => Promise<readonly FleetRowForGroups[]>
  /** References kept in a worker's briefing follow a replaced parent's current successor. */
  resolveTarget?: (reference: string) => Promise<string>
  /** Type the text into one row through the composer's send path. */
  prompt: (rowId: string, text: string, origin: { from: string; kind: MessageKind }) => Promise<{ ok: boolean; message?: string; failure?: 'prompt' | 'ended' | 'unconfirmed' }>
  /** The task/subtask the sender is filed on, from the registry. */
  senderTask: (senderId: string) => Promise<SenderTask>
  /**
   * Record the mirror comment on the board. With `newThread` (kind=notice) the comment OPENS a thread and the
   * reply names it, so the receiver can be told where its reaction goes.
   */
  comment: (taskId: string, c: { author: string; body: string; subtaskId?: string; kind?: 'handback' | 'block'; session: string; message?: { to: string; kind: MessageKind; intermediate?: boolean }; newThread?: { id: string; title: string; kind: 'notice' } }) => Promise<{ ok: boolean; threadId?: string }>
  /** `handback` from a session filed on a subtask: move that subtask in_progress → in_review. */
  /**
   * Move the subtask to review. ENTREGA.GARANTIDA S2a: resolves `{ held }` — the guard's own sentence — when the store REFUSED
   * the move (the piece lacks the evidence its change needs); the handback itself is still delivered and recorded.
   */
  handbackSubtask?: (subtaskId: string, senderId?: string) => Promise<void | { held: string; code: string; missing: string[] }>
  /**
   * SESSÕES.FECHAR — a DELIVERED handback, as the `session.handback` event of the engine's flows bus (the engine records
   * it as the worker's handback evidence and, when `fechar-entregue` is enabled, closes the worker once it is stopped,
   * clean and saved). Best effort, never on the delivery path; absent / flows off = nothing.
   */
  handbackEvent?: (event: HandbackEvent) => Promise<unknown>
  /**
   * LIVE.COLUNAS-PRESAS (flow side): stamp the sender's piece with where its work lives (`piece-provenance.ts`) while the
   * sender is still registered — `fechar-entregue` may end it right after this handback. Best effort; absent = nothing.
   */
  stampProvenance?: (senderId: string) => Promise<void>
  /** Is the sender the leader of the target (the session whose team it is in)? Absent = nothing is queued. */
  leads?: (senderId: string, target: FleetRowForGroups) => Promise<boolean>
  /** Is the target the session that STARTED the sender (its parent / leader)? Such a notice never opens a turn. */
  startedBy?: (senderId: string, target: FleetRowForGroups) => Promise<boolean>
  /** Hold a notice for the target's next prompt. Absent = nothing is queued. */
  queueNotice?: (target: FleetRowForGroups, notice: { header: string; body: string }) => Promise<void>
  now: () => number
}

/** Running with no turn in progress: a typed line would START one. Anything else goes the ordinary way. */
const IDLE_STATES: ReadonlySet<string> = new Set(['waiting', 'idle', 'waiting-approval'])

async function queueIfItCanWait(senderId: string, target: FleetRowForGroups, body: string, deps: MessageDeps): Promise<boolean> {
  if (!deps.leads || !deps.queueNotice) return false
  const state = target.state ?? ''
  try {
    // A worker's notice to the session that started it waits even mid-turn: a typed line there still costs a reaction.
    const toParent = (IDLE_STATES.has(state) || state === 'working') && !!deps.startedBy && await deps.startedBy(senderId, target)
    if (!toParent && !IDLE_STATES.has(state)) return false
    if (!toParent && await deps.leads(senderId, target)) return false
    // No instruction line here: it says "no reply to the user", and it would ride beside the user's prompt.
    await deps.queueNotice(target, { header: messageHeader(senderId, 'notice'), body })
    return true
  } catch {
    return false
  }
}

export interface HandbackEvent { type: 'session.handback'; id: string; payload: { sessionId: string; to: string; at: string; taskId?: string; subtaskId?: string; text?: string; awaiting?: string } }

/** PURE. The flows event for a handback `senderId` delivered to `to` at `at` (ms). */
export function handbackFlowEvent(senderId: string, to: string, at: number, filed: SenderTask, extra: { text?: string; awaiting?: string } = {}): HandbackEvent {
  const iso = new Date(at).toISOString()
  return {
    type: 'session.handback',
    id: `session.handback:${senderId}:${iso}`,
    payload: { sessionId: senderId, to, at: iso, ...(filed.taskId ? { taskId: filed.taskId } : {}), ...(filed.subtaskId ? { subtaskId: filed.subtaskId } : {}),
      ...(extra.text ? { text: extra.text } : {}), ...(extra.awaiting ? { awaiting: extra.awaiting } : {}) },
  }
}

export type MessageReply =
  | { ok: true; to: string; kind: MessageKind; delivered: boolean; /** kind=notice held for the idle target's next prompt. */ queued?: true; message: string; mirrored: boolean;/** kind=notice: the thread opened for it on the sender's task. */ threadId?: string;/** FLUXO.AVISOS 8: read as one slice of a longer piece. */ intermediate?: boolean; /** S2a: the move to review was REFUSED (handback held): its code and what is missing. */ held?: { code: string; missing: string[] } }
  | { ok: false; code: string; message: string; matches?: string[] }

const MESSAGES: Record<string, string> = {
  unverified_sender: 'Only a session started by agentistics can send messages (its identity could not be verified).',
  missing_argument: '`to`, `kind` and a non-empty `body` are required.',
  bad_kind: 'kind must be handback, block, question or notice.',
  bad_awaiting: '`awaiting` is only valid with kind=handback, and must be one line of at most 200 characters.',
  no_such_session: 'No session on this machine matches that reference.',
  ambiguous_session: 'More than one session matches that reference; use its id.',
  self: 'A session cannot message itself.',
  rate_limited: 'Too many messages to this session; wait a couple of seconds.',
  not_delivered: 'The message could not be delivered.',
  target_blocked: 'The target is waiting on an approval prompt on its screen, so the message was NOT delivered — send it again once the prompt is answered.',
  not_confirmed: 'The target is running but did not confirm it took the message; it may or may not have arrived — check before sending it again.',
}

const fail = (code: string, message?: string, matches?: string[]): MessageReply => ({
  ok: false, code, message: message ?? MESSAGES[code] ?? code, ...(matches && matches.length > 0 ? { matches } : {}),
})

/** The header word of a `notice`: it tells the receiving model, in the message itself, that no answer is expected. */
export const NOTICE_HEADER_KIND = 'notice — no reply needed'

/** The title of a notice's thread: its first line, cut short (the thread store trims it again). */
export function noticeThreadTitle(body: string): string {
  const first = body.split('\n').find(l => l.trim())?.trim() ?? ''
  const line = first.length > 80 ? `${first.slice(0, 79)}…` : first
  return line || 'Notice'
}

/** The one-line header every delivered message starts with. */
export function messageHeader(senderId: string, kind: MessageKind): string {
  return `[from session ${senderId} · ${kind === 'notice' ? NOTICE_HEADER_KIND : kind}]`
}

/** Pair → last accepted send, epoch ms. */
const lastSent = new Map<string, number>()
export function resetMessageRateLimit(): void { lastSent.clear() }

export async function sendSessionMessage(
  senderId: string | null,
  req: MessageRequest,
  deps: MessageDeps,
): Promise<MessageReply> {
  if (!senderId) return fail('unverified_sender')
  const to = req.to?.trim() ?? ''
  const body = req.body?.trim() ?? ''
  if (!to || !body) return fail('missing_argument')
  if (!isMessageKind(req.kind)) return fail('bad_kind')
  const kind = req.kind
  const awaiting = typeof req.awaiting === 'string' ? req.awaiting.trim() : ''
  if (req.awaiting !== undefined && req.awaiting !== null && (typeof req.awaiting !== 'string' || (awaiting && (kind !== 'handback' || /[\r\n]/.test(awaiting) || [...awaiting].length > AWAITING_MAX)))) return fail('bad_awaiting')

  const rows = await deps.rows().catch(() => [] as FleetRowForGroups[])
  const currentTo = deps.resolveTarget ? await deps.resolveTarget(to).catch(() => to) : to
  const r = resolveSessionForGroup(rows, currentTo)
  if (!r.ok) return fail(r.code, undefined, r.matches)
  const target = r.session
  if (target.id === senderId || (target.conversationId && target.conversationId === senderId)) return fail('self')

  const pair = `${senderId}→${target.id}`
  const t = deps.now()
  const prev = lastSent.get(pair)
  if (prev !== undefined && t - prev < MESSAGE_MIN_GAP_MS) return fail('rate_limited')

  const filed = await deps.senderTask(senderId).catch((): SenderTask => ({}))
  let mirrored = false
  // The text typed into a NOTICE's receiver names the one place a reaction goes: a thread on the sender's
  // task (owner, 27/11: the reply belongs there, never in a turn addressed to the person). Only the ID is
  // chosen here — the thread is opened AFTER delivery, so the board never shows a notice nobody received.
  const planned: NoticeThreadRef | undefined = kind === 'notice' && filed.taskId ? { taskId: filed.taskId, threadId: newThreadId() } : undefined

  // A notice from anyone but the target's own leader can wait: typed into an IDLE session it would open a
  // whole turn. It is queued and rides in front of that session's next prompt (`notice-queue.ts`).
  // A store that fails, or a leadership that cannot be read, falls back to typing it.
  const queued = kind === 'notice' && await queueIfItCanWait(senderId, target, body, deps)
  let sentMessage: string | undefined
  if (!queued) {
    const typed = kind === 'notice' ? `${body}\n${noticeInstruction(planned)}` : body
    const sent = await deps.prompt(target.id, `${messageHeader(senderId, kind)}\n${typed}`, { from: senderId, kind })
    if (!sent.ok) {
      // Three different facts, three different answers: a dialog is open (nothing was typed — retry
      // after it is answered), the pane is gone (a real end), or the keys went in and the submit could
      // not be confirmed (the message may have arrived; the sender must look before it resends).
      // `ended` is never said of a live session.
      if (sent.failure === 'prompt') return fail('target_blocked')
      if (sent.failure === 'unconfirmed') return fail('not_confirmed', sent.message)
      return fail('not_delivered', sent.message)
    }
    sentMessage = sent.message
    noteMessageTo(target.id, t, { from: senderId, kind })
  }
  lastSent.set(pair, t)

  // Delivered or queued: now record the notice. A board refusal does not undo it.
  let noticeThread: NoticeThreadRef | undefined
  if (planned) {
    const res = await deps.comment(planned.taskId, {
      author: `session:${senderId.slice(0, 8)}`,
      body,
      ...(filed.subtaskId ? { subtaskId: filed.subtaskId } : {}),
      session: senderId,
      message: { to: target.id, kind },
      newThread: { id: planned.threadId, title: noticeThreadTitle(body), kind: 'notice' },
    }).catch((): { ok: boolean; threadId?: string } => ({ ok: false }))
    mirrored = res.ok
    if (res.ok && res.threadId) noticeThread = { taskId: planned.taskId, threadId: res.threadId }
  }

  let held: { held: string; code: string; missing: string[] } | undefined
  // FLUXO.AVISOS 8: an `awaiting` handback — or one whose text says it is part N of M — is one slice of a longer piece. It is
  // recorded and delivered, but it does not move the subtask to review and is not listed as delivered in the check-in.
  const verdict = kind === 'handback' ? judgeHandback(body, awaiting) : { intermediate: false } as HandbackVerdict
  if (filed.taskId && kind !== 'notice') {
    const res = await deps.comment(filed.taskId, {
      author: `session:${senderId.slice(0, 8)}`,
      body,
      ...(filed.subtaskId ? { subtaskId: filed.subtaskId } : {}),
      ...(kind === 'handback' || kind === 'block' ? { kind } : {}),
      session: senderId,
      message: { to: target.id, kind, ...(verdict.intermediate ? { intermediate: true } : {}) },
    }).catch(() => ({ ok: false }))
    mirrored = res.ok
    // Awaited (bounded inside) BEFORE the handback event, which is what lets fechar-entregue close the sender.
    if (kind === 'handback' && filed.subtaskId && deps.stampProvenance) await deps.stampProvenance(senderId).catch(() => undefined)
    if (kind === 'handback' && !verdict.intermediate && filed.subtaskId && deps.handbackSubtask) {
      // The comment is already recorded; a refusal by the store's guard HOLDS the move (the subtask stays where it was).
      const moved = await deps.handbackSubtask(filed.subtaskId, senderId).catch(() => undefined)
      if (moved) held = moved
    }
  }
  // The engine reads `awaiting` as "do not close this worker between phases": an inferred slice is sent the same way.
  const eventAwaiting = awaiting || (verdict.source === 'inferred' ? `progress: ${verdict.marker}`.slice(0, AWAITING_MAX) : '')
  if (kind === 'handback' && deps.handbackEvent) void deps.handbackEvent(handbackFlowEvent(senderId, target.id, t, filed, { text: body.slice(0, HANDBACK_TEXT_MAX), ...(eventAwaiting ? { awaiting: eventAwaiting } : {}) })).catch(() => {})
  const note = verdict.source === 'inferred' && verdict.marker ? ` ${intermediateNote(verdict.marker)}` : ''
  const heldNote = held ? ` Handback held: the piece stays where it was — ${held.held}` : ''
  const outcome = queued
    ? { delivered: false, queued: true as const, message: 'Queued: the target is idle, so no turn was opened; it reads this in front of its next prompt, grouped with the other notices (at most 5 per sender are kept).' }
    : { delivered: true, message: `${sentMessage ?? 'Delivered.'}${note}${heldNote}` }
  return { ok: true, to: target.id, kind, ...outcome, mirrored,...(noticeThread ? { threadId: noticeThread.threadId } : {}), ...(verdict.intermediate ? { intermediate: true } : {}), ...(held ? { held: { code: held.code, missing: held.missing } } : {}) }
}

export function messageStatus(out: MessageReply): number {
  if (out.ok) return 200
  if (out.code === 'unverified_sender') return 403
  if (out.code === 'no_such_session') return 404
  if (out.code === 'ambiguous_session') return 409
  if (out.code === 'rate_limited') return 429
  if (out.code === 'not_delivered') return 502
  if (out.code === 'not_confirmed') return 502
  if (out.code === 'target_blocked') return 409
  return 400
}

/** The real dependencies: the fleet, the composer's prompt action, the registry and the board. */
export async function defaultMessageDeps(): Promise<MessageDeps> {
  return {
    rows: async () => (await (await import('./fleet-web')).readFleet('en')).rows,
    resolveTarget: async reference => {
      const { readRegistry } = await import('./registry')
      const { messageTargetFor } = await import('./team-links')
      // Registry, not the fleet: the retired parent can already be absent from it. Matches by managed
      // or conversation id only, and redirects only a retired leader to a LIVE successor.
      return messageTargetFor(await readRegistry(), reference)
    },
    prompt: async (rowId, text, origin) => {
      const { runFleetAction } = await import('./fleet-web')
      const out = await runFleetAction('en', { action: 'prompt', id: rowId, text }, origin)
      return { ok: out.ok, ...(out.message ? { message: out.message } : {}), ...(out.failure ? { failure: out.failure } : {}) }
    },
    senderTask: async id => {
      const { readRegistry } = await import('./registry')
      const row = (await readRegistry()).find(m => m.id === id)
      return { ...(row?.taskId ? { taskId: row.taskId } : {}), ...(row?.subtaskId ? { subtaskId: row.subtaskId } : {}) }
    },
    comment: async (taskId, c) => {
      const { addComment } = await import('./task-web')
      const res = await addComment(taskId, c)
      return res.ok ? { ok: true, ...(res.threadId ? { threadId: res.threadId } : {}) } : { ok: false }
    },
    handbackSubtask: async (subtaskId, senderId) => {
      const tw = await import('./task-web')
      const { statusAfterHandback } = await import('./task-model')
      const w = await (await import('./task-source')).loadTaskWorld()
      const sub = w.book.subtasks.find(s => s.id === subtaskId)
      const next = sub ? statusAfterHandback(sub.status) : null
      if (!next) return
      // The handback is the SESSION's act: a proven session context, never the owner's (guard A binds it like everyone).
      const out = await tw.patchSubtask(subtaskId, { status: next }, senderId ? { principal: { kind: 'session', id: senderId, via: 'token' } } : { principal: { kind: 'unattributed' } })
      if (!out.ok && 'guard' in out) return { held: out.guard.message, code: out.guard.code, missing: out.guard.missing }
      // B.2 S1 (§4, AC-23): ANY refusal of the move holds the handback — the sender must not believe the piece moved.
      if (!out.ok) {
        const missing = 'missing' in out ? out.missing : 'openCriteria' in out ? out.openCriteria.map(c => c.key) : []
        const sentence = out.message === 'criteria_unverified'
          ? `criteria_unverified: attach the evidence and mark ${missing.join(', ')} met before the handback (agentistics_task_criteria)`
          : out.message === 'criteria_open' ? `criteria_open: ${missing.join(', ')} still open` : out.message
        return { held: sentence, code: out.message, missing }
      }
    },
    handbackEvent: async event => {
      const { flowsExperimentalOn } = await import('../native-gate')
      if (!flowsExperimentalOn()) return
      const { engine } = await import('../engine/load')
      return engine()?.flows?.emit?.(event)
    },
    stampProvenance: async senderId => (await import('../delivery/host')).stampProvenanceOfSession(senderId),
    leads: async (senderId, target) => {
      const { readRegistry } = await import('./registry')
      const { namesParent, currentLeaderId } = await import('./team-links')
      const registry = await readRegistry()
      const row = registry.find(m => m.id === target.id)
      if (!row) return false
      const sender = registry.find(m => m.id === senderId) ?? { id: senderId }
      return namesParent(row, sender) || (!!row.parentSessionId && currentLeaderId(registry, row.parentSessionId) === senderId)
    },
    startedBy: async (senderId, target) => {
      const { readRegistry } = await import('./registry')
      const { namesParent } = await import('./team-links')
      const registry = await readRegistry()
      const sender = registry.find(m => m.id === senderId)
      const row = registry.find(m => m.id === target.id)
      return !!sender && !!row && namesParent(sender, row)
    },
    queueNotice: async (target, notice) => {
      if (!await (await import('./registry')).queueSessionNotice(target.id, notice)) throw new Error('no registry row to hold the notice')
    },
    now: () => Date.now(),
  }
}
