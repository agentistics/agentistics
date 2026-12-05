/**
 * chatOnScreen — DOM-only leaf (no imports), so a component can ask it without reaching the voice
 * recorder's writer chain (`delivery/doors.lint.test.ts` refuses new importers of that chain).
 *
 * Is this chat actually shown? Connected, the page itself visible, and neither it nor an ancestor
 * `hidden`, `inert`, `display:none` or `visibility:hidden`/`collapse`. Read from computed style
 * (not layout), so it holds in a DOM without layout too.
 */
export function chatOnScreen(el: Element): boolean {
  const doc = el.ownerDocument
  if (!el.isConnected || doc.visibilityState === 'hidden') return false
  const view = doc.defaultView
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (n.hasAttribute('hidden') || n.hasAttribute('inert')) return false
    const cs = view?.getComputedStyle(n)
    if (cs?.display === 'none') return false
    if (n === el && (cs?.visibility === 'hidden' || cs?.visibility === 'collapse')) return false
  }
  return true
}
