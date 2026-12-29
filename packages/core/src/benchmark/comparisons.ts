/**
 * The observed comparisons, built ONCE on the server (HTTP and the MCP tool carry them; the screen only
 * renders). PURE: the history's subtask rows in, ratios out. Two groups of pieces are set against each other
 * only WITHIN a size (S / M / L), and only where both sides have enough pieces; the multiplier is the
 * n-weighted geometric mean of the per-size ratios, and each per-size pair is returned with its own n, so a
 * reader can check every pair against the multiplier (with one size they are the same number).
 * Observed and biased: hard pieces go to the heavy path. No verdict here.
 */
import { percentile } from '../deliveryMetrics'
import type { HistorySubtaskRow, PieceSize } from './history'

/** A size counts for a comparison only when BOTH sides have at least this many measured pieces of it. */
export const GROUP_MIN = 3

export interface SizePair {
  size: PieceSize; medA: number; medB: number
  /** medB ÷ medA, computed here once: HTTP, MCP and the screen read it, nobody divides again. */
  ratio: number
  nA: number; nB: number
}
export interface Compared {
  /** Weighted geometric mean over the sizes of (median B / median A). */
  ratio: number
  /** The per-size medians the ratio is made of; the pooled median pair is deliberately NOT carried. */
  sizes: SizePair[]
}
/**
 * What a comparison may claim. `rework`: the two sides are DEFINED BY THE OUTCOME (pieces that needed 2+ QA rounds / 5+ sessions are
 * the ones that were hard or went wrong), so side B holds exactly the reworked pieces and "worse" is structural, not a finding: it is
 * never a verdict, only the cost of the rework. `history`: the sides are who did the work (model, harness), which history did not
 * randomise: numbers, never a verdict until a randomised-at-dispatch experiment exists.
 */
export type ComparisonNature = 'rework' | 'history'
export const COMPARISON_NATURE: Record<ComparisonKey, ComparisonNature> = { qa: 'rework', sessions: 'rework', models: 'history', harnesses: 'history' }

export interface HistoryComparison {
  /** Not `id`: the MCP tool strips every `id` key from the history, and this one is not an identifier of work. */
  key: ComparisonKey
  /** Why this comparison can never carry a verdict from history alone (see ComparisonNature). */
  nature: ComparisonNature
  nA: number; nB: number
  cost: Compared | null; wall: Compared | null
  /** QA comparison: how many more sessions; sessions comparison: the rework rate of each side. */
  third: { kind: 'sessions'; sessions: Compared | null } | { kind: 'rework'; rateA: number | null; rateB: number | null }
}

const med = (v: number[]) => percentile(v, 0.5)

/** The four observed comparisons: QA rounds, sessions per piece, the model that wrote the piece, the harness that ran it. */
export type ComparisonKey = 'qa' | 'sessions' | 'models' | 'harnesses'
export const COMPARISON_KEYS: readonly ComparisonKey[] = ['qa', 'sessions', 'models', 'harnesses']
/** Who is on side A and side B of each comparison: the ONE definition, read by `buildComparisons` and by the per-task pairs. */
export const COMPARISON_SIDES: Record<ComparisonKey, { a: (s: HistorySubtaskRow) => boolean; b: (s: HistorySubtaskRow) => boolean }> = {
  qa: { a: s => s.qaRounds === 1, b: s => s.qaRounds !== null && s.qaRounds >= 2 },
  sessions: { a: s => s.sessions === 1, b: s => s.sessions >= 5 },
  models: { a: s => s.model === 'sonnet', b: s => s.model === 'opus' },
  harnesses: { a: s => s.harness === 'claude', b: s => s.harness === 'codex' },
}

export type Pair = [number | null, number | null]
/** One task seen as the prototype's "um → outro": per column, the median piece of side A and of side B (null = that side has no measured piece). */
export interface TaskSides {
  key: ComparisonKey; nA: number; nB: number
  sessions: Pair; costUSD: Pair; wallMs: Pair; qaRounds: Pair
  /** Some priced piece of that side had a session with no price. */
  costPartial: [boolean, boolean]
  /** Not recorded anywhere yet: always `[null, null]`, never a zero. */
  defects: Pair
  /** Owner validation (the piece's subtask is `done`): true for a side whose pieces are all validated, null while any is not. Never false: nothing records a refusal. */
  accepted: [boolean | null, boolean | null]
}

/** The two sides of one task under a comparison. Medians per piece, so a side with more pieces does not look bigger. */
export function taskSides(subs: readonly HistorySubtaskRow[], key: ComparisonKey): TaskSides {
  const { a, b } = COMPARISON_SIDES[key]
  const A = subs.filter(a), B = subs.filter(b)
  const side = (g: readonly HistorySubtaskRow[], val: (s: HistorySubtaskRow) => number | null) => med(g.map(val).filter((v): v is number => v !== null))
  const pair = (val: (s: HistorySubtaskRow) => number | null): Pair => [side(A, val), side(B, val)]
  return {
    key, nA: A.length, nB: B.length,
    sessions: pair(s => s.sessions), costUSD: pair(s => s.costUSD), wallMs: pair(s => s.wallMs), qaRounds: pair(s => s.qaRounds),
    costPartial: [A.some(s => s.costPartial), B.some(s => s.costPartial)],
    defects: [null, null], accepted: [acceptedOf(A), acceptedOf(B)],
  }
}

/** The owner's validation of a side: true only when it has pieces and every one is `done`; anything else is "not validated yet" (null), never a no. */
const acceptedOf = (g: readonly HistorySubtaskRow[]): boolean | null => g.length > 0 && g.every(s => s.accepted === true) ? true : null

function matched(subs: readonly HistorySubtaskRow[], inA: (s: HistorySubtaskRow) => boolean, inB: (s: HistorySubtaskRow) => boolean, val: (s: HistorySubtaskRow) => number | null): Compared | null {
  const sizes: SizePair[] = [], per: { r: number; w: number }[] = []
  for (const size of ['S', 'M', 'L'] as const) {
    const a = subs.filter(s => s.size === size && inA(s)).map(val).filter((v): v is number => v !== null)
    const b = subs.filter(s => s.size === size && inB(s)).map(val).filter((v): v is number => v !== null)
    if (a.length < GROUP_MIN || b.length < GROUP_MIN) continue
    const medA = med(a)!, medB = med(b)!
    if (!(medA > 0) || !(medB > 0)) continue
    sizes.push({ size, medA, medB, ratio: medB / medA, nA: a.length, nB: b.length })
    per.push({ r: medB / medA, w: a.length + b.length })
  }
  if (!sizes.length) return null
  const w = per.reduce((x, p) => x + p.w, 0)
  const ratio = per.length === 1 ? per[0]!.r : Math.exp(per.reduce((x, p) => x + p.w * Math.log(p.r), 0) / w)
  return { ratio, sizes }
}

const rate = (g: readonly HistorySubtaskRow[]): number | null => {
  const known = g.filter(s => s.reworked !== null)
  return known.length >= GROUP_MIN ? known.filter(s => s.reworked).length / known.length : null
}

/** The comparisons the history supports (none when no size has enough pieces on both sides). */
export function buildComparisons(subs: readonly HistorySubtaskRow[]): HistoryComparison[] {
  const mk = (key: ComparisonKey, inA: (s: HistorySubtaskRow) => boolean, inB: (s: HistorySubtaskRow) => boolean): HistoryComparison | null => {
    const A = subs.filter(inA), B = subs.filter(inB)
    const cost = matched(subs, inA, inB, s => s.costUSD), wall = matched(subs, inA, inB, s => s.wallMs)
    if (!cost && !wall) return null
    const third: HistoryComparison['third'] = key === 'sessions'
      ? { kind: 'rework', rateA: rate(A), rateB: rate(B) }
      : { kind: 'sessions', sessions: matched(subs, inA, inB, s => s.sessions) }
    return { key, nature: COMPARISON_NATURE[key], nA: A.length, nB: B.length, cost, wall, third }
  }
  return [
    mk('qa', COMPARISON_SIDES.qa.a, COMPARISON_SIDES.qa.b),
    mk('sessions', COMPARISON_SIDES.sessions.a, COMPARISON_SIDES.sessions.b),
    mk('models', COMPARISON_SIDES.models.a, COMPARISON_SIDES.models.b),
    mk('harnesses', COMPARISON_SIDES.harnesses.a, COMPARISON_SIDES.harnesses.b),
  ].filter((c): c is HistoryComparison => c !== null)
}

/** One size of the "cost of rework" panel: what a piece that went through extra QA rounds cost over one that passed the first time. */
export interface ReworkBucket {
  size: PieceSize
  /** Pieces with exactly 1 QA round / with 2+ rounds, of this size. */
  nA: number; nB: number
  /** Median extra rounds of the 2+ side (rounds − 1). */
  extraRounds: number | null
  /** Median cost / wall of each side, and the difference per extra round (B − A) ÷ extra rounds. Null = fewer than GROUP_MIN measured pieces on a side. */
  costA: number | null; costB: number | null; costPerRound: number | null; nCost: [number, number]
  wallA: number | null; wallB: number | null; wallPerRoundMs: number | null; nWall: [number, number]
}
export interface ReworkCost { sizes: ReworkBucket[] }

/** The cost of one extra QA round by piece size, with n per bucket. An association within a size, not a cause: "no verdict" by construction. */
export function buildReworkCost(subs: readonly HistorySubtaskRow[]): ReworkCost | null {
  const sizes: ReworkBucket[] = []
  for (const size of ['S', 'M', 'L'] as const) {
    const A = subs.filter(s => s.size === size && COMPARISON_SIDES.qa.a(s)), B = subs.filter(s => s.size === size && COMPARISON_SIDES.qa.b(s))
    if (!A.length && !B.length) continue
    const col = (val: (s: HistorySubtaskRow) => number | null) => {
      const a = A.map(val).filter((v): v is number => v !== null), b = B.map(val).filter((v): v is number => v !== null)
      return { a, b, ok: a.length >= GROUP_MIN && b.length >= GROUP_MIN }
    }
    const rounds = B.map(s => s.qaRounds! - 1)
    const extra = rounds.length >= GROUP_MIN ? med(rounds) : null
    const c = col(s => s.costUSD), w = col(s => s.wallMs)
    const per = (x: { a: number[]; b: number[]; ok: boolean }) => x.ok && extra !== null && extra > 0 ? (med(x.b)! - med(x.a)!) / extra : null
    sizes.push({
      size, nA: A.length, nB: B.length, extraRounds: extra,
      costA: c.ok ? med(c.a) : null, costB: c.ok ? med(c.b) : null, costPerRound: per(c), nCost: [c.a.length, c.b.length],
      wallA: w.ok ? med(w.a) : null, wallB: w.ok ? med(w.b) : null, wallPerRoundMs: per(w), nWall: [w.a.length, w.b.length],
    })
  }
  return sizes.length ? { sizes } : null
}
