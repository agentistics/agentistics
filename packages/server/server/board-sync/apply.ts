/** §11 wire → local, and §5.3 "taking an entity". Applied as the book's own principal: no local guard runs here (S12). */
import { cascadeOf, getRecord, putRecord, removeRecord, type Record_ } from './book'
import { hhmm, personName, type ClientContext } from './context'
import { localId } from './ids'
import { keyOf, type LocalCriterion, type LocalParticipant, type SyncState } from './local'
import { LIMITS, PROTECTED_STATUSES, type Actor, type Author, type BoardKind, type Entity, type SessionRef } from './wire'
import { HARNESS_LABELS } from '@agentistics/core'

export const isOurMachine = (state: SyncState, machineId: string | undefined): boolean =>
  machineId !== undefined && state.side.machineIds.includes(machineId)

/** The catalogue owns display names, including the native runtime's surface id. */
const harnessLabel = (id: string): string => (HARNESS_LABELS as Record<string, string>)[id === 'native' ? 'agentistics' : id] ?? id

/** §11.3 display of an actor from elsewhere. A session never shows a title. */
export function displayActor(ctx: ClientContext, userId: string, actor: Actor, at: string): string {
  const name = userId === 'removed' ? 'Pessoa removida' : (personName(ctx, userId) ?? 'Pessoa')
  if (actor.kind === 'session') {
    const h = actor.harness ? ` · ${harnessLabel(actor.harness)}` : ''
    return `Sessão de ${name}${h} · ${hhmm(ctx, at)}`
  }
  if (actor.kind === 'system') return actor.label ?? 'sistema'
  return actor.label ?? name
}

export const display = (ctx: ClientContext, a: Author, at: string): string => displayActor(ctx, a.userId, a.actor, at)

type Obj = Record<string, any>

const set = (d: Obj, k: string, v: unknown): void => {
  if (v === null || v === undefined) delete d[k]
  else d[k] = v
}

/** Keys that hold ids of other entities. */
const REF_FIELDS = new Set(['taskId', 'subtaskId', 'groupId', 'parentGroupId', 'threadId'])

const DIRECT: Partial<Record<BoardKind, readonly string[]>> = {
  task: ['detail', 'startedAt', 'priority', 'rank', 'repo', 'createdAt', 'dueDate', 'startDate', 'dueEstimated'],
  subtask: ['notes', 'startedAt', 'priority', 'assignee', 'dueDate', 'startDate', 'dueEstimated', 'triage', 'isGroup', 'ci', 'provenance', 'createdAt', 'taskId', 'groupId', 'parentGroupId'],
  attempt: ['taskId', 'label', 'config', 'status', 'startedAt', 'deliveredAt'],
  comment: ['taskId', 'subtaskId', 'body', 'threadId', 'role', 'kind', 'createdAt'],
  thread: ['taskId', 'subtaskId', 'title', 'kind', 'createdAt', 'resolvedAt'],
  file: ['taskId', 'name', 'size', 'kind', 'createdAt'],
  event: ['taskId', 'subtaskId', 'at', 'kind', 'detail', 'from', 'to'],
  status: ['label', 'color', 'order', 'stage'],
  type: ['label', 'color', 'order'],
  link: ['url', 'label', 'kind'],
  criterion: ['key', 'text', 'verify', 'reqKeys', 'state', 'textHash', 'specRef'],
}

/** The local synthetic title of a marked entity received from elsewhere (§2.2 rule 4, N8). Never sent: it is held. */
export function syntheticTitle(ctx: ClientContext, author: Author, at: string): string {
  const name = author.userId === 'removed' ? 'pessoa removida' : (personName(ctx, author.userId) ?? 'pessoa')
  return `Pedido de ${name} · ${hhmm(ctx, at)}`
}

function remoteSession(state: SyncState, key: string, d: Obj, name: string, ref: SessionRef | null): void {
  if (ref === null || ref === undefined) {
    delete d[name]
    delete state.side.remote.sessionRefs[key]
  } else if (isOurMachine(state, ref.machineId)) {
    d[name] = ref.ref
    delete state.side.remote.sessionRefs[key]
  } else {
    delete d[name]
    state.side.remote.sessionRefs[key] = { ...ref }
  }
}

function criterionBy(ctx: ClientContext, state: SyncState, ours: boolean, prev: string | undefined, entry: Obj, userId: string): Obj {
  const actor = entry.by as Actor
  const mine = ours || isOurMachine(state, actor.session?.machineId)
  const text = mine && prev !== undefined ? prev : displayActor(ctx, userId, actor, entry.at as string)
  return { ...entry, by: text, ...(entry.commentId ? { commentId: localId(state, entry.commentId) } : {}) }
}

export interface TakeOptions {
  /** Wire field names with a pending op: they are not overwritten and keep their base (§5.1.3). */
  skip?: ReadonlySet<string>
  /** A pending delete: the local copy is already trashed, do not bring it back. */
  deletedLocally?: boolean
  at: string
  /** Why a tombstone trashes (group name for the trash). */
  trashGroup?: string
}

/** Move the local entity and its local cascade to the trash and record the local tombstone (S8). */
export function trashLocal(state: SyncState, kind: BoardKind, lid: string, at: string, group: string): void {
  const items = cascadeOf(state.book, kind, lid)
  for (const { kind: k, rec } of items) {
    state.side.trash.push({
      entity: {
        kind: k, id: rec.data.id, data: structuredClone(rec.data),
        ...(rec.taskId ? { taskId: rec.taskId } : {}), ...(rec.subtaskId ? { subtaskId: rec.subtaskId } : {}),
      },
      at,
      group,
    })
    removeRecord(state.book, k, rec.data.id)
  }
  const key = keyOf(kind, state.side.idMap[lid] ?? lid)
  if (!state.side.tombstones.includes(key)) state.side.tombstones.push(key)
  if (kind === 'task' && !state.book.tombstones.includes(lid)) state.book.tombstones.push(lid)
}

/** Bring a trash group back (undo of a refused delete, or a restore), parents first. */
export function untrash(state: SyncState, group: string): void {
  const mine = state.side.trash.filter((t) => t.group === group)
  const rank = (k: BoardKind) => (k === 'task' ? 0 : k === 'subtask' ? 1 : 2)
  for (const t of [...mine].sort((a, b) => rank(a.entity.kind) - rank(b.entity.kind))) {
    const rec: Record_ = { data: structuredClone(t.entity.data) as Record_['data'] }
    if (t.entity.taskId) rec.taskId = t.entity.taskId
    if (t.entity.subtaskId) rec.subtaskId = t.entity.subtaskId
    putRecord(state.book, t.entity.kind, rec)
    const key = keyOf(t.entity.kind, state.side.idMap[t.entity.id] ?? t.entity.id)
    state.side.tombstones = state.side.tombstones.filter((k) => k !== key)
    if (t.entity.kind === 'task') state.book.tombstones = state.book.tombstones.filter((i) => i !== t.entity.id)
  }
  state.side.trash = state.side.trash.filter((t) => t.group !== group)
}

/** Returns the keys that changed (for auto-advance and criterion renumbering). */
export function takeEntity(ctx: ClientContext, state: SyncState, entity: Entity, opts: TakeOptions): boolean {
  const { kind } = entity
  const lid = localId(state, entity.id)
  const key = keyOf(kind, entity.id)
  if (entity.deleted) {
    delete state.side.fields[key]
    delete state.side.sets[key]
    delete state.side.created[key]
    delete state.side.remote.sessionRefs[key]
    trashLocal(state, kind, lid, opts.at, opts.trashGroup ?? `pull:${entity.rev}`)
    return true
  }
  if (opts.deletedLocally) return false
  if (!(kind in DIRECT) && kind !== 'sessionLink') return false // an unknown kind is ignored (§1)

  const ours = isOurMachine(state, entity.createdBy.machineId)
  state.side.tombstones = state.side.tombstones.filter((k) => k !== key)
  state.side.created[key] = { rev: entity.createdRev, ours }
  const skip = opts.skip ?? new Set<string>()
  const fields = entity.fields
  const times = Object.values(fields).map((f) => f.at).sort()

  const existing = getRecord(state.book, kind, lid)
  const isNew = !existing
  const d: Obj = existing ? existing.data : { id: lid }
  const taskRef = fields.taskId?.v as string | undefined
  const subRef = fields.subtaskId?.v as string | null | undefined
  const rec: Record_ = existing ?? { data: d as Record_['data'] }
  if (kind === 'link' || kind === 'criterion') {
    if (taskRef !== undefined) rec.taskId = localId(state, taskRef)
    if (subRef) rec.subtaskId = localId(state, subRef)
    else if (subRef === null) delete rec.subtaskId
  }

  if (kind === 'sessionLink') return takeSessionLink(state, entity, d, key, existing !== undefined, skip)

  const marked = fields.textFrom?.v === 'request'
  for (const name of DIRECT[kind] ?? []) {
    const f = fields[name]
    if (!f || skip.has(name)) continue
    // rule 4: absent never clears (we only visit present fields); a held value is never cleared by a null either
    if (marked && (name === 'detail' || name === 'notes') && f.v === null) continue
    set(d, name, REF_FIELDS.has(name) && typeof f.v === 'string' ? localId(state, f.v) : f.v)
  }

  if (kind === 'task' || kind === 'subtask') {
    if (fields.statusGroup && !skip.has('statusGroup')) {
      const sg = fields.statusGroup.v as Obj
      d.status = localId(state, sg.status)
      set(d, 'blockedReason', sg.blockedReason)
      set(d, 'deliveredAt', sg.deliveredAt)
      if (kind === 'subtask') d.done = d.status === 'done'
    }
    // N8 / 0.2.1: the synthetic title's time is the entity's `createdAt` (the earliest field time when absent)
    const created = typeof fields.createdAt?.v === 'string' ? (fields.createdAt.v as string) : undefined
    takeText(ctx, d, entity, skip, isNew, created ?? times[0] ?? opts.at)
    for (const name of ['blockedBy', 'labels'] as const) {
      const f = fields[name]
      if (!f || skip.has(name)) continue
      const v = (f.v as string[] | null) ?? []
      set(d, name, v.length ? v.map((x) => (name === 'blockedBy' ? localId(state, x) : x)) : null)
    }
    if (kind === 'task' && fields.type && !skip.has('type')) set(d, 'type', fields.type.v === null ? null : localId(state, fields.type.v as string))
    if (fields.dueReason && !skip.has('dueReason')) {
      const v = fields.dueReason.v as Obj | null
      set(d, 'dueReason', v ? { ...v, by: display(ctx, fields.dueReason.by, fields.dueReason.at), ...(d.dueReason?.requested ? { requested: d.dueReason.requested } : {}) } : null)
    }
    if (kind === 'task' && fields.claim && !skip.has('claim')) takeClaim(ctx, state, d, fields.claim.v as Obj | null)
    if (kind === 'subtask' && fields.session && !skip.has('session')) {
      remoteSession(state, key, d, 'sessionId', fields.session.v as SessionRef | null)
    }
  }

  const authorText = () => display(ctx, entity.createdBy, times[0] ?? opts.at)
  // S2: authors of this machine stay local; only an entity from elsewhere gets the display rule
  const takeAuthor = (name: string) => {
    if (!ours || d[name] === undefined) d[name] = authorText()
  }
  if (kind === 'comment') {
    takeAuthor('author')
    if (fields.session && !skip.has('session')) remoteSession(state, key, d, 'sessionId', fields.session.v as SessionRef | null)
    if (fields.attachments && !skip.has('attachments')) {
      const list = (fields.attachments.v as { name: string; size?: number }[] | null) ?? []
      if (!ours || !d.attachments) {
        set(d, 'remoteAttachments', list.length ? list : null)
        if (list.length) state.side.remote.attachments[key] = list
      }
    }
    d.body ??= ''
  }
  if (kind === 'thread') {
    takeAuthor('openedBy')
    if (!ours && entity.createdBy.actor.session) d.openedBySession = `remote:${entity.createdBy.machineId}:${entity.createdBy.actor.session.ref}`
    if (fields.participants && !skip.has('participants')) d.participants = participants(state, fields.participants.v as Obj[], d.participants ?? [])
    d.participants ??= []
  }
  if (kind === 'file') {
    if (!ours || d.author === undefined) d.author = authorText()
    if (!ours && entity.createdBy.machineId) {
      d.remote = { machineId: entity.createdBy.machineId }
      state.side.remote.files[key] = { machineId: entity.createdBy.machineId }
    }
  }
  if (kind === 'event') takeAuthor('actor')
  if (kind === 'status') d.protected = PROTECTED_STATUSES.includes(entity.id)
  if (kind === 'criterion') {
    for (const name of ['met', 'failed', 'waiver'] as const) {
      const f = fields[name]
      if (!f || skip.has(name)) continue
      const v = f.v as Obj | null
      // the app's Criterion requires evidenceIds on met/failed
      const entry = v && name !== 'waiver' ? { ...v, evidenceIds: (v.evidenceIds as string[] | undefined) ?? [] } : v
      set(d, name, entry ? criterionBy(ctx, state, ours, (d as unknown as LocalCriterion)[name]?.by, entry, f.by.userId) : null)
    }
    d.reqKeys ??= []
  }
  if (kind === 'task' || kind === 'subtask' || kind === 'attempt') {
    d.createdAt ??= times[0] ?? opts.at
    d.updatedAt = [times.at(-1) ?? opts.at, d.updatedAt ?? ''].sort().at(-1)
    if (kind === 'task' || kind === 'subtask') d.status ??= 'todo'
    if (kind === 'subtask') d.done ??= d.status === 'done'
  }

  if (!putRecord(state.book, kind, rec)) {
    state.side.orphans = [...state.side.orphans.filter((o) => keyOf(o.kind, o.id) !== key), entity]
    return false
  }
  state.side.orphans = state.side.orphans.filter((o) => keyOf(o.kind, o.id) !== key)
  recordRevs(state, key, entity, skip)
  if (kind === 'event') capEvents(state)
  return true
}

/**
 * §11.3 event: the local book keeps its last `maxLocalEvents` (2000) — the Cloud is the full history. Pages come in rev
 * order, not time order, so the OLDEST BY `at` go (stable: equal times keep the book's order, newest last).
 */
export function capEvents(state: SyncState): void {
  const events = state.book.events
  const over = events.length - LIMITS.maxLocalEvents
  if (over <= 0) return
  const oldest = new Set(
    events.map((e, i) => ({ id: e.id, at: e.at, i })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.i - b.i))
      .slice(0, over).map(e => e.id),
  )
  state.book.events = events.filter(e => !oldest.has(e.id))
}

function recordRevs(state: SyncState, key: string, entity: Entity, skip: ReadonlySet<string>): void {
  const revs = (state.side.fields[key] ??= {})
  for (const [name, f] of Object.entries(entity.fields)) {
    if (skip.has(name)) continue
    revs[name] = f.rev
    if (f.items) (state.side.sets[key] ??= {})[name] = { ...f.items }
  }
}

function takeText(ctx: ClientContext, d: Obj, entity: Entity, skip: ReadonlySet<string>, isNew: boolean, at: string): void {
  const { fields } = entity
  const title = fields.title
  if (title && !skip.has('title')) {
    set(d, 'title', title.v)
    // the title left textHeld on the board: this copy releases it too
    if (d.textHeld) d.textHeld = (d.textHeld as string[]).filter((f) => f !== 'title')
  }
  if (fields.textFrom && !skip.has('textFrom')) {
    if (fields.textFrom.v === 'request') {
      if (d.textFrom === undefined) {
        d.textFrom = 'ownerRequest'
        d.textHeld = []
      }
      if (isNew && d.title === undefined) {
        d.title = syntheticTitle(ctx, entity.createdBy, at)
        d.textHeld = [...new Set([...(d.textHeld as string[]), 'title'])]
      }
    } else if (!(d.textHeld as string[] | undefined)?.length) {
      delete d.textFrom
      delete d.textHeld
    }
  }
}

function takeClaim(ctx: ClientContext, state: SyncState, d: Obj, v: Obj | null): void {
  if (!v) {
    delete d.claim
    return
  }
  const holder = v.holder as Author
  const ourHolder = isOurMachine(state, holder.machineId)
  const sessionId = ourHolder ? holder.actor.session?.ref : undefined
  d.claim = {
    by: ourHolder && d.claim?.by !== undefined ? d.claim.by : display(ctx, holder, v.at as string),
    at: v.at,
    expiresAt: v.expiresAt,
    ...(sessionId ? { sessionId } : {}),
    ...(v.note ? { note: v.note } : {}),
  }
}

function participants(state: SyncState, wire: Obj[], prev: LocalParticipant[]): LocalParticipant[] {
  const out = [...prev]
  for (const p of wire) {
    const ref = p.session as SessionRef
    const sessionId = isOurMachine(state, ref.machineId) ? ref.ref : `remote:${ref.machineId}:${ref.ref}`
    if (out.some((x) => x.sessionId === sessionId)) continue
    out.push({ sessionId, ...(p.harness ? { harness: p.harness as string } : {}), joinedAt: p.joinedAt as string })
  }
  return out
}

/** `reg:` links of this machine are the registry's; `hist:`/`native:` live in the book; everything else is a read-only ref. */
function takeSessionLink(state: SyncState, entity: Entity, d: Obj, key: string, existed: boolean, skip: ReadonlySet<string>): boolean {
  const f = entity.fields
  const ref = f.session?.v as SessionRef | undefined
  if (!ref) return false
  const taskId = f.taskId ? localId(state, f.taskId.v as string) : (d.taskId as string)
  const subtaskId = f.subtaskId?.v ? localId(state, f.subtaskId.v as string) : undefined
  recordRevs(state, key, entity, skip)
  if (!isOurMachine(state, ref.machineId)) {
    state.side.remote.sessionRefs[key] = {
      ...ref, taskId, ...(subtaskId ? { subtaskId } : {}), ...(f.harness ? { harness: f.harness.v as string } : {}),
    }
    if (existed) removeRecord(state.book, 'sessionLink', d.id as string)
    return true
  }
  delete state.side.remote.sessionRefs[key]
  if (entity.id.startsWith('reg:')) return true
  d.taskId = taskId
  set(d, 'subtaskId', subtaskId)
  set(d, 'linkedAt', f.linkedAt?.v)
  if (entity.id.startsWith('hist:')) {
    d.conversationId = ref.conversationId ?? ref.ref
    set(d, 'harness', f.harness?.v)
  } else {
    d.sessionId = ref.ref
    set(d, 'usage', f.usage?.v)
  }
  return putRecord(state.book, 'sessionLink', { data: d as Record_['data'] })
}
