/**
 * §5.1 outbox: base captured at the edit, conservative coalescing, normative order and batching, idempotent batches,
 * and the §5.3 handling of every result.
 */
import { cascadeOf, getRecord, removeRecord } from './book'
import { takeEntity, trashLocal, untrash } from './apply'
import type { ClientContext } from './context'
import { localId, regLinkId, wireId, legacyLocalId } from './ids'
import { keyOf, type Marked, type NotSent, type PendingOp, type RegistryRow, type SyncState } from './local'
import { actorOf, projectRecord, registryLink, safe, type ActorHint } from './project'
import { deriveMarks, eventDetail, eventFromTo, isHeld, neutralText, neutralize, rememberReleased } from './text'
import {
  LIMITS, SET_FIELDS, type Actor, type BoardKind, type BoardOp, type BoardOpResult, type BoardOpsRequest,
  type BoardOpsResult, type Entity, type Limits, type SetDelta, type WireFields,
} from './wire'

const isSet = (name: string): name is 'labels' | 'blockedBy' => (SET_FIELDS as readonly string[]).includes(name)
const same = (a: unknown, b: unknown): boolean => stable(a) === stable(b)
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${k}:${stable(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

/**
 * §2.2 N1 (QA phase 1, rule 1): derive the provenance marks BEFORE every projection, not only at load — a card the engine files
 * after the book was loaded would otherwise leak its held title. Idempotent; persisted by whoever persists the book.
 */
export function ensureMarks(ctx: ClientContext, state: SyncState): string[] {
  return deriveMarks(state.book, ctx.engineLinked?.())
}

const sameEntity = (a: BoardOp, kind: BoardKind, id: string): boolean => a.kind === kind && a.id === id
export const pendingOps = (state: SyncState): PendingOp[] => [...(state.side.inflight?.ops ?? []), ...state.side.outbox]

/** Wire field names an op writes. */
export function writtenBy(op: BoardOp): string[] {
  if (op.op === 'claim' || op.op === 'release') return ['claim']
  return [...Object.keys(op.fields ?? {}), ...Object.keys(op.sets ?? {})]
}

// ── queueing ────────────────────────────────────────────────────────────────────────────────────────────────────────────

function push(state: SyncState, op: BoardOp, trashGroup?: string): void {
  state.side.outbox.push({ seq: state.side.nextSeq++, op, ...(trashGroup ? { trashGroup } : {}) })
}

function composeSets(a: SetDelta | undefined, b: SetDelta): SetDelta {
  const add = new Set(a?.add ?? [])
  const remove = new Map((a?.remove ?? []).map((r) => [r.item, r.rev]))
  for (const item of b.add ?? []) {
    add.add(item)
    remove.delete(item)
  }
  for (const r of b.remove ?? []) {
    // an add that was never sent is simply withdrawn
    if (add.delete(r.item)) continue
    remove.set(r.item, r.rev)
  }
  return {
    ...(add.size ? { add: [...add] } : {}),
    ...(remove.size ? { remove: [...remove].map(([item, rev]) => ({ item, rev })) } : {}),
  }
}

/** §5.1.2: `create`+`patch` → one `create`; `patch`+`patch` → one only when both write the same set of fields. */
function coalescePatch(state: SyncState, op: BoardOp): boolean {
  const written = writtenBy(op)
  for (let i = state.side.outbox.length - 1; i >= 0; i--) {
    const prev = state.side.outbox[i]!.op
    if (!sameEntity(prev, op.kind, op.id)) continue
    if (prev.op === 'create') {
      const fields: WireFields = { ...prev.fields }
      for (const [k, v] of Object.entries(op.fields ?? {})) {
        if (v === null) delete fields[k]
        else fields[k] = v
      }
      for (const [k, delta] of Object.entries(op.sets ?? {})) {
        const items = new Set((fields[k] as string[] | undefined) ?? [])
        for (const x of delta!.add ?? []) items.add(x)
        for (const r of delta!.remove ?? []) items.delete(r.item)
        if (items.size) fields[k] = [...items]
        else delete fields[k]
      }
      prev.fields = fields
      return true
    }
    if (prev.op === 'delete' || prev.op === 'restore') return false
    if (prev.op !== 'patch') continue
    const before = writtenBy(prev)
    if (!before.some((f) => written.includes(f))) continue
    const sameFields = before.length === written.length && before.every((f) => written.includes(f))
    if (!sameFields || !same(prev.actor, op.actor)) return false
    if (op.fields) prev.fields = { ...prev.fields, ...op.fields }
    for (const [k, delta] of Object.entries(op.sets ?? {})) {
      const key = k as 'labels' | 'blockedBy'
      ;(prev.sets ??= {})[key] = composeSets(prev.sets[key], delta!)
    }
    prev.at = op.at // the latest value and time; `base` keeps the earliest capture
    return true
  }
  return false
}

function createOp(ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, actor: Actor, at: string): BoardOp | null {
  const rec = getRecord(state.book, kind, lid)
  if (!rec) return null
  return { op: kind === 'event' ? 'append' : 'create', kind, id: wireId(state, lid), at, actor, fields: projectRecord(ctx, state, kind, rec) }
}

/** A local write already applied to the book: queue the `create` (or the `append` of an event). */
export function queueCreate(ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, by: ActorHint, at: string): void {
  ensureMarks(ctx, state)
  const op = createOp(ctx, state, kind, lid, actorOf(ctx, by), at)
  if (!op) return
  // a revivable id deleted locally and not yet sent: the delete would run after the create (delete is last)
  state.side.outbox = state.side.outbox.filter((p) => !(p.op.op === 'delete' && sameEntity(p.op, kind, op.id)))
  state.side.tombstones = state.side.tombstones.filter((k) => k !== keyOf(kind, op.id))
  push(state, op)
}

function buildPatch(state: SyncState, kind: BoardKind, id: string, before: WireFields, after: WireFields, record: Record<string, unknown>): Pick<BoardOp, 'fields' | 'sets' | 'base'> | null {
  const revs = state.side.fields[keyOf(kind, id)] ?? {}
  const itemRevs = state.side.sets[keyOf(kind, id)] ?? {}
  const fields: WireFields = {}
  const sets: NonNullable<BoardOp['sets']> = {}
  const base: Record<string, number> = {}
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[name]
    const b = after[name]
    if (same(a, b)) continue
    if (isSet(name)) {
      const from = (a as string[] | undefined) ?? []
      const to = (b as string[] | undefined) ?? []
      const add = to.filter((x) => !from.includes(x))
      const remove = from.filter((x) => !to.includes(x)).map((item) => ({ item, rev: itemRevs[name]?.[item] ?? 0 }))
      if (!add.length && !remove.length) continue
      sets[name] = { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) }
    } else if (b === undefined) {
      // a held text is never sent as null (§2.2 rule 4)
      if (name !== 'textFrom' && (record.textHeld as string[] | undefined)?.includes(name)) continue
      fields[name] = null
    } else fields[name] = b
    base[name] = revs[name] ?? 0
  }
  if (!Object.keys(fields).length && !Object.keys(sets).length) return null
  return {
    base,
    ...(Object.keys(fields).length ? { fields } : {}),
    ...(Object.keys(sets).length ? { sets } : {}),
  }
}

/** §5.1.1: apply `mutate` to the local entity, then queue the patch with the base captured NOW. */
export function editEntity(
  ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, mutate: (data: any) => void, by: ActorHint, at: string,
): BoardOp | null {
  ensureMarks(ctx, state)
  const rec = getRecord(state.book, kind, lid)
  if (!rec) return null
  const before = projectRecord(ctx, state, kind, structuredClone(rec))
  const held = kind === 'task' || kind === 'subtask' ? structuredClone(rec.data) : undefined
  mutate(rec.data)
  // §2.2 rule 2 (0.2.1): a text a person released from a held field stays neutralised in product text
  if (held) rememberReleased((state.side.released ??= {}), `${kind}:${lid}`, held as unknown as Marked, rec.data as unknown as Marked)
  if ('updatedAt' in rec.data) rec.data.updatedAt = at
  return finishEdit(ctx, state, kind, lid, rec, before, by, at)
}

/**
 * Local capture (M8): the book was ALREADY changed by another door (the web app, the MCP, the CLI). `before` is what the entity
 * projected to at the last sync step; the patch is built from that and the entity as it is now, with the base captured now.
 */
export function captureEdit(ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, before: WireFields, by: ActorHint, at: string): BoardOp | null {
  ensureMarks(ctx, state)
  const rec = getRecord(state.book, kind, lid)
  return rec ? finishEdit(ctx, state, kind, lid, rec, before, by, at) : null
}

/** A local delete another door already performed (the entity is gone from the book): only the `delete` op, `seenRev` = the cursor now. */
export function queueDeleteGone(ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, by: ActorHint, at: string): void {
  const id = wireId(state, lid)
  const unsent = state.side.outbox.findIndex((p) => p.op.op === 'create' && sameEntity(p.op, kind, id))
  if (unsent >= 0) {
    // the Cloud never saw it: the create and everything after it for this entity are simply withdrawn
    state.side.outbox = state.side.outbox.filter((p) => !sameEntity(p.op, kind, id))
    return
  }
  state.side.outbox = state.side.outbox.filter((p) => !(sameEntity(p.op, kind, id) && p.op.op === 'patch'))
  push(state, { op: 'delete', kind, id, at, actor: actorOf(ctx, by), seenRev: state.side.cursor })
}

function finishEdit(
  ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, rec: NonNullable<ReturnType<typeof getRecord>>, before: WireFields, by: ActorHint, at: string,
): BoardOp | null {
  const after = projectRecord(ctx, state, kind, rec)
  const id = wireId(state, lid)
  const actor = actorOf(ctx, by)

  const refusedCreate = state.side.notSent.findIndex((n) => n.kind === kind && n.id === id && n.op === 'create')
  if (refusedCreate >= 0) {
    // there is no server value: the person's edit is a new create (§5.3)
    state.side.notSent.splice(refusedCreate, 1)
    const op = createOp(ctx, state, kind, lid, actor, at)!
    push(state, op)
    return op
  }
  const body = buildPatch(state, kind, id, before, after, rec.data)
  if (!body) return null
  const op: BoardOp = { op: 'patch', kind, id, at, actor, ...body }
  const written = writtenBy(op)
  state.side.notSent = state.side.notSent.filter(
    (n) => !(n.kind === kind && n.id === id && n.op === 'patch' && n.retry && writtenBy(n.retry).some((f) => written.includes(f))),
  )
  if (!coalescePatch(state, op)) push(state, op)
  return op
}

/** Delete locally (cascade to the trash) and queue the `delete` with `seenRev` = the pull cursor now (§5.4). */
export function queueDelete(ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, by: ActorHint, at: string): void {
  const id = wireId(state, lid)
  if (!cascadeOf(state.book, kind, lid).length) return
  const group = `del:${state.side.nextSeq}`
  trashLocal(state, kind, lid, at, group)
  push(state, { op: 'delete', kind, id, at, actor: actorOf(ctx, by), seenRev: state.side.cursor }, group)
}

/** Undo one delete's cascade (the newest trash group of that entity) and queue the `restore`. */
export function queueRestore(ctx: ClientContext, state: SyncState, kind: BoardKind, lid: string, by: ActorHint, at: string): void {
  const group = [...state.side.trash].reverse().find((t) => t.entity.kind === kind && t.entity.id === lid)?.group
  if (!group) return
  untrash(state, group)
  const id = wireId(state, lid)
  const unsent = state.side.outbox.findIndex((p) => p.op.op === 'delete' && sameEntity(p.op, kind, id))
  if (unsent >= 0) {
    state.side.outbox.splice(unsent, 1) // the Cloud never saw the delete
    return
  }
  push(state, { op: 'restore', kind, id, at, actor: actorOf(ctx, by) }, group)
}

export function queueClaim(ctx: ClientContext, state: SyncState, lid: string, by: ActorHint, at: string, takeover = false): void {
  ensureMarks(ctx, state)
  const claim = state.book.tasks.find((t) => t.id === lid)?.claim
  if (!claim) return
  const lease = Math.min(LIMITS.maxLeaseMs, Math.max(1, Date.parse(claim.expiresAt) - Date.parse(claim.at)))
  push(state, {
    op: 'claim', kind: 'task', id: wireId(state, lid), at, actor: actorOf(ctx, by), leaseMs: lease,
    ...(claim.note ? { fields: { claim: { note: safe(ctx, state, claim.note) } } } : {}),
    ...(takeover ? { takeover: true } : {}),
  })
}

export function queueRelease(ctx: ClientContext, state: SyncState, lid: string, by: ActorHint, at: string, force = false): void {
  push(state, { op: 'release', kind: 'task', id: wireId(state, lid), at, actor: actorOf(ctx, by), ...(force ? { force: true } : {}) })
}

/** A registry row filed or moved: `create` when the board has no link yet, `patch` otherwise (N9: vanishing changes nothing). */
export function queueSessionLink(ctx: ClientContext, state: SyncState, row: RegistryRow, by: ActorHint, at: string): void {
  ensureMarks(ctx, state)
  const fields = registryLink(ctx, state, row, legacyLocalId)
  if (!fields) return
  const id = regLinkId(state.side.originMachineId, row.id)
  const key = keyOf('sessionLink', id)
  const known = state.side.fields[key] !== undefined
  const actor = actorOf(ctx, by)
  state.side.outbox = state.side.outbox.filter((p) => !(p.op.op === 'delete' && sameEntity(p.op, 'sessionLink', id)))
  if (!known) {
    const pending = state.side.outbox.find((p) => p.op.op === 'create' && sameEntity(p.op, 'sessionLink', id))
    if (pending) pending.op.fields = fields
    else push(state, { op: 'create', kind: 'sessionLink', id, at, actor, fields })
    return
  }
  const base = Object.fromEntries(Object.keys(fields).map((f) => [f, state.side.fields[key]![f] ?? 0]))
  const op: BoardOp = { op: 'patch', kind: 'sessionLink', id, at, actor, base, fields }
  if (!coalescePatch(state, op)) push(state, op)
}

/** Only an explicit detach (`agentistics_task_session detach`, the UI's unfile) sends this. */
export function queueDetach(ctx: ClientContext, state: SyncState, sessionRef: string, by: ActorHint, at: string): void {
  const id = regLinkId(state.side.originMachineId, sessionRef)
  state.side.outbox = state.side.outbox.filter((p) => !(sameEntity(p.op, 'sessionLink', id) && p.op.op !== 'delete'))
  push(state, { op: 'delete', kind: 'sessionLink', id, at, actor: actorOf(ctx, by), seenRev: state.side.cursor })
}

// ── send-time sanitising (§2.2 N1/N2, QA phase 2 A1) ────────────────────────────────────────────────────────────────────
// A mark can arrive AFTER an op was queued (the engine files a card under a request once it exists). The projection already ran
// at enqueue, so the op is re-checked against the marks as they are NOW, every time a batch is cut. An op already in flight is
// never touched (it is resent byte for byte); what is still in the outbox is.

const recordOf = (state: SyncState, kind: BoardKind, lid: string): Record<string, unknown> | undefined =>
  (getRecord(state.book, kind, lid)?.data
    ?? state.side.trash.find((t) => t.entity.kind === kind && t.entity.id === lid)?.entity.data) as Record<string, unknown> | undefined

/** Returns false when the op ends up carrying nothing (a patch whose only field was a held text). */
function sanitizeOp(ctx: ClientContext, state: SyncState, op: BoardOp): boolean {
  const { trash, released } = state.side
  const fix = (text: string): string => ctx.scrub(neutralText(state.book, text, trash, released))
  const str = (o: Record<string, unknown> | undefined, k: string): void => {
    if (o && typeof o[k] === 'string') o[k] = fix(o[k] as string)
  }
  const f = op.fields as Record<string, unknown> | undefined
  if ((op.kind === 'task' || op.kind === 'subtask') && (op.op === 'create' || op.op === 'patch')) {
    const rec = recordOf(state, op.kind, localId(state, op.id))
    if (rec) {
      const own = op.kind === 'task' ? (['title', 'detail'] as const) : (['title', 'notes'] as const)
      for (const name of own) {
        if (!isHeld(rec as never, name)) continue
        if (f && name in f) delete f[name]
        if (op.base) delete op.base[name]
      }
      if (op.op === 'create' && isHeld(rec as never, 'title') && f) f.textFrom = 'request'
    }
  }
  if (f) {
    str(f.statusGroup as Record<string, unknown> | undefined, 'blockedReason')
    str(f.dueReason as Record<string, unknown> | undefined, 'reason')
    if (Array.isArray(f.labels)) f.labels = f.labels.map((l) => (typeof l === 'string' ? fix(l) : l))
    if (op.kind === 'thread') str(f, 'title')
    if (op.kind === 'attempt') { str(f, 'label'); str(f.config as Record<string, unknown> | undefined, 'method') }
    if (op.kind === 'link') str(f, 'label')
    if (op.kind === 'criterion') {
      str(f, 'text')
      str(f.failed as Record<string, unknown> | undefined, 'reason')
      str(f.waiver as Record<string, unknown> | undefined, 'reason')
    }
    if (op.op === 'claim') str(f.claim as Record<string, unknown> | undefined, 'note')
    if (op.kind === 'event') {
      for (const [name, cut] of [['detail', eventDetail], ['from', eventFromTo], ['to', eventFromTo]] as const) {
        if (typeof f[name] !== 'string') continue
        const neutral = neutralize(state.book, f[name] as string, trash, released)
        if (neutral === undefined) delete f[name]
        else f[name] = cut(ctx.scrub(neutral))
      }
    }
  }
  for (const delta of Object.values(op.sets ?? {})) {
    if (delta?.add) delta.add = delta.add.map((x) => fix(x))
  }
  if (op.op === 'patch') {
    const empty = !f || Object.keys(f).length === 0
    if (empty && !Object.keys(op.sets ?? {}).length) return false
  }
  return true
}

/** Re-derive the marks and re-scrub everything still waiting in the outbox (never the batch in flight). */
export function sanitizePending(ctx: ClientContext, state: SyncState): void {
  ensureMarks(ctx, state)
  state.side.outbox = state.side.outbox.filter((p) => sanitizeOp(ctx, state, p.op))
}

// ── order and batches ───────────────────────────────────────────────────────────────────────────────────────────────────

const PHASE: Record<BoardKind, number> = {
  status: 0, type: 0, task: 1, subtask: 3, thread: 4, comment: 5, link: 6, attempt: 6, file: 6, criterion: 6, sessionLink: 6, event: 7,
}

function isGroup(state: SyncState, p: PendingOp): boolean {
  if (p.op.fields?.isGroup === true) return true
  const lid = localId(state, p.op.id)
  const rec = getRecord(state.book, 'subtask', lid)?.data
    ?? state.side.trash.find((t) => t.entity.kind === 'subtask' && t.entity.id === lid)?.entity.data
  return (rec as { isGroup?: boolean } | undefined)?.isGroup === true
}

/** §4: vocabulary → task → groups → subtasks → thread → comment → rest → event; every delete LAST, children before parents. */
export function ordered(state: SyncState, ops: readonly PendingOp[]): PendingOp[] {
  const rank = (p: PendingOp): number => {
    const phase = p.op.kind === 'subtask' && isGroup(state, p) ? 2 : PHASE[p.op.kind]
    return p.op.op === 'delete' ? 100 - phase : phase
  }
  return ops.map((p) => [rank(p), p] as const).sort((a, b) => a[0] - b[0] || a[1].seq - b[1].seq).map(([, p]) => p)
}

const bytes = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length

function notSent(state: SyncState, p: PendingOp, reason: string, at: string, field?: string): void {
  const entry: NotSent = { kind: p.op.kind, id: p.op.id, op: p.op.op, reason, at, retry: structuredClone(p.op), ...(field ? { field } : {}) }
  state.side.notSent.push(entry)
}

export type NextRequest =
  | { kind: 'send'; request: BoardOpsRequest }
  | { kind: 'idle' }
  /** The unanswered batch is older than 30 days: pull, then `rebuildStaleBatch` (§5.2). */
  | { kind: 'rebuild' }

/**
 * The batch to POST now. An unanswered batch is resent byte for byte (same `batchId`, same `ops`); `clientTime` is read at
 * every attempt and is not part of the identity (§4).
 */
export function nextRequest(ctx: ClientContext, state: SyncState, now: string, limits: Limits = LIMITS): NextRequest {
  if (state.side.detached || state.side.readOnly) return { kind: 'idle' }
  const flying = state.side.inflight
  if (flying) {
    const age = Date.parse(now) - Date.parse(flying.firstSentAt)
    if (age > LIMITS.batchIdempotencyDays * 86_400_000) return { kind: 'rebuild' }
    return { kind: 'send', request: { v: 1, batchId: flying.batchId, clientTime: now, ops: flying.ops.map((p) => p.op) } }
  }
  sanitizePending(ctx, state)
  // never sent: an op over maxOpBytes (§4.3), wherever it sits in the queue
  for (const p of state.side.outbox.filter((x) => bytes(x.op) + 1 > limits.maxOpBytes)) notSent(state, p, 'too_large', now)
  state.side.outbox = state.side.outbox.filter((x) => bytes(x.op) + 1 <= limits.maxOpBytes)
  const queue = ordered(state, state.side.outbox)
  const batchId = ctx.newBatchId()
  const taken: PendingOp[] = []
  let size = bytes({ v: 1, batchId, clientTime: now, ops: [] }) + 32
  for (const p of queue) {
    if (taken.length >= limits.maxOps) break
    const n = bytes(p.op) + 1
    if (size + n > limits.maxBodyBytes && taken.length) break
    taken.push(p)
    size += n
  }
  if (!taken.length) return { kind: 'idle' }
  state.side.outbox = state.side.outbox.filter((p) => !taken.includes(p))
  state.side.inflight = { batchId, ops: taken, firstSentAt: now }
  return { kind: 'send', request: { v: 1, batchId, clientTime: now, ops: taken.map((p) => p.op) } }
}

/** §5.2: pulled entities tell which set items the Cloud no longer has; drop older `add`s of them and take a new batchId. */
export function rebuildStaleBatch(state: SyncState, pulled: readonly Entity[]): void {
  const flying = state.side.inflight
  if (!flying) return
  for (const { op } of flying.ops) {
    const entity = pulled.find((e) => e.kind === op.kind && e.id === op.id)
    for (const [name, delta] of Object.entries(op.sets ?? {})) {
      const f = entity?.fields[name]
      if (!f || !delta?.add || !(f.at > op.at)) continue
      const present = (f.v as string[]) ?? []
      delta.add = delta.add.filter((x) => present.includes(x))
    }
  }
  state.side.outbox = [...flying.ops, ...state.side.outbox]
  delete state.side.inflight
}

// ── results (§5.3) ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Report {
  /** merged / stale: values that lost, for the local Activity. */
  lost: { kind: BoardKind; id: string; fields: string[] }[]
  /** `gone deleted` on a create whose id belongs to another person: re-minted. */
  reminted: { kind: BoardKind; from: string; to: string }[]
  /** Local files whose bytes may now be erased (their delete was applied). */
  eraseBytes: string[]
  /** A session that held a claim and lost it. */
  claimLost: { taskId: string; sessionRef?: string }[]
  /** Take a `full=1` snapshot (a refused delete brings its children back). */
  needsFullPull: boolean
  /** Entries newly added to the "not sent" list. */
  notSent: number
}

const KEEP_LOCAL = new Set(['content_refused', 'too_large', 'invalid_field', 'limit_reached'])

function skipFor(state: SyncState, kind: BoardKind, id: string, later: readonly PendingOp[]): { skip: Set<string>; deletedLocally: boolean } {
  const skip = new Set<string>()
  let deletedLocally = false
  for (const p of [...later, ...state.side.outbox]) {
    if (!sameEntity(p.op, kind, id)) continue
    if (p.op.op === 'delete') deletedLocally = true
    for (const f of writtenBy(p.op)) skip.add(f)
  }
  return { skip, deletedLocally }
}

/** §5.1.3: this machine's own write is never concurrent with itself. */
function raiseBases(state: SyncState, op: BoardOp, entity: Entity, lost: ReadonlySet<string>): void {
  for (const name of writtenBy(op)) {
    if (lost.has(name)) continue
    const f = entity.fields[name]
    if (!f) continue
    for (const { op: next } of state.side.outbox) {
      if (!sameEntity(next, op.kind, op.id) || !writtenBy(next).includes(name)) continue
      if (next.base?.[name] !== undefined) next.base[name] = Math.max(next.base[name], f.rev)
      for (const r of (isSet(name) && next.sets?.[name]?.remove) || []) r.rev = Math.max(r.rev, f.items?.[r.item] ?? 0)
    }
  }
}

const dropPending = (state: SyncState, kind: BoardKind, id: string): void => {
  state.side.outbox = state.side.outbox.filter((p) => !sameEntity(p.op, kind, id))
}

/** `gone deleted` on a create by another person (S4): a new id, rewritten locally everywhere, and the create queued again. */
function remint(ctx: ClientContext, state: SyncState, p: PendingOp, report: Report): void {
  const from = localId(state, p.op.id)
  const to = `${from.split('-')[0]}-${ctx.randomHex()}`
  const rewrite = (v: any): any => {
    if (v === from) return to
    if (Array.isArray(v)) return v.map(rewrite)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rewrite(x)]))
    return v
  }
  const book = state.book as unknown as Record<string, unknown[]>
  for (const k of Object.keys(book)) if (k !== 'tombstones') book[k] = rewrite(book[k])
  delete state.side.idMap[from]
  for (const q of [...(state.side.inflight?.ops ?? []), ...state.side.outbox]) q.op = rewrite(q.op)
  const op = { ...rewrite(p.op), id: to }
  push(state, op)
  report.reminted.push({ kind: p.op.kind, from, to })
}

function trashGone(state: SyncState, op: BoardOp, at: string): void {
  trashLocal(state, op.kind, localId(state, op.id), at, `gone:${op.id}`)
  dropPending(state, op.kind, op.id)
}

function onGone(ctx: ClientContext, state: SyncState, p: PendingOp, r: BoardOpResult, now: string, report: Report): void {
  const { op } = p
  if (op.op === 'delete') return
  if (op.op === 'restore') {
    trashLocal(state, op.kind, localId(state, op.id), now, p.trashGroup ?? `gone:${op.id}`)
    return
  }
  if (op.op === 'claim' || op.op === 'release') {
    if (r.reason === 'deleted') trashGone(state, op, now)
    return
  }
  if (op.op === 'append') {
    removeRecord(state.book, 'event', localId(state, op.id))
    return
  }
  if (op.op === 'create' && r.reason === 'deleted') {
    const owner = r.entity?.createdBy.userId
    if (owner !== undefined && owner !== 'removed' && owner !== ctx.userId) return remint(ctx, state, p, report)
  }
  trashGone(state, op, now)
}

function onRefused(ctx: ClientContext, state: SyncState, p: PendingOp, r: BoardOpResult, later: readonly PendingOp[], now: string, report: Report): void {
  const { op } = p
  const reason = r.reason ?? 'forbidden'
  const record = () => {
    notSent(state, p, reason, now, r.field)
    report.notSent++
  }
  const take = (skip: Set<string>) => {
    if (r.entity) takeEntity(ctx, state, r.entity, { skip, at: now })
  }
  switch (op.op) {
    case 'create':
    case 'append':
      record() // never delete or revert: there is no server value
      if (op.op === 'create') dropPending(state, op.kind, op.id)
      return
    case 'delete':
      if (p.trashGroup) untrash(state, p.trashGroup)
      record()
      report.needsFullPull = true
      return
    case 'restore':
      trashLocal(state, op.kind, localId(state, op.id), now, p.trashGroup ?? `refused:${op.id}`)
      record()
      return
    case 'claim':
    case 'release': {
      const task = state.book.tasks.find((t) => t.id === localId(state, op.id))
      const sessionRef = op.actor.session?.ref
      if (op.op === 'claim' && task) delete task.claim
      take(skipFor(state, op.kind, op.id, later).skip)
      if (reason === 'claim_held') report.claimLost.push({ taskId: localId(state, op.id), ...(sessionRef ? { sessionRef } : {}) })
      else record()
      return
    }
    case 'patch': {
      record()
      const { skip } = skipFor(state, op.kind, op.id, later)
      if (KEEP_LOCAL.has(reason)) {
        for (const f of writtenBy(op)) skip.add(f)
        take(skip)
        return
      }
      if (!r.entity) return
      // revert the op's fields: one the Cloud has no value for is cleared
      const rec = getRecord(state.book, op.kind, localId(state, op.id))
      for (const name of writtenBy(op)) if (!r.entity.fields[name] && rec && !skip.has(name)) delete rec.data[name]
      take(skip)
    }
  }
}

/** Apply every result of the batch in flight. Each one is durable progress: the op leaves the outbox. */
export function onResults(ctx: ClientContext, state: SyncState, result: BoardOpsResult, now: string): Report {
  const report: Report = { lost: [], reminted: [], eraseBytes: [], claimLost: [], needsFullPull: false, notSent: 0 }
  const flying = state.side.inflight
  if (!flying) return report
  delete state.side.inflight
  for (const r of [...result.results].sort((a, b) => a.index - b.index)) {
    const p = flying.ops[r.index]
    if (!p) continue
    const { op } = p
    const later = flying.ops.slice(r.index + 1)
    if (r.status === 'gone') onGone(ctx, state, p, r, now, report)
    else if (r.status === 'refused') onRefused(ctx, state, p, r, later, now, report)
    else {
      const lost = new Set(r.lost ?? [])
      if (r.status === 'merged' || r.status === 'stale') report.lost.push({ kind: op.kind, id: op.id, fields: r.lost ?? [] })
      if (r.entity) {
        raiseBases(state, op, r.entity, lost)
        const { skip, deletedLocally } = skipFor(state, op.kind, op.id, later)
        takeEntity(ctx, state, r.entity, { skip, deletedLocally, at: now, trashGroup: p.trashGroup ?? `del:${op.id}` })
      }
      if (op.op === 'delete') {
        // only an APPLIED delete lets the file bytes go (§5.3)
        for (const t of state.side.trash) {
          if (t.group === p.trashGroup && t.entity.kind === 'file') report.eraseBytes.push(t.entity.id)
        }
      }
    }
  }
  return report
}

export type HttpFailure = { status: number; error?: string; maxOps?: number; maxBodyBytes?: number }

export type FailureAction = 'detached' | 'read_only' | 'paused' | 'wait_adoption' | 'split' | 'retry'

/** What a failed POST does to the outbox (§3.1, §4.3, §6.3). Only `denied`/`read_only` drain it to "not sent". */
export function onPostFailure(state: SyncState, failure: HttpFailure, limits: Limits, now: string): FailureAction {
  const drain = (reason: string) => {
    for (const p of ordered(state, pendingOps(state))) notSent(state, p, reason, now)
    state.side.outbox = []
    delete state.side.inflight
  }
  if (failure.status === 403 && failure.error === 'board_denied') {
    drain('board_denied')
    state.side.detached = true
    return 'detached'
  }
  if (failure.status === 403 && failure.error === 'board_read_only') {
    drain('read_only')
    state.side.readOnly = true
    return 'read_only'
  }
  if (failure.status === 403 && failure.error === 'flow_disabled') return 'paused'
  if (failure.status === 409) return 'wait_adoption'
  if (failure.status === 413) {
    // never applied: unfreeze and cut smaller
    state.side.outbox = [...(state.side.inflight?.ops ?? []), ...state.side.outbox]
    delete state.side.inflight
    if (failure.maxOps) limits.maxOps = Math.min(limits.maxOps, failure.maxOps)
    if (failure.maxBodyBytes) limits.maxBodyBytes = Math.min(limits.maxBodyBytes, failure.maxBodyBytes)
    return 'split'
  }
  return 'retry'
}

/**
 * `GET /v1/machine/board` answered 200 (§3.1): the board is attached again; without `board.write` the machine is read-only and
 * what waits goes to "not sent" (`read_only`), to be re-sent by the person when write comes back.
 */
export function onBoardState(state: SyncState, permissions: readonly string[], now: string): void {
  state.side.detached = false
  state.side.readOnly = !permissions.includes('board.write')
  if (!state.side.readOnly) return
  for (const p of ordered(state, pendingOps(state))) notSent(state, p, 'read_only', now)
  state.side.outbox = []
  delete state.side.inflight
}

/** The person re-sends a "not sent" entry (new `at`, current base). */
export function resend(ctx: ClientContext, state: SyncState, entry: NotSent, at: string): void {
  if (!entry.retry) return
  ensureMarks(ctx, state)
  state.side.notSent = state.side.notSent.filter((n) => n !== entry)
  if (entry.op === 'create') {
    // there is no server value: the create carries the entity as it is NOW (edits made while it was listed included)
    const fresh = createOp(ctx, state, entry.kind, localId(state, entry.id), entry.retry.actor, at)
    if (fresh) push(state, fresh)
    return
  }
  const op = structuredClone(entry.retry)
  op.at = at
  const revs = state.side.fields[keyOf(op.kind, op.id)] ?? {}
  if (op.base) for (const f of Object.keys(op.base)) op.base[f] = revs[f] ?? 0
  if (op.op === 'delete') op.seenRev = state.side.cursor
  push(state, op)
}

/** Discard: a refused create goes to the local trash; anything else takes the server value with the next full snapshot. */
export function discard(state: SyncState, entry: NotSent, at: string): { needsFullPull: boolean } {
  state.side.notSent = state.side.notSent.filter((n) => n !== entry)
  if (entry.op === 'create') {
    trashLocal(state, entry.kind, localId(state, entry.id), at, `discard:${entry.id}`)
    return { needsFullPull: false }
  }
  delete state.side.fields[keyOf(entry.kind, entry.id)]
  return { needsFullPull: true }
}


/**
 * The Cloud's ANSWER to the in-flight batch was past the byte ceiling (it carries every touched entity whole). More than one op:
 * back to the outbox, the caller sends half as many; a lone op: set aside as "not sent" so the rest of the queue still goes.
 */
export function onReplyTooLarge(state: SyncState, now: string): { action: 'split'; half: number } | { action: 'parked'; count: number } {
  const flying = state.side.inflight
  if (flying && flying.ops.length > 1) {
    const half = Math.ceil(flying.ops.length / 2)
    state.side.outbox = [...flying.ops, ...state.side.outbox]
    delete state.side.inflight
    return { action: 'split', half }
  }
  return { action: 'parked', count: onBadRequest(state, 'response_too_large', now) }
}

/**
 * A 4xx the client cannot fix by resending the same bytes (400 `invalid_body`, 415…): the batch in flight leaves the outbox for the
 * visible "not sent" list (the person may re-send it), instead of looping on a request that will never be accepted (01 §1).
 */
export function onBadRequest(state: SyncState, reason: string, now: string): number {
  const flying = state.side.inflight
  if (!flying) return 0
  for (const p of ordered(state, flying.ops)) notSent(state, p, reason, now)
  delete state.side.inflight
  return flying.ops.length
}
