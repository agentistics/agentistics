/**
 * task-native.ts — PURE. A NATIVE session filed on the board (`NativeSessionLink`), turned into the
 * read row every rollup already walks — the same move `task-historical.ts` makes for a conversation
 * with no registry row, for the same reason: a native session has no fleet row either.
 *
 * ## The row
 *
 * `nativeRows` builds a `BoardRow` flagged `native: true`, with `harness: 'agentistics'` (the native
 * runtime is a `RunHarness`, not a `HarnessId` — `BoardRow` is the one place the board's rows admit
 * it). It is built in memory, per read, and handed ONLY to the board's readers (`TaskWorld.rollupRows`):
 * nothing that probes, reopens or attaches to a fleet session ever sees one, and the light
 * reader (`loadTaskBoard`) leaves them out.
 *
 * `id` and `conversationId` are both the native session id: one session is one conversation, so the dedupe and
 * ownership rules (`distinctConversations`, `conversationOwners`) apply unchanged, and `createdAt` is
 * the FILING stamp (`linkedAt`) exactly as for a historical link.
 *
 * ## The money
 *
 * The cost is the ENGINE's snapshot (`link.usage`), never re-derived here from tokens and a rate
 * table: the engine priced each response and knows whether the provider stated it. No snapshot yet
 * means "not measured" — `nativeRollupSession` returns `costUSD: null`, never a confident zero.
 */
import type { NativeSessionLink, NativeSessionUsage } from './task-model'
import type { RollupSession } from './task-rollup'
import type { BoardRow } from './types'

/**
 * A read-only row synthesised from a `NativeSessionLink`. Never written anywhere.
 *
 * ## While the native harness is HIDDEN (owner, 2026-12-01: off and not visible)
 *
 * `hidden: true` (the id stays `agentistics` on the row; `harnessKeyOf` reads it as `''`) — the spend it recorded was real, so the row still feeds every
 * TOTAL (cost, tokens, rounds), but no row, chip, filter or breakdown may name the harness: `''` is
 * the board's existing "no harness" key (a plan factor never covers it, so the slice keeps its API
 * figure exactly as under `agentistics`), the session list leaves the row out (`visibleSessionRows`),
 * and the chip/ranking readers skip an empty key.
 */
export type NativeRow = BoardRow & { native: true; harness: 'agentistics'; hidden?: true; nativeUsage?: NativeSessionUsage }

export function isNativeRow(r: BoardRow): r is NativeRow {
  return (r as { native?: unknown }).native === true
}

/** A native row the board may not show (the central switch or the runtime gate is off). */
export function isHiddenNativeRow(r: BoardRow): boolean {
  return isNativeRow(r) && r.hidden === true
}

/** The harness KEY a board reader groups by: `''` (no harness, never ranked or chipped) for a hidden native row. */
export function harnessKeyOf(r: BoardRow): string {
  return isHiddenNativeRow(r) ? '' : r.harness
}

/** The rows a task's SESSION LIST draws: a hidden native session is spend, never a listed session. */
export function visibleSessionRows<R extends BoardRow>(rows: readonly R[]): R[] {
  return rows.filter(r => !isHiddenNativeRow(r))
}

type ScrubbableEvent = { kind: string; actor?: string; detail?: string; from?: string; to?: string }

// Bounded on both ends and lowercase hex only: an OpenCode id (`ses_e53f48c24ffeMy9o…`, base62) is NOT a native one (RE-QA r15).
const NATIVE_ID_IN_TEXT = /\bses_[0-9a-f]{8,}\b/

const isNativeFilingEvent = (e: ScrubbableEvent) =>
  e.kind === 'session' && typeof e.detail === 'string' && /^agentistics\b/.test(e.detail)

/**
 * The activity log as READ while the native harness is hidden: the stored events are untouched, but
 * no served one carries the native session's title or id (owner, 2026-12-01: off and not visible).
 *
 * - the filing event itself (`agentistics · native` / `· historical`) says nothing but who and what,
 *   so it is not served at all;
 * - any other event whose actor is a native session (its title is what a filing signed its status
 *   move with) keeps what happened and names an anonymous `assistant`;
 * - a `ses_` id in `detail`/`from`/`to` drops that field.
 *
 * Identities come from the links AND from the filing events, so a session later detached or deleted
 * is still recognised. Pure.
 */
export function scrubHiddenNativeEvents<E extends ScrubbableEvent>(
  events: readonly E[], links: readonly NativeSessionLink[], shown: boolean,
): E[] {
  if (shown) return [...events]
  const names = new Set<string>()
  for (const l of links) { names.add(l.sessionId); if (l.label) names.add(l.label) }
  for (const e of events) if (isNativeFilingEvent(e)) { if (e.actor) names.add(e.actor); if (e.to) names.add(e.to) }
  const isNative = (v: string | undefined) => v !== undefined && (names.has(v) || NATIVE_ID_IN_TEXT.test(v))
  return events.flatMap(e => {
    if (isNativeFilingEvent(e)) return []
    const patch: ScrubbableEvent = { ...e }
    let changed = false
    if (isNative(patch.actor)) { patch.actor = 'assistant'; changed = true }
    for (const key of ['detail', 'from', 'to'] as const) if (isNative(patch[key])) { delete patch[key]; changed = true }
    return [changed ? patch as E : e]
  })
}

/** The identities (ids and titles) of the hidden native sessions among `rows`. */
export function hiddenNativeNames(rows: readonly BoardRow[]): Set<string> {
  const names = new Set<string>()
  for (const r of rows) if (isHiddenNativeRow(r)) { names.add(r.id); if (r.conversationId) names.add(r.conversationId); if (r.label) names.add(r.label) }
  return names
}

type ScrubbableComment = { author: string; sessionId?: string; deliveries?: { sessionId: string }[] }
type ScrubbableThread = {
  openedBy: string; openedBySession?: string
  participants: { sessionId: string; label?: string }[]; mutedSessions?: string[]
}

const isNativeIdentity = (names: ReadonlySet<string>, v: string | undefined) =>
  v !== undefined && (names.has(v) || NATIVE_ID_IN_TEXT.test(v))

/** A reader's test for one identity (a session id, a title) of a hidden native session: a name the
 *  rows still give, or any `ses_` id (the ones a detached session left behind). */
export const isHiddenNativeIdentity = isNativeIdentity

const NATIVE_ID_EXACT = /^ses_[0-9a-f]{8,}$/
/** Fields that NAME who did something; anonymised when their object also carries a native id. */
const LABEL_KEYS = new Set(['author', 'by', 'openedBy', 'label', 'heldBy', 'actor'])

/**
 * The LAST line of the board's readers while the native harness is hidden (RE-QA r5–r9 found one
 * structured field per round: comments, threads, claims, repoFromSession, subtask.sessionId,
 * ownerRequest…). Walks a reply once: a whole `ses_` id is dropped from objects and arrays; a name
 * field (author, by, openedBy, label, heldBy, actor) becomes `assistant` when it holds a hidden title or
 * an id, or sits next to a native id. Free text (a comment body) keeps any id it
 * quotes; the stored records are never touched. Pure.
 */
/**
 * Every identity a hidden native session ever had on this board: its rows, its current links and the
 * filing events it left (they outlive a detach), so a reader still recognises a title after the last
 * native session was unfiled (RE-QA r9: a file's author). Pure.
 */
export function hiddenNativeNamesEver(
  rows: readonly BoardRow[], links: readonly NativeSessionLink[], events: readonly ScrubbableEvent[],
): Set<string> {
  const names = hiddenNativeNames(rows)
  for (const l of links) { names.add(l.sessionId); if (l.label) names.add(l.label) }
  for (const e of events) if (isNativeFilingEvent(e)) { if (e.actor) names.add(e.actor); if (e.to) names.add(e.to) }
  return names
}

export function scrubNativeDeep<T>(value: T, names: ReadonlySet<string>): T {
  // An ID is recognised by its shape anywhere; a hidden session's TITLE only in a name field (a task may
  // well be titled like a session, and keeps its title).
  const isNativeId = (v: unknown): v is string => typeof v === 'string' && NATIVE_ID_EXACT.test(v)
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.filter(x => !isNativeId(x)).map(walk)
    if (!v || typeof v !== 'object') return v
    const o = v as Record<string, unknown>
    const tainted = Object.values(o).some(isNativeId)
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(o)) {
      if (LABEL_KEYS.has(k) && typeof x === 'string' && (tainted || names.has(x) || isNativeId(x))) { out[k] = 'assistant'; continue }
      if (isNativeId(x)) continue
      out[k] = walk(x)
    }
    return out
  }
  return walk(value) as T
}

/**
 * A printed LINE with the same rule: a JSON line is scrubbed as data (pretty-printing kept), a plain line has every
 * whole native id and hidden session title replaced by `assistant`. For CLIs that print records as they come.
 */
export function scrubNativeLine(line: string, names: ReadonlySet<string>): string {
  const trimmed = line.trimStart()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const scrubbed = JSON.stringify(scrubNativeDeep(JSON.parse(line), names), null, line.includes('\n') ? 2 : undefined)
      return scrubbed
    } catch { /* not JSON: fall through to the text rule */ }
  }
  let out = line.replace(/\bses_[0-9a-f]{8,}\b/g, 'assistant')
  // A title is replaced only as a whole word, so a short hidden title ("Fix") never rewrites "Fixture" (RE-QA r14 obs.).
  for (const n of names) {
    if (!n || NATIVE_ID_EXACT.test(n)) continue
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'gu'), 'assistant')
  }
  return out
}

/** A claim (lease) is READ anonymised when a hidden native session holds it: `by` becomes `assistant`
 *  and its `ses_` id is dropped. The stored lease is untouched (RE-QA r8). */
export function anonClaimHolder(claim: { by: string; sessionId?: string }, names: ReadonlySet<string>): boolean {
  return isNativeIdentity(names, claim.by) || isNativeIdentity(names, claim.sessionId)
}
export function scrubHiddenNativeClaim<T extends { claim?: { by: string; sessionId?: string } }>(t: T, names: ReadonlySet<string>): T {
  if (!t.claim || !anonClaimHolder(t.claim, names)) return t
  const { sessionId: _s, ...claim } = t.claim
  return { ...t, claim: { ...claim, by: 'assistant' } }
}

/**
 * A board COMMENT as READ while the native harness is hidden: the stored record is untouched and the
 * text stays, but the author a native session signed with becomes an anonymous `assistant` and its
 * `ses_` id (also in `deliveries`) is dropped. Pure; `names` is `hiddenNativeNames(rows)`.
 */
export function scrubHiddenNativeComment<C extends ScrubbableComment>(c: C, names: ReadonlySet<string>): C {
  const authorHidden = isNativeIdentity(names, c.author) || isNativeIdentity(names, c.sessionId)
  const deliveries = c.deliveries?.filter(d => !isNativeIdentity(names, d.sessionId))
  const deliveriesChanged = deliveries !== undefined && deliveries.length !== c.deliveries!.length
  if (!authorHidden && !deliveriesChanged) return c
  const out = { ...c } as ScrubbableComment
  if (authorHidden) { out.author = 'assistant'; delete out.sessionId }
  if (deliveriesChanged) { if (deliveries!.length) out.deliveries = deliveries; else delete out.deliveries }
  return out as C
}

/** The same for a thread: who opened it, its participants and its muted list never name a hidden native session. */
export function scrubHiddenNativeThread<T extends ScrubbableThread>(t: T, names: ReadonlySet<string>): T {
  const touched = isNativeIdentity(names, t.openedBy) || isNativeIdentity(names, t.openedBySession)
    || t.participants.some(p => isNativeIdentity(names, p.sessionId) || isNativeIdentity(names, p.label))
    || (t.mutedSessions ?? []).some(m => isNativeIdentity(names, m))
  if (!touched) return t
  const out = { ...t } as ScrubbableThread
  if (isNativeIdentity(names, t.openedBy) || isNativeIdentity(names, t.openedBySession)) { out.openedBy = 'assistant'; delete out.openedBySession }
  out.participants = t.participants.filter(p => !isNativeIdentity(names, p.sessionId) && !isNativeIdentity(names, p.label))
  if (t.mutedSessions) out.mutedSessions = t.mutedSessions.filter(m => !isNativeIdentity(names, m))
  return out as T
}

/** `shown` is the server's native gate (`nativeExperimentalOn()`, which carries the central switch). */
export function nativeRows(links: readonly NativeSessionLink[], shown: boolean): NativeRow[] {
  return links.map(l => ({
    // The SESSION id, not the link's own (`native:<id>`): every surface opens a row at
    // `/sessions/<id>` and unfiles it by id, and both already resolve a native session by it.
    id: l.sessionId,
    harness: 'agentistics' as const,
    ...(shown ? {} : { hidden: true as const }),
    cwd: l.cwd ?? '',
    createdAt: l.linkedAt,
    ...(l.label ? { label: l.label } : {}),
    ...(l.usage?.model ? { model: l.usage.model } : {}),
    taskId: l.taskId,
    ...(l.subtaskId ? { subtaskId: l.subtaskId } : {}),
    conversationId: l.sessionId,
    conversationLink: 'assigned' as const,
    native: true as const,
    ...(l.usage ? { nativeUsage: l.usage } : {}),
  }))
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const count = (v: unknown): v is number => finite(v) && v >= 0 && Number.isInteger(v)

/**
 * A usage snapshot as the board keeps it, or null when it cannot be trusted. Every number is checked
 * (an engine is a separate build; a hand-edited file is not bound by either): a negative or non-finite
 * figure drops the whole snapshot — a cost that might be wrong is not shown as a cost.
 */
export function sanitizeNativeUsage(raw: unknown): NativeSessionUsage | null {
  if (!raw || typeof raw !== 'object') return null
  const u = raw as Record<string, unknown>
  if (!count(u.responses) || !count(u.rounds)) return null
  if (u.tokens !== null && !count(u.tokens)) return null
  if (u.costUSD !== null && !(finite(u.costUSD) && u.costUSD >= 0)) return null
  if (typeof u.updatedAt !== 'string' || !Number.isFinite(Date.parse(u.updatedAt))) return null
  return {
    responses: u.responses,
    rounds: u.rounds,
    tokens: u.tokens as number | null,
    costUSD: u.costUSD as number | null,
    costMeasured: u.costMeasured === true && u.costUSD !== null,
    ...(typeof u.model === 'string' && u.model.trim() ? { model: u.model.trim().slice(0, 200) } : {}),
    updatedAt: u.updatedAt,
  }
}

/**
 * The rollup entry of a native row: the engine's snapshot, or — with none yet — a session used with
 * no numbers (`costUSD: null`), exactly like a registry row whose conversation is not in the store.
 * Cost is keyed by the native harness, so a plan basis (which covers adapter harnesses) never rescales it.
 */
export function nativeRollupSession(r: NativeRow): RollupSession {
  const u = r.nativeUsage
  return {
    rowId: r.id,
    provenance: 'assigned',
    meta: null,
    costUSD: u ? u.costUSD : null,
    ...(u && u.costUSD !== null ? { costMeasured: u.costMeasured } : {}),
    native: { harness: harnessKeyOf(r) as 'agentistics' | '', tokens: u ? u.tokens : null, rounds: u ? u.rounds : null, reported: u !== undefined },
  }
}
