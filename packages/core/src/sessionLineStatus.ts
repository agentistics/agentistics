/**
 * sessionLineStatus.ts — PURE: which state a session row's ICON shows, and the filter over it.
 *
 * Moved here from `web/src/lib/lineStatus.ts` (SESSOES.FILTRO-STATUS, owner 2026-11-28: "filtrar
 * pelo status live da sessão, de acordo com o ícone") so the sidebar's icon, its "Status" filter and
 * the MCP's `state` parameter all read ONE mapping. The web module re-exports everything here and
 * keeps only the presentation (colours, the tooltip sentence).
 *
 * Nothing here infers a state of its own: the kind is read from the `state` and `activeSignal` the
 * activity code already computes (`sessionActivity.ts`).
 */
import type { ActivitySignal } from './sessionActivity'

export type LineStatusKind =
  /** Working, writing (no open command): the turn is in progress or the output moved. */
  | 'writing'
  /** A tool call is open or the session holds the heavy-job lock and runs its job. */
  | 'cmd'
  /** A background task of the session is still running. */
  | 'task'
  /** Waiting in the heavy-job queue. */
  | 'queue'
  /** A dialog (question / approval) is open on the session. */
  | 'approval'
  /** The turn ended: the session is at its prompt, waiting for a person. */
  | 'you'
  /** The turn ended and the session waits on busy workers it started: nothing for a person to answer. */
  | 'workers'
  /** The turn ended after a notice from another session: nothing for a person to answer. */
  | 'notice'
  /** Alive and quiet (`idle`, `unknown`). */
  | 'idle'
  /** Finished (`exited`, `closed`). */
  | 'ended'
  /** The machine says it fell (`lost`, or the fell section). */
  | 'fell'

/** The kind a row wears. `fell` is the caller's knowledge (the machine said so); everything else is the row's. */
export function lineStatusKind(state: string, signal: ActivitySignal | null | undefined, fell = false, waitingOnWorkers = 0, afterNotice = false): LineStatusKind {
  if (fell || state === 'lost') return 'fell'
  if (state === 'exited' || state === 'closed') return 'ended'
  // A dialog outranks activity evidence, the same precedence `liveAge` applies.
  if (state === 'waiting-approval') return 'approval'
  if (signal === 'heavy-lock') return 'queue'
  if (signal === 'tool' || signal === 'heavy-hold') return 'cmd'
  if (signal === 'task') return 'task'
  if (signal === 'output' || state === 'working') return 'writing'
  if (state === 'waiting') return waitingOnWorkers > 0 ? 'workers' : afterNotice ? 'notice' : 'you'
  return 'idle'
}

/** The fields of a fleet row the icon reads. */
export interface LineStatusRow {
  state: string
  activeSignal?: ActivitySignal | null
  waitingOnWorkers?: number
  afterNotice?: true | boolean
}

/** `lineStatusKind` over a row — exactly the arguments `SessionLine` passes. */
export function rowLineStatusKind(row: LineStatusRow, fell = false): LineStatusKind {
  return lineStatusKind(row.state, row.activeSignal, fell, row.waitingOnWorkers ?? 0, row.afterNotice === true)
}

const BASE: Record<LineStatusKind, { pt: string; en: string }> = {
  writing: { pt: 'trabalhando', en: 'working' },
  cmd: { pt: 'rodando', en: 'running' },
  task: { pt: 'tarefa em segundo plano rodando', en: 'background task running' },
  queue: { pt: 'na fila de trabalho pesado', en: 'queued for heavy work' },
  approval: { pt: 'esperando sua resposta (pergunta ou aprovação)', en: 'waiting for your answer (question or approval)' },
  you: { pt: 'esperando você', en: 'waiting for you' },
  workers: { pt: 'esperando workers', en: 'waiting on workers' },
  notice: { pt: 'leu um aviso', en: 'read a notice' },
  idle: { pt: 'parada', en: 'idle' },
  ended: { pt: 'encerrada', en: 'ended' },
  fell: { pt: 'caiu', en: 'fell' },
}

/** The state's word alone ("na fila de trabalho pesado") — the icon's accessible name. */
export function lineStatusWord(kind: LineStatusKind, pt: boolean, workers = 0): string {
  if (kind === 'workers' && workers > 0) {
    const noun = workers === 1 ? 'worker' : 'workers'
    return pt ? `esperando ${workers} ${noun}` : `waiting on ${workers} ${noun}`
  }
  return pt ? BASE[kind].pt : BASE[kind].en
}

/**
 * The kinds the "Status" filter offers, in menu order: every kind a LIVE row can wear. `ended` and
 * `fell` are absent — the Ativas list never draws them (they live in Encerradas).
 */
export const STATE_FILTER_KINDS: readonly LineStatusKind[] = ['writing', 'cmd', 'task', 'queue', 'approval', 'you', 'workers', 'notice', 'idle']

/** Does the row pass the filter? An empty filter ("Todos") lets everything through. */
export function stateFilterMatches(row: LineStatusRow, kinds: readonly LineStatusKind[], fell = false): boolean {
  return kinds.length === 0 || kinds.includes(rowLineStatusKind(row, fell))
}

export function applyStateFilter<T extends LineStatusRow>(rows: readonly T[], kinds: readonly LineStatusKind[]): T[] {
  return kinds.length === 0 ? [...rows] : rows.filter(r => stateFilterMatches(r, kinds))
}

/** Picking a chosen kind removes it, an unchosen one adds it; the result stays in menu order. */
export function toggleStateFilterKind(kinds: readonly LineStatusKind[], kind: LineStatusKind): LineStatusKind[] {
  const next = new Set(kinds)
  if (next.has(kind)) next.delete(kind); else next.add(kind)
  return STATE_FILTER_KINDS.filter(k => next.has(k))
}

/** A stored / received value as a filter: total — anything unknown is dropped. */
export function parseStateFilter(v: unknown): LineStatusKind[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',').map(s => s.trim()) : []
  const set = new Set(list.filter((x): x is string => typeof x === 'string'))
  return STATE_FILTER_KINDS.filter(k => set.has(k))
}

/** The Ativas count: "N de M" while the filter narrows it, the plain number otherwise. */
export function stateFilterCountLabel(shown: number, total: number, pt: boolean, filtered: boolean): string {
  if (!filtered) return String(total)
  return pt ? `${shown} de ${total}` : `${shown} of ${total}`
}

export interface MatchTeam<T> { key: string; leader: T; members: readonly T[] }

/**
 * The hierarchy under a filter: a team shows when its leader OR one of its members matches, and
 * keeps only the matching members. A leader that does not match itself stays as CONTEXT
 * (`leaderContext`: drawn dimmed, not counted). With `leadersOnly` the list draws leaders alone, so
 * a leader is shown only when it matches.
 */
export function filterTeamsByMatch<Team extends MatchTeam<unknown>>(
  teams: readonly Team[],
  matches: (row: Team['leader']) => boolean,
  opts: { leadersOnly?: boolean } = {},
): (Team & { leaderContext: boolean })[] {
  const out: (Team & { leaderContext: boolean })[] = []
  for (const t of teams) {
    const leaderMatches = matches(t.leader)
    const members = t.members.filter(m => matches(m as Team['leader'])) as Team['members']
    if (opts.leadersOnly ? !leaderMatches : !leaderMatches && members.length === 0) continue
    out.push({ ...t, members, leaderContext: !leaderMatches })
  }
  return out
}
