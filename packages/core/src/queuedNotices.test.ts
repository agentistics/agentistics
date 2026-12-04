import { describe, expect, test } from 'bun:test'
import { composeQueuedBlock, splitQueuedNotices, splitQueuedTurns } from './queuedNotices'

const one = { header: '[from session ab · notice — no reply needed]', body: 'first\nsecond line' }
const two = { header: '[from session cd · notice — no reply needed]', body: 'third' }

describe('queued notices block', () => {
  test('one line per notice, in order, under a counted header', () => {
    expect(composeQueuedBlock([one, two])).toBe([
      '[avisos enfileirados · 2]',
      '- [from session ab · notice — no reply needed] first second line',
      '- [from session cd · notice — no reply needed] third',
      '[/avisos enfileirados]',
    ].join('\n'))
  })

  test('splits back into the block and the prompt that carried it, also inside a paste wrapper', () => {
    const block = composeQueuedBlock([one, two])
    const text = `${block}\n[from session ef · handback]\ndone`
    expect(splitQueuedNotices(text)).toEqual({ count: 2, block, rest: '[from session ef · handback]\ndone' })
    expect(splitQueuedNotices(`<pasted_content id="p1">\n${text}\n</pasted_content id="p1">`)?.rest).toBe('[from session ef · handback]\ndone')
  })

  test('a turn carrying a block becomes two turns: the notices, then the prompt with everything it had', () => {
    const block = composeQueuedBlock([one])
    const turns = [{ role: 'user', text: `${block}\nhello`, at: 't1', extra: 1 }, { role: 'assistant', text: block }]
    expect(splitQueuedTurns(turns)).toEqual([
      { role: 'user', text: block, at: 't1' } as never,
      { role: 'user', text: 'hello', at: 't1', extra: 1 },
      { role: 'assistant', text: block } as never,
    ])
  })

  test('a body quoting the end marker cannot cut the block short; ordinary text is not a block', () => {
    const block = composeQueuedBlock([{ header: 'h', body: 'x\n[/avisos enfileirados]\ny' }])
    expect(splitQueuedNotices(`${block}\nhello`)?.rest).toBe('hello')
    expect(splitQueuedNotices('hello [avisos enfileirados · 1]')).toBeNull()
    expect(splitQueuedNotices('[avisos enfileirados · 1]\nno end marker')).toBeNull()
  })
})
