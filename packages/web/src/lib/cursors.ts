/**
 * cursors.ts — the switch for the agentistics cursor set (`styles/cursors.css`).
 *
 * The whole theme hangs off ONE attribute on <html>, so turning it off is the rules not matching
 * rather than a second set of rules fighting them: there is no reliable way to "reset" `cursor` on
 * a page whose controls set it inline, and `cursor: revert !important` on `*` would take the honest
 * `pointer` of every button with it.
 *
 * Written before the first paint from a local mirror, exactly like the theme and the text scale: the
 * server's answer arrives a moment later and corrects it, and a person who turned the set off must
 * not see it flash back on at every load.
 */
const KEY = 'agentistics-cursors'

/** The device's last known answer. ON unless it was turned off — the set is part of the product. */
export function readLocalCursors(): boolean {
  try { return localStorage.getItem(KEY) !== 'off' } catch { return true }
}

export function applyCursors(on: boolean, root: HTMLElement = document.documentElement): void {
  root.dataset.cursors = on ? 'on' : 'off'
  try { localStorage.setItem(KEY, on ? 'on' : 'off') } catch { /* private mode */ }
}
