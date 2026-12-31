/**
 * Observed history by PIECE (subtask): the rows behind "Por tarefa" and "Por número de sessões".
 * PURE: plain data in, numbers out. Method: leader/metodo/ANALISE.md — a piece is a subtask `done` or
 * `in_review` with at least one linked session; size comes from the lines its sessions changed; cost is
 * tokens × price per session (never an allocation); everything that could not be measured is `null`,
 * and the coverage says how much of the pieces carry each figure. Observed and biased: no verdict here.
 */
import { percentile } from '../deliveryMetrics'
import { buildComparisons, buildReworkCost, taskSides, COMPARISON_KEYS, type ComparisonKey, type HistoryComparison, type ReworkCost, type TaskSides } from './comparisons'

export type PieceSize = 'S' | 'M' | 'L'
export const SIZE_LINES = { mediumFrom: 100, largeFrom: 500 } as const
export const sizeOfLines = (lines: number | null): PieceSize | null =>
  lines === null ? null : lines >= SIZE_LINES.largeFrom ? 'L' : lines >= SIZE_LINES.mediumFrom ? 'M' : 'S'

/** Sessions per piece, in the buckets of the approved prototype (1, 2, 3–4, 5+). */
export const BUCKETS = [
  { label: '1', min: 1, max: 1 }, { label: '2', min: 2, max: 2 }, { label: '3-4', min: 3, max: 4 }, { label: '5+', min: 5, max: null },
] as const

/** The model family a piece is compared under; any other model is `null` (not compared, never merged into a family it is not). */
export type ModelFamily = 'sonnet' | 'opus' | 'haiku'
export const modelFamily = (model: string | null | undefined): ModelFamily | null => {
  const m = (model ?? '').toLowerCase()
  return m.includes('opus') ? 'opus' : m.includes('sonnet') ? 'sonnet' : m.includes('haiku') ? 'haiku' : null
}

export interface HistorySession {
  id: string; harness: string; costUSD: number | null
  /** The model the session spent most on; null = no usage or no model recorded. */
  model?: string | null
  /** `leader` / `qa` sessions are not the piece's author: they never decide its model or harness. */
  role?: string
}
export interface HistoryPieceInput {
  id: string; taskId: string; title: string; status: string
  sessions: HistorySession[]
  /** Lines added + removed by the piece's sessions; null = no session reported any. */
  lines: number | null
  startMs: number | null; endMs: number | null
  /** QA rounds (rejections + 1); null = the piece has no recorded QA outcome. */
  qaRounds: number | null
  activeMs: number | null
}

export interface HistorySubtaskRow {
  id: string; title: string; status: string; size: PieceSize | null; sessions: number
  costUSD: number | null; costPartial: boolean; wallMs: number | null; activeMs: number | null
  qaRounds: number | null; reworked: boolean | null; lines: number | null
  /** The author's model family and harness (leader and QA sessions left out); null = not known. */
  model: ModelFamily | null; harness: string | null
  /** Owner validation: the subtask is `done`. null while it is not (never a refusal). */
  accepted: boolean | null
}
/** The task as a whole, over ALL its pieces, not one per side: what a row shows when a comparison leaves a side empty. NOT a comparison. */
export interface TaskOverall {
  pieces: number; sessions: number | null; costUSD: number | null; costPartial: boolean; wallMs: number | null; qaRounds: number | null
}
export interface HistoryTaskRow {
  id: string; title: string; status: string; size: PieceSize | null; pieces: number; sessions: number
  costUSD: number | null; costPartial: boolean; wallMs: number | null; activeMs: number | null
  qaRounds: number | null; reworkedPieces: number | null; lines: number | null
  subtasks: HistorySubtaskRow[]
  /** The task as the prototype's "um → outro", once per comparison (side A, side B): HTTP, MCP and the screen read THIS. */
  sides: Record<ComparisonKey, TaskSides>
  /** The median piece of the task, over all its pieces (cost, time, sessions, QA rounds). */
  overall: TaskOverall
}
export interface HistoryBucket {
  label: string; pieces: number
  costMedianUSD: number | null; nCost: number; wallMedianMs: number | null; nWall: number; reworkRate: number | null; nRework: number
}
export interface HistoryCoverage {
  pieces: number; withCost: number; withWall: number
  /** Pieces delivered with no real duration (start equals delivery, stamped at bulk close): out of every time median. A piece not delivered yet has no wall time either, but that is "not finished", not this. */
  withoutDuration: number
  withQa: number; withSize: number; withActive: number
  /** Share of pieces with a measured cost, 0–100; null with no pieces. */
  pctWithCost: number | null
  /** Harnesses none of whose linked sessions has a cost. */
  harnessesWithoutCost: string[]
  /** Harnesses with a cost for some sessions and not others. */
  harnessesPartialCost: string[]
}
export interface ObservedHistory {
  pieces: number
  tasks: HistoryTaskRow[]
  buckets: HistoryBucket[]
  coverage: HistoryCoverage
  /** The observed comparisons (1 QA round × 2+, 1 session × 5+), built here once: HTTP, MCP and the screen read THIS. */
  comparisons: HistoryComparison[]
  /** The cost of one extra QA round by size (the "1 round × 2+" and "1 session × 5+" sides are defined by the outcome, so they are cost of rework, never a verdict). Null = no QA-round data. */
  reworkCost?: ReworkCost | null
}

const sum = (v: number[]) => v.reduce((a, b) => a + b, 0)
const DONE = new Set(['done', 'in_review'])

/** Start → delivery in ms, or null when there is no real duration (a bulk-closed piece stamps both at once: that is not "0 min"). */
const realSpan = (p: HistoryPieceInput): number | null => p.startMs !== null && p.endMs !== null && p.endMs > p.startMs ? p.endMs - p.startMs : null

/** Most frequent / costliest value among the author's sessions; ties go to the one seen first. */
function dominant<T extends string>(items: readonly { v: T | null; w: number }[]): T | null {
  const acc = new Map<T, number>()
  for (const i of items) if (i.v !== null) acc.set(i.v, (acc.get(i.v) ?? 0) + i.w)
  let best: T | null = null, bw = -1
  for (const [k, w] of acc) if (w > bw) { best = k; bw = w }
  return best
}

function subtaskRow(p: HistoryPieceInput): HistorySubtaskRow {
  const authors = p.sessions.filter(s => s.role !== 'leader' && s.role !== 'qa')
  const priced = p.sessions.filter(s => s.costUSD !== null)
  return {
    id: p.id, title: p.title, status: p.status, size: sizeOfLines(p.lines), sessions: p.sessions.length,
    costUSD: priced.length ? sum(priced.map(s => s.costUSD!)) : null, costPartial: priced.length > 0 && priced.length < p.sessions.length,
    wallMs: realSpan(p), activeMs: p.activeMs,
    qaRounds: p.qaRounds, reworked: p.qaRounds === null ? null : p.qaRounds >= 2, lines: p.lines,
    model: dominant(authors.map(s => ({ v: modelFamily(s.model), w: 1 + (s.costUSD ?? 0) }))),
    harness: dominant(authors.map(s => ({ v: s.harness || null, w: 1 }))),
    accepted: p.status === 'done' ? true : null,
  }
}

const med = (v: readonly (number | null)[]): number | null => percentile(v.filter((x): x is number => x !== null), 0.5)
function taskOverall(rs: readonly HistorySubtaskRow[]): TaskOverall {
  return {
    pieces: rs.length, sessions: med(rs.map(r => r.sessions)), costUSD: med(rs.map(r => r.costUSD)),
    costPartial: rs.some(r => r.costPartial || r.costUSD === null), wallMs: med(rs.map(r => r.wallMs)), qaRounds: med(rs.map(r => r.qaRounds)),
  }
}

export function buildHistory(input: { pieces: readonly HistoryPieceInput[]; tasks: readonly { id: string; title: string; status?: string }[]; filters?: { fromMs?: number; toMs?: number } }): ObservedHistory {
  const f = input.filters
  const kept = input.pieces.filter(p => DONE.has(p.status) && p.sessions.length > 0 && (
    (f?.fromMs === undefined || (p.endMs !== null && p.endMs >= f.fromMs)) && (f?.toMs === undefined || (p.endMs !== null && p.endMs <= f.toMs))))
  const rows = kept.map(p => ({ p, r: subtaskRow(p) }))

  const taskInfo = new Map(input.tasks.map(t => [t.id, t]))
  const byTask = new Map<string, typeof rows>()
  for (const x of rows) byTask.set(x.p.taskId, [...(byTask.get(x.p.taskId) ?? []), x])
  const tasks: HistoryTaskRow[] = [...byTask.entries()].map(([id, xs]) => {
    const rs = xs.map(x => x.r), ps = xs.map(x => x.p)
    const priced = rs.filter(r => r.costUSD !== null)
    const lines = ps.filter(p => p.lines !== null)
    const timed = ps.filter(p => realSpan(p) !== null)
    const starts = timed.map(p => p.startMs!), ends = timed.map(p => p.endMs!)
    const actives = rs.map(r => r.activeMs).filter((v): v is number => v !== null)
    const qa = rs.filter(r => r.qaRounds !== null)
    const info = taskInfo.get(id)
    return {
      id, title: info?.title ?? id, status: info?.status ?? (rs.every(r => r.status === 'done') ? 'done' : 'in_review'),
      size: sizeOfLines(lines.length ? sum(lines.map(p => p.lines!)) : null), pieces: rs.length, sessions: sum(rs.map(r => r.sessions)),
      costUSD: priced.length ? sum(priced.map(r => r.costUSD!)) : null, costPartial: priced.length > 0 && (priced.length < rs.length || rs.some(r => r.costPartial)),
      wallMs: starts.length && ends.length ? Math.max(...ends) - Math.min(...starts) : null,
      activeMs: actives.length ? sum(actives) : null,
      qaRounds: qa.length ? sum(qa.map(r => r.qaRounds!)) : null, reworkedPieces: qa.length ? qa.filter(r => r.reworked).length : null,
      lines: lines.length ? sum(lines.map(p => p.lines!)) : null,
      subtasks: rs,
      sides: Object.fromEntries(COMPARISON_KEYS.map(k => [k, taskSides(rs, k)])) as Record<ComparisonKey, TaskSides>,
      overall: taskOverall(rs),
    }
  }).sort((a, b) => (b.costUSD ?? -1) - (a.costUSD ?? -1) || a.title.localeCompare(b.title))

  const buckets: HistoryBucket[] = BUCKETS.map(b => {
    const xs = rows.filter(x => x.r.sessions >= b.min && (b.max === null || x.r.sessions <= b.max)).map(x => x.r)
    const costs = xs.map(r => r.costUSD).filter((v): v is number => v !== null)
    const walls = xs.map(r => r.wallMs).filter((v): v is number => v !== null)
    const qa = xs.filter(r => r.reworked !== null)
    return {
      label: b.label, pieces: xs.length,
      costMedianUSD: percentile(costs, 0.5), nCost: costs.length, wallMedianMs: percentile(walls, 0.5), nWall: walls.length,
      reworkRate: qa.length ? qa.filter(r => r.reworked).length / qa.length : null, nRework: qa.length,
    }
  })

  const harness = new Map<string, { n: number; priced: number }>()
  for (const x of rows) for (const s of x.p.sessions) {
    const h = harness.get(s.harness) ?? { n: 0, priced: 0 }
    h.n++; if (s.costUSD !== null) h.priced++
    harness.set(s.harness, h)
  }
  const withCost = rows.filter(x => x.r.costUSD !== null).length
  const coverage: HistoryCoverage = {
    pieces: rows.length, withCost, withWall: rows.filter(x => x.r.wallMs !== null).length, withoutDuration: rows.filter(x => x.p.startMs !== null && x.p.endMs !== null && x.r.wallMs === null).length, withQa: rows.filter(x => x.r.qaRounds !== null).length,
    withSize: rows.filter(x => x.r.size !== null).length, withActive: rows.filter(x => x.r.activeMs !== null).length,
    pctWithCost: rows.length ? withCost / rows.length * 100 : null,
    harnessesWithoutCost: [...harness].filter(([, h]) => h.priced === 0).map(([k]) => k).sort(),
    harnessesPartialCost: [...harness].filter(([, h]) => h.priced > 0 && h.priced < h.n).map(([k]) => k).sort(),
  }
  return { pieces: rows.length, tasks, buckets, coverage, comparisons: buildComparisons(rows.map(x => x.r)), reworkCost: buildReworkCost(rows.map(x => x.r)) }
}

const QA_LABEL = /^\s*(re-?)?QA(?![A-Za-z])|\bre-?QA\b/i

/**
 * QA rounds of a piece, read from the labels of its QA sessions — INDICATIVE: the delivery flow records no
 * structured QA verdict, so this is the only trace. Each QA session is a round, or the highest round a label
 * states (`rodada 3`, `r2`, `QA2`). No QA-labelled session = unknown (null), never zero.
 */
export function qaRoundsFromLabels(labels: readonly string[]): number | null {
  const qa = labels.filter(l => QA_LABEL.test(l))
  if (!qa.length) return null
  const stated = qa.map(l => {
    const m = /(?:rodada\s*|\br|^\s*(?:re-?)?QA)(\d{1,2})\b/i.exec(l)
    return m ? Number(m[1]) : 0
  })
  return Math.max(qa.length, ...stated)
}

/**
 * Review rounds read from the delivery flow's own phase history, for a piece with no QA outcome and no QA label: each entry into the
 * leader's review (`revisao_lider`) or QA (`qa`) is one round, so a piece sent back to `ajuste` and reviewed again has two. A piece that
 * never reached a review has none: null, never zero.
 */
export function reviewRoundsFromHistory(moves: readonly { to: string }[]): number | null {
  const n = moves.filter(m => m.to === 'revisao_lider' || m.to === 'qa').length
  return n > 0 ? n : null
}
