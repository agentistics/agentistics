/** Local-only, durable attribution at the existing writer door (05 §2.3). */
import type { GuardContext } from '../delivery/guard'
import type { TaskBook } from '../sessions/task-model'
import { listRecords } from './book'
import type { ActorHint } from './project'
import { BOARD_KINDS } from './wire'

export function principalHint(guard?: GuardContext): ActorHint {
  const p = guard?.principal
  if (p?.kind === 'session') return { session: p.id }
  if (p?.kind === 'flow') return { system: 'flow' }
  if (p?.kind === 'owner') return { person: true }
  return { author: '' }
}

export function stampActors(before: TaskBook, after: TaskBook, guard?: GuardContext): void {
  const hints = { ...before.boardActors, ...after.boardActors }
  for (const kind of BOARD_KINDS) {
    const prior = new Map(listRecords(before, kind).map(r => [r.data.id, r]))
    const next = new Map(listRecords(after, kind).map(r => [r.data.id, r]))
    for (const id of new Set([...prior.keys(), ...next.keys()])) {
      if (JSON.stringify(prior.get(id)) === JSON.stringify(next.get(id))) continue
      const key = `${kind}:${id}`
      const record = next.get(id)?.data
      // Older comment/thread/file doors carry an author but no proven principal. Let §2.3 resolve that
      // text against the known sessions at capture time; never overwrite it with an anonymous hint.
      if ((!guard || guard.principal.kind === 'unattributed') && [record?.author, record?.openedBy, record?.actor].some(v => typeof v === 'string' && v.length > 0)) delete hints[key]
      else hints[key] = principalHint(guard)
    }
  }
  if (Object.keys(hints).length) after.boardActors = hints
}

export function readActors(raw: unknown): TaskBook['boardActors'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: NonNullable<TaskBook['boardActors']> = {}
  for (const [key, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object') continue
    if (typeof v.session === 'string' && v.session.length > 0 && v.session.length <= 64) out[key] = { session: v.session }
    else if (['guard', 'flow', 'engine'].includes(v.system)) out[key] = { system: v.system }
    else if (v.person === true) out[key] = { person: true }
    else out[key] = { author: '' }
  }
  return out
}
