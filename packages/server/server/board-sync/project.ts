/** §11 local → wire. Whitelist per kind: a local field not listed here never leaves the machine. */
import { getRecord, type Record_ } from './book'
import { findSession, personName, sessionRefOf, type ClientContext } from './context'
import { histRef, wireId } from './ids'
import type { LocalCriterion, LocalDueReason, LocalSubtask, LocalTask, RegistryRow, SyncState } from './local'
import { eventDetail, eventFromTo, isHeld, markOne, neutralize, neutralText } from './text'
import type { Actor, BoardKind, SessionRef, WireFields } from './wire'

/** Who made a local edit. `author` is the app's free text, resolved by §2.3. */
export type ActorHint =
  | { session: string }
  /** The machine owner, from the UI/CLI: their own name is the only person label ever sent. */
  | { person: true }
  | { system: 'guard' | 'flow' | 'engine' }
  | { author: string }

export function actorOf(ctx: ClientContext, hint: ActorHint): Actor {
  const asSession = (id: string): Actor => {
    const harness = findSession(ctx, id)?.harness
    return { kind: 'session', session: sessionRefOf(ctx, id), ...(harness ? { harness } : {}) }
  }
  const own = personName(ctx, ctx.userId)
  const person = (named: boolean): Actor => ({ kind: 'person', ...(named && own ? { label: ctx.scrub(own).slice(0, 64) } : {}) })
  if ('session' in hint) return asSession(hint.session)
  if ('person' in hint) return person(true)
  if ('system' in hint) return { kind: 'system', label: hint.system }
  const known = findSession(ctx, hint.author)
  if (known) return asSession(known.id)
  // free text is never promoted to a label: only the owner's own name comes back as one
  return person(hint.author === own)
}

const put = (out: WireFields, name: string, value: unknown): void => {
  if (value !== undefined) out[name] = value
}

const copy = (out: WireFields, src: object, names: readonly string[]): void => {
  for (const n of names) put(out, n, (src as Record<string, unknown>)[n])
}

/** §2.2 rule 2 (0.2.1) then §2.4: a text a session or the product may have filled from a held card. */
export const safe = (ctx: ClientContext, state: SyncState, s: string): string =>
  ctx.scrub(neutralText(state.book, s, state.side.trash, state.side.released))
const safeOpt = (ctx: ClientContext, state: SyncState, s: string | undefined): string | undefined =>
  s === undefined ? undefined : safe(ctx, state, s)

const dueReason = (ctx: ClientContext, state: SyncState, r: LocalDueReason | undefined) =>
  r ? { at: r.at, reason: safe(ctx, state, r.reason), from: r.from, to: r.to } : undefined

function statusGroup(ctx: ClientContext, state: SyncState, e: LocalTask | LocalSubtask, sub: boolean) {
  return {
    status: wireId(state, e.status),
    ...(sub ? { done: e.status === 'done' } : {}),
    blockedReason: safeOpt(ctx, state, e.blockedReason) ?? null,
    deliveredAt: e.deliveredAt ?? null,
  }
}

function textFields(ctx: ClientContext, out: WireFields, e: LocalTask | LocalSubtask, names: readonly ('detail' | 'notes')[]): void {
  if (isHeld(e, 'title')) out.textFrom = 'request'
  else out.title = ctx.scrub(e.title)
  for (const n of names) {
    const v = (e as unknown as Record<string, unknown>)[n] as string | undefined
    if (v !== undefined && !isHeld(e, n)) out[n] = ctx.scrub(v)
  }
}

const ids = (state: SyncState, list: readonly string[] | undefined): string[] | undefined =>
  list?.length ? list.map((i) => wireId(state, i)) : undefined

/** A local actor-ish string inside a criterion becomes an `Actor` (§2.3). */
const by = (ctx: ClientContext, text: string): Actor => actorOf(ctx, { author: text })

function criterionFields(ctx: ClientContext, state: SyncState, rec: Record_): WireFields {
  const c = rec.data as unknown as LocalCriterion
  const out: WireFields = {
    taskId: wireId(state, rec.taskId!),
    subtaskId: rec.subtaskId ? wireId(state, rec.subtaskId) : null,
    key: c.key,
    text: safe(ctx, state, c.text),
    verify: c.verify,
    state: c.state,
  }
  if (c.reqKeys?.length) out.reqKeys = c.reqKeys
  if (c.met) {
    const { by: who, commentId, ...rest } = c.met
    out.met = { ...rest, by: by(ctx, who), ...(commentId ? { commentId: wireId(state, commentId) } : {}) }
  }
  if (c.failed) out.failed = { ...c.failed, by: by(ctx, c.failed.by), reason: safe(ctx, state, c.failed.reason) }
  if (c.waiver) out.waiver = { ...c.waiver, by: by(ctx, c.waiver.by), reason: safe(ctx, state, c.waiver.reason) }
  copy(out, c, ['textHash', 'specRef'])
  return out
}

/** §2.2 rule 2: a `config.method` an assistant filled from the card is neutralised and scrubbed like any generated text. */
function attemptConfig(ctx: ClientContext, state: SyncState, config: unknown): unknown {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config
  const c = config as Record<string, unknown>
  return typeof c.method === 'string' ? { ...c, method: safe(ctx, state, c.method) } : config
}

/** `sets` fields (labels, blockedBy) are returned as arrays; the outbox turns them into deltas on patch. */
export function projectRecord(ctx: ClientContext, state: SyncState, kind: BoardKind, rec: Record_): WireFields {
  const d = rec.data as Record<string, any>
  const out: WireFields = {}
  switch (kind) {
    case 'task': {
      const t = d as unknown as LocalTask
      markOne(t, ['title', 'detail'], ctx.engineLinked?.())
      textFields(ctx, out, t, ['detail'])
      out.statusGroup = statusGroup(ctx, state, t, false)
      copy(out, t, ['startedAt', 'priority', 'rank', 'repo', 'createdAt', 'dueDate', 'startDate', 'dueEstimated'])
      put(out, 'type', t.type === undefined ? undefined : wireId(state, t.type))
      put(out, 'labels', t.labels?.length ? t.labels.map((l) => safe(ctx, state, l)) : undefined)
      put(out, 'blockedBy', ids(state, t.blockedBy))
      put(out, 'dueReason', dueReason(ctx, state, t.dueReason))
      break
    }
    case 'subtask': {
      const s = d as unknown as LocalSubtask
      markOne(s, ['title', 'notes'], ctx.engineLinked?.())
      out.taskId = wireId(state, s.taskId)
      textFields(ctx, out, s, ['notes'])
      out.statusGroup = statusGroup(ctx, state, s, true)
      copy(out, s, ['startedAt', 'priority', 'assignee', 'dueDate', 'startDate', 'dueEstimated', 'triage', 'isGroup', 'ci', 'provenance', 'createdAt'])
      put(out, 'groupId', s.groupId === undefined ? undefined : wireId(state, s.groupId))
      put(out, 'parentGroupId', s.parentGroupId === undefined ? undefined : wireId(state, s.parentGroupId))
      put(out, 'blockedBy', ids(state, s.blockedBy))
      put(out, 'dueReason', dueReason(ctx, state, s.dueReason))
      // a sessionId pointing at a remote reference never travels back as ours
      put(out, 'session', s.sessionId === undefined ? undefined : sessionRefOf(ctx, s.sessionId))
      break
    }
    case 'link':
      out.taskId = wireId(state, rec.taskId!)
      out.url = ctx.scrub(d.url)
      put(out, 'label', safeOpt(ctx, state, d.label))
      put(out, 'kind', d.kind)
      break
    case 'attempt':
      out.taskId = wireId(state, d.taskId)
      out.label = safe(ctx, state, d.label)
      copy(out, d, ['status', 'startedAt', 'deliveredAt'])
      put(out, 'config', attemptConfig(ctx, state, d.config))
      break
    case 'comment':
      out.taskId = wireId(state, d.taskId)
      put(out, 'subtaskId', d.subtaskId === undefined ? undefined : wireId(state, d.subtaskId))
      out.body = ctx.scrub(d.body)
      put(out, 'threadId', d.threadId === undefined ? undefined : wireId(state, d.threadId))
      copy(out, d, ['role', 'kind', 'createdAt'])
      put(out, 'session', d.sessionId === undefined ? undefined : sessionRefOf(ctx, d.sessionId))
      if (d.attachments?.length) {
        out.attachments = (d.attachments as { name: string; path: string }[]).map((a) => {
          const size = ctx.attachmentSize?.(a.path)
          return { name: a.name, ...(size === undefined ? {} : { size }) }
        })
      }
      break
    case 'thread': {
      out.taskId = wireId(state, d.taskId)
      put(out, 'subtaskId', d.subtaskId === undefined ? undefined : wireId(state, d.subtaskId))
      out.title = safe(ctx, state, d.title)
      copy(out, d, ['kind', 'createdAt', 'resolvedAt'])
      if (d.participants?.length) {
        out.participants = (d.participants as { sessionId: string; harness?: string; joinedAt: string }[]).map((p) => ({
          session: participantRef(ctx, p.sessionId),
          ...(p.harness ? { harness: p.harness } : {}),
          joinedAt: p.joinedAt,
        }))
      }
      break
    }
    case 'file':
      out.taskId = wireId(state, d.taskId)
      copy(out, d, ['name', 'size', 'kind', 'createdAt'])
      break
    case 'criterion':
      return criterionFields(ctx, state, rec)
    case 'event': {
      out.taskId = wireId(state, d.taskId)
      put(out, 'subtaskId', d.subtaskId === undefined ? undefined : wireId(state, d.subtaskId))
      copy(out, d, ['at', 'kind'])
      for (const [name, cut] of [['detail', eventDetail], ['from', eventFromTo], ['to', eventFromTo]] as const) {
        const raw = d[name] as string | undefined
        if (raw === undefined) continue
        const neutral = neutralize(state.book, raw, state.side.trash, state.side.released)
        if (neutral !== undefined) out[name] = cut(ctx.scrub(neutral))
      }
      break
    }
    case 'status':
      out.label = ctx.scrub(d.label)
      copy(out, d, ['color', 'order', 'stage'])
      break
    case 'type':
      out.label = ctx.scrub(d.label)
      copy(out, d, ['color', 'order'])
      break
    case 'sessionLink':
      return historicalOrNativeFields(ctx, state, d as { id: string })
  }
  return out
}

function participantRef(ctx: ClientContext, sessionId: string): SessionRef {
  const remote = /^remote:([^:]+):(.+)$/.exec(sessionId)
  return remote ? { machineId: remote[1]!, ref: remote[2]! } : sessionRefOf(ctx, sessionId)
}

/** `hist:` / `native:` links (they live in the book). `note`, `label`, `cwd` never travel. */
function historicalOrNativeFields(ctx: ClientContext, state: SyncState, d: Record<string, any>): WireFields {
  const out: WireFields = { taskId: wireId(state, d.taskId) }
  put(out, 'subtaskId', d.subtaskId === undefined ? undefined : wireId(state, d.subtaskId))
  if (String(d.id).startsWith('hist:')) {
    out.session = { machineId: ctx.machineId, ref: histRef(d.conversationId), conversationId: d.conversationId }
    out.harness = d.harness
  } else {
    out.session = { machineId: ctx.machineId, ref: d.sessionId }
    out.harness = 'native'
    put(out, 'usage', d.usage)
  }
  out.linkedAt = d.linkedAt
  return out
}

/** `reg:` link of a fleet registry row. A row with only a task NAME goes through the legacy id and the id map (S11). */
export function registryLink(
  ctx: ClientContext, state: SyncState, row: RegistryRow, legacyLocal: (name: string) => string,
): WireFields | null {
  const local = row.taskId ?? (row.task === undefined ? undefined : legacyLocal(row.task))
  if (local === undefined || !getRecord(state.book, 'task', local)) return null
  const out: WireFields = { taskId: wireId(state, local) }
  put(out, 'subtaskId', row.subtaskId === undefined ? undefined : wireId(state, row.subtaskId))
  put(out, 'attemptId', row.attemptId)
  out.session = {
    machineId: ctx.machineId, ref: row.id, ...(row.conversationId ? { conversationId: row.conversationId } : {}),
  }
  out.harness = row.harness
  put(out, 'linkedAt', row.linkedAt)
  return out
}
