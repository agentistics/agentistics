/** Every state a row can wear draws a glyph — a kind without one leaves an empty slot on the row and in
 *  the "Status" menu. `LINE_STATUS_COLOR` is a `Record<LineStatusKind, …>`, so its keys are every kind. */
import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { LINE_STATUS_COLOR, type LineStatusKind } from '../../lib/lineStatus'
import { LineStatusGlyph } from './LineStatusIcon'

const kinds = Object.keys(LINE_STATUS_COLOR) as LineStatusKind[]
const inner = (kind: LineStatusKind) =>
  renderToStaticMarkup(<LineStatusGlyph kind={kind} />).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')

test('every LineStatusKind renders a non-empty glyph', () => {
  expect(kinds).toContain('notice')
  for (const kind of kinds) expect({ kind, drawn: inner(kind).length > 0 }).toEqual({ kind, drawn: true })
})

test('"read a notice" does not look like "waiting for you"', () => {
  expect(inner('notice')).not.toBe(inner('you'))
})
