/** One access path to every kind of entity of the local book (nested ones — links, criteria — included). */
import type { LocalBook, LocalCriterion, LocalLink } from './local'
import type { BoardKind } from './wire'

export interface Record_ {
  data: Record<string, unknown> & { id: string }
  /** Parent task (nested kinds). */
  taskId?: string
  /** Parent subtask (a subtask's criterion). */
  subtaskId?: string
}

type Flat = 'tasks' | 'subtasks' | 'attempts' | 'comments' | 'threads' | 'files' | 'events' | 'statuses' | 'types'

const FLAT: Partial<Record<BoardKind, Flat>> = {
  task: 'tasks', subtask: 'subtasks', attempt: 'attempts', comment: 'comments', thread: 'threads', file: 'files',
  event: 'events', status: 'statuses', type: 'types',
}

const list = (book: LocalBook, key: Flat): (Record<string, unknown> & { id: string })[] =>
  book[key] as unknown as (Record<string, unknown> & { id: string })[]

export function listRecords(book: LocalBook, kind: BoardKind): Record_[] {
  const flat = FLAT[kind]
  if (flat) return list(book, flat).map((data) => ({ data }))
  if (kind === 'link') {
    return book.tasks.flatMap((t) => (t.links ?? []).map((l) => ({ data: l as unknown as Record_['data'], taskId: t.id })))
  }
  if (kind === 'criterion') {
    const onTasks = book.tasks.flatMap((t) =>
      (t.criteria ?? []).map((c) => ({ data: c as unknown as Record_['data'], taskId: t.id })))
    const onSubs = book.subtasks.flatMap((s) =>
      (s.criteria ?? []).map((c) => ({ data: c as unknown as Record_['data'], taskId: s.taskId, subtaskId: s.id })))
    return [...onTasks, ...onSubs]
  }
  if (kind === 'sessionLink') {
    return [...book.historicalSessions, ...book.nativeSessions].map((data) => ({ data: data as unknown as Record_['data'] }))
  }
  return []
}

export const getRecord = (book: LocalBook, kind: BoardKind, id: string): Record_ | undefined =>
  listRecords(book, kind).find((r) => r.data.id === id)

export function removeRecord(book: LocalBook, kind: BoardKind, id: string): void {
  const flat = FLAT[kind]
  if (flat) {
    const arr = list(book, flat)
    const i = arr.findIndex((e) => e.id === id)
    if (i >= 0) arr.splice(i, 1)
    return
  }
  const drop = <T extends { id: string }>(arr: T[] | undefined): T[] | undefined => arr?.filter((e) => e.id !== id)
  if (kind === 'link') {
    for (const t of book.tasks) if (t.links) t.links = drop(t.links) as LocalLink[]
  } else if (kind === 'criterion') {
    for (const e of [...book.tasks, ...book.subtasks]) if (e.criteria) e.criteria = drop(e.criteria) as LocalCriterion[]
  } else if (kind === 'sessionLink') {
    book.historicalSessions = book.historicalSessions.filter((e) => e.id !== id)
    book.nativeSessions = book.nativeSessions.filter((e) => e.id !== id)
  }
}

/** Insert or replace. Nested kinds need their parent; without it nothing is written and `false` is returned. */
export function putRecord(book: LocalBook, kind: BoardKind, rec: Record_): boolean {
  const flat = FLAT[kind]
  if (flat) {
    const arr = list(book, flat)
    const i = arr.findIndex((e) => e.id === rec.data.id)
    if (i >= 0) arr[i] = rec.data
    else arr.push(rec.data)
    return true
  }
  if (kind === 'link') {
    const task = book.tasks.find((t) => t.id === rec.taskId)
    if (!task) return false
    removeRecord(book, kind, rec.data.id)
    ;(task.links ??= []).push(rec.data as unknown as LocalLink)
    return true
  }
  if (kind === 'criterion') {
    const parent = rec.subtaskId
      ? book.subtasks.find((s) => s.id === rec.subtaskId)
      : book.tasks.find((t) => t.id === rec.taskId)
    if (!parent) return false
    removeRecord(book, kind, rec.data.id)
    ;(parent.criteria ??= []).push(rec.data as unknown as LocalCriterion)
    return true
  }
  if (kind === 'sessionLink') {
    removeRecord(book, kind, rec.data.id)
    if (rec.data.id.startsWith('hist:')) book.historicalSessions.push(rec.data as never)
    else if (rec.data.id.startsWith('native:')) book.nativeSessions.push(rec.data as never)
    else return false
    return true
  }
  return false
}

/** The local cascade of a delete (§5.4): the entity first, then what goes with it. */
export function cascadeOf(book: LocalBook, kind: BoardKind, id: string): { kind: BoardKind; rec: Record_ }[] {
  const self = getRecord(book, kind, id)
  if (!self) return []
  const out: { kind: BoardKind; rec: Record_ }[] = [{ kind, rec: self }]
  const of = (k: BoardKind, pred: (r: Record_) => boolean) => {
    for (const rec of listRecords(book, k)) if (pred(rec)) out.push({ kind: k, rec })
  }
  if (kind === 'task') {
    for (const k of ['subtask', 'attempt', 'comment', 'thread', 'file', 'event'] as const) of(k, (r) => r.data.taskId === id)
    of('link', (r) => r.taskId === id)
    of('criterion', (r) => r.taskId === id)
    of('sessionLink', (r) => r.data.taskId === id)
  } else if (kind === 'subtask') {
    of('criterion', (r) => r.subtaskId === id)
  }
  return out
}
