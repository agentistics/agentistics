/** §2.2 provenance (text derived from a request to an assistant) and §2.4 redaction. */
import type { LocalBook, Marked, TextField, Trashed } from './local'
import { LIMITS } from './wire'

const PEDIDO_ID = /p-[0-9a-f]{12}/

export interface MarkInput extends Marked {
  title: string
  ownerRequest?: unknown
}

/**
 * §2.2 N1: derive and persist the mark on an existing book. `engineLinked` = ids the engine links to a pedido. Errs wide:
 * a false positive only hides a title. An entity already marked (even partly released) is never re-marked.
 */
export function deriveMarks(book: LocalBook, engineLinked: ReadonlySet<string> = new Set()): string[] {
  const marked: string[] = []
  for (const t of book.tasks) if (markOne(t, ['title', 'detail'], engineLinked)) marked.push(t.id)
  for (const s of book.subtasks) if (markOne(s, ['title', 'notes'], engineLinked)) marked.push(s.id)
  return marked
}

/** The mark of ONE card (the same predicate as `deriveMarks`): true when it was just marked. Projection calls it on its own record. */
export function markOne(e: MarkInput & { id: string }, held: TextField[], engineLinked: ReadonlySet<string> = new Set()): boolean {
  if (e.textFrom !== undefined) return false
  const hit =
    e.ownerRequest !== undefined || PEDIDO_ID.test(e.title) || engineLinked.has(e.id) || e.title.startsWith('Pedido do dono')
  if (!hit) return false
  e.textFrom = 'ownerRequest'
  e.textHeld = held
  return true
}

/** A mark with no list at all errs WIDE (§2.2): every field is held. An empty list means a person released them all. */
export const isHeld = (e: Marked, field: TextField): boolean =>
  e.textFrom === 'ownerRequest' && (e.textHeld === undefined || e.textHeld.includes(field))

/** §2.2 rule 3: a PERSON edit releases only that field. A session edit releases nothing. */
export function releaseHeld(e: Marked, fields: readonly TextField[], editor: 'person' | 'session' | 'system'): void {
  if (editor !== 'person' || e.textFrom !== 'ownerRequest') return
  e.textHeld = (e.textHeld ?? ['title', 'detail', 'notes']).filter((f) => !fields.includes(f))
}

interface Held {
  text: string
  ref: string
}

/**
 * Every held title, its first line and notes of the book, every text released from a held field (`released`, §2.2 rule 2
 * 0.2.1) and the request text itself while the entity keeps `ownerRequest` — longest first (so a title inside a note is
 * not half-replaced).
 */
function heldTexts(book: LocalBook, alsoMarked: readonly Trashed[], released: Readonly<Record<string, string[]>> = {}): Held[] {
  const out: Held[] = []
  const add = (ref: string, value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) return
    out.push({ text: value, ref })
    const first = value.split('\n')[0]!.trim()
    if (first && first !== value) out.push({ text: first, ref })
  }
  const gone = (kind: 'task' | 'subtask') => alsoMarked.filter((x) => x.entity.kind === kind).map((x) => x.entity.data as never)
  for (const [kind, list] of [['task', [...book.tasks, ...gone('task')]], ['subtask', [...book.subtasks, ...gone('subtask')]]] as const) {
    for (const e of list as readonly (Marked & { id: string; title: string; ownerRequest?: { text?: unknown } })[]) {
      const ref = `${kind}:${e.id}`
      const detail = (e as { detail?: unknown }).detail
      const notes = (e as { notes?: unknown }).notes
      if (isHeld(e, 'title')) add(ref, e.title)
      if (isHeld(e, 'detail')) add(ref, detail)
      if (isHeld(e, 'notes')) add(ref, notes)
      // the request itself, even after a session rewrote the card's text or a person released every field
      const request = e.ownerRequest?.text
      add(ref, request)
      // composer-task: the title is the request's first line cut at 120
      if (typeof request === 'string') add(ref, request.split('\n')[0]!.trim().slice(0, 120))
      for (const text of released[ref] ?? []) add(ref, text)
    }
  }
  return out.sort((a, b) => b.text.length - a.text.length)
}

/**
 * §2.2 rule 2 (N2) for a product-generated string. A string that IS a held text is dropped (`undefined`, roundtrip case 1);
 * one that CONTAINS it gets the neutral reference `<kind>:<id>`.
 */
export function neutralize(
  book: LocalBook, value: string, trash: readonly Trashed[] = [], released: Readonly<Record<string, string[]>> = {},
): string | undefined {
  let out = value
  for (const h of heldTexts(book, trash, released)) {
    if (value === h.text) return undefined
    out = out.split(h.text).join(h.ref)
  }
  return out
}

/**
 * §2.2 rule 2 for a text field that cannot be omitted or that a session/product may have filled from the card (0.2.1:
 * `blockedReason`, thread `title`, attempt `label`, link `label`, `dueReason.reason`, `claim.note`, criterion
 * `text`/reasons): a held text becomes the neutral reference, whole or inside. Comment `body` is never rewritten.
 */
export function neutralText(
  book: LocalBook, value: string, trash: readonly Trashed[] = [], released: Readonly<Record<string, string[]>> = {},
): string {
  let out = value
  for (const h of heldTexts(book, trash, released)) out = out.split(h.text).join(h.ref)
  return out
}

/** Remember the values of held fields a person just released (`before` = the entity before the edit). */
export function rememberReleased(released: Record<string, string[]>, ref: string, before: Marked, after: Marked): void {
  for (const f of ['title', 'detail', 'notes'] as const) {
    const v = (before as Record<string, unknown>)[f]
    if (!isHeld(before, f) || isHeld(after, f) || typeof v !== 'string' || !v.trim()) continue
    const list = (released[ref] ??= [])
    if (!list.includes(v)) list.push(v)
  }
}

export const ellipsize = (s: string, max: number): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`)

export const eventDetail = (s: string): string => ellipsize(s, LIMITS.maxEventDetail)
export const eventFromTo = (s: string): string => ellipsize(s, LIMITS.maxEventFromTo)
