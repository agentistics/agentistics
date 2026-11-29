/**
 * stateFilterMenu.ts — PURE: the "Status" entry of the session list's ⋮ menu (SESSOES.FILTRO-STATUS,
 * owner 2026-11-28: "filtrar pelo status live da sessão, de acordo com o ícone").
 *
 * It composes nothing of its own: the options are `STATE_FILTER_KINDS` (core's `sessionLineStatus.ts`,
 * the same mapping the row icon reads), labelled with the tooltip's own words (`lineStatusWord`) and
 * drawn with the row's own glyph (`statusKind`). It is a cascade of the shared `SessionRowMenu`, so no
 * new visual pattern: "Todos" clears, every option is a multi-select toggle that keeps the menu open.
 */
import { STATE_FILTER_KINDS, lineStatusWord, type LineStatusKind } from './lineStatus'
import type { MenuEntry } from './rowMenu'

export const STATE_ACTION = 'ov:state'
export const STATE_ALL_ACTION = 'ov:state:all'

export function stateFilterMenuEntry(
  selected: readonly LineStatusKind[],
  counts: ReadonlyMap<LineStatusKind, number>,
  pt: boolean,
): MenuEntry {
  const filtered = selected.length > 0
  return {
    action: STATE_ACTION, label: 'Status', enabled: true,
    hint: filtered ? String(selected.length) : (pt ? 'Todos' : 'All'),
    heading: pt ? 'Status ao vivo' : 'Live status',
    children: [
      { action: STATE_ALL_ACTION, label: pt ? 'Todos' : 'All', enabled: true, checked: !filtered, keepOpen: true },
      ...STATE_FILTER_KINDS.map((k, i): MenuEntry => ({
        // The count rides in the label ("esperando você (2)", the menu's own "Silenciadas (2)" shape): a
        // right-hand hint keeps the label on one line and cut the long state words off at the edge.
        action: `${STATE_ACTION}:${k}`, label: `${lineStatusWord(k, pt)} (${counts.get(k) ?? 0})`, enabled: true, statusKind: k, keepOpen: true,
        checked: selected.includes(k),
        ...(i === 0 ? { separatorBefore: true } : {}),
      })),
    ],
  }
}

/** The kind a picked action names, or null for anything else ("Todos" included). */
export function stateKindOfAction(action: string): LineStatusKind | null {
  if (!action.startsWith(`${STATE_ACTION}:`) || action === STATE_ALL_ACTION) return null
  const k = action.slice(STATE_ACTION.length + 1) as LineStatusKind
  return STATE_FILTER_KINDS.includes(k) ? k : null
}
