/**
 * lineStatus.ts — PURE: which state ICON a sidebar row wears, and the full sentence its tooltip says.
 *
 * Owner, 2026-11-26: the activity TEXT on the right of a row ("rodando há 1 min", "na fila") squeezed
 * the title into two lines and broke it mid-word ("Moto / r"). The approved shape (option A of the
 * prototype `leader/estado-icones`) is a coloured ICON in place of the old dot, the short time beside
 * it ("1 min") and the full sentence on hover / focus / tap of the icon.
 *
 * The MAPPING (row -> kind) and the state words live in `@agentistics/core`'s `sessionLineStatus.ts`
 * since SESSOES.FILTRO-STATUS: the icon, the list's "Status" filter and the MCP `state` parameter read
 * one rule. This module keeps the presentation — the colours and the tooltip sentence.
 */
import { lineStatusWord, type LineStatusKind } from '@agentistics/core'

export {
  lineStatusKind, lineStatusWord, rowLineStatusKind, STATE_FILTER_KINDS, stateFilterMatches, applyStateFilter,
  toggleStateFilterKind, parseStateFilter, stateFilterCountLabel, filterTeamsByMatch,
} from '@agentistics/core'
export type { LineStatusKind } from '@agentistics/core'

/** The icon's colour per kind — the prototype's palette, on the product's own tokens where they exist. */
export const LINE_STATUS_COLOR: Record<LineStatusKind, string> = {
  writing: '#22c55e',
  cmd: '#58a6ff',
  task: '#2bc4b4',
  queue: '#f0a020',
  approval: '#b48cff',
  you: '#b48cff',
  // Calm on purpose: nothing is asked of the person.
  workers: 'var(--accent-cyan)',
  notice: 'var(--text-tertiary)',
  idle: 'var(--text-tertiary)',
  ended: 'var(--text-tertiary)',
  fell: 'var(--accent-red)',
}

/**
 * The tooltip's full sentence: the state word plus the short time the row shows, joined so it reads
 * ("rodando há 1 min", "trabalhando agora", "encerrada · 14:30", "caiu há 3 h"). Never "rodando há
 * agora": a span under a minute is "agora" and is said as such.
 */
export function lineStatusText(kind: LineStatusKind, time: string | null | undefined, pt: boolean, workers = 0): string {
  const base = lineStatusWord(kind, pt, workers)
  if (!time) return base
  // Ended rows carry a clock time / "ontem"; fallen rows already carry "há 3 h" / "3 h ago".
  if (kind === 'ended') return `${base} · ${time}`
  if (kind === 'fell') return `${base} ${time}`
  if (time === 'agora' || time === 'now') return `${base} ${time}`
  return pt ? `${base} há ${time}` : `${base} for ${time}`
}
