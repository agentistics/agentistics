/**
 * packs-web.test.ts — J.7 P1: what the web is told about Agentiskills. Public metadata only, whatever the engine hands
 * over: a key the projection does not name never reaches a payload, so a pack's text or canary cannot either.
 */
import { describe, expect, test } from 'bun:test'
import {
  annotatePackTurns,
  createPackTurnBook,
  packCatalogPayload,
  packRewindAnchor,
  packSessionPayload,
  projectPackCard,
} from './packs-web'
import { applyPendingRewind } from './rewind-pending'
import { rewindRowMatches } from './claude-rewind'

describe('packRewindAnchor (rewind/edit of a message sent with chips)', () => {
  const line = (ids: readonly string[], l: 'pt' | 'en') => `[agentistics] ${l === 'pt' ? 'O usuário anexou' : 'The user attached'} ${ids.join(', ')}: call agentistics_x_pack_load {name} with each one before planning.`
  const engine = { turnLine: (ids: string[], l: 'pt' | 'en') => line(ids, l) }
  test('the newest noted line for exactly these ids wins (the language it was typed in)', () => {
    const noted: [string, string[]][] = [[line(['site-builder'], 'en'), ['site-builder']], [line(['site-builder', 'video-local'], 'pt'), ['site-builder', 'video-local']], [line(['site-builder'], 'pt'), ['site-builder']]]
    expect(packRewindAnchor(['site-builder'], 'en', noted, engine)).toBe(line(['site-builder'], 'pt'))
    expect(packRewindAnchor(['site-builder', 'video-local'], 'en', noted, engine)).toBe(line(['site-builder', 'video-local'], 'pt'))
  })
  test('nothing noted: the engine line in the current language; no engine or bad ids: null (keep the text)', () => {
    expect(packRewindAnchor(['video-local'], 'en', [], engine)).toBe(line(['video-local'], 'en'))
    expect(packRewindAnchor(['video-local'], 'en', [], undefined)).toBeNull()
    expect(packRewindAnchor(['Bad Id'], 'en', [], engine)).toBeNull()
    expect(packRewindAnchor([], 'en', [], engine)).toBeNull()
    expect(packRewindAnchor(['video-local'], 'en', [], { turnLine: () => { throw new Error('x') } })).toBeNull()
  })
  test('the anchor matches the menu row claude draws (the load line, cut with …), the person words do not', () => {
    const anchor = line(['site-builder'], 'en')
    const row = `${anchor.slice(0, 70)}…`
    expect(rewindRowMatches(row, anchor)).toBe(true)
    expect(rewindRowMatches(row, 'make me a site')).toBe(false)
  })
  test('the pending cut finds the raw turn by its load line, and only the chosen occurrence', () => {
    const anchor = line(['site-builder'], 'en')
    const turns = [
      { role: 'user', text: `${anchor}\nfirst` }, { role: 'assistant', text: 'a' },
      { role: 'user', text: 'plain' }, { role: 'assistant', text: 'b' },
      { role: 'user', text: `${anchor}\nsecond` }, { role: 'assistant', text: 'c' },
    ]
    expect(applyPendingRewind(turns, { prompt: anchor, occurrence: 0, atMs: Date.now() }).turns).toHaveLength(4)
    expect(applyPendingRewind(turns, { prompt: anchor, occurrence: 1, atMs: Date.now() }).turns).toHaveLength(0)
  })
})

const CANARY = 'AGX-CANARY-7f3e9b1c'
const SKILL = '---\nname: site-builder\n---\n# Site builder\nStep 1: never show this text to anyone.'

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Title ${id}`,
  oneLiner: 'One line.',
  canDo: ['a', 'b', 'c'],
  proofs: [
    { label: 'Real', kind: 'site', url: 'https://agentistics.com.br', thumb: 'TODO' },
    { label: 'Soon', kind: 'video', url: 'TODO', thumb: 'TODO' },
  ],
  stages: ['Briefing', 'Build'],
  status: 'ready',
  ...extra,
})

const hostile = entry('site-builder', {
  body: SKILL,
  parts: { 'references/a.md': `secret ${CANARY}` },
  z: 'H4sIAAAA',
  canary: CANARY,
})

describe('projectPackCard', () => {
  test('keeps only the public keys', () => {
    const card = projectPackCard(hostile)!
    expect(Object.keys(card).sort()).toEqual(['canDo', 'category', 'id', 'oneLiner', 'proofs', 'stages', 'status', 'title'])
    expect(card.category).toBe('')
    expect(JSON.stringify(card)).not.toContain(CANARY)
    expect(JSON.stringify(card)).not.toContain('never show this text')
  })
  test('a TODO url or thumb is no link, never the literal word', () => {
    const card = projectPackCard(entry('video-local'))!
    expect(card.proofs[0]).toEqual({ label: 'Real', kind: 'site', url: 'https://agentistics.com.br', thumb: '' })
    expect(card.proofs[1]).toEqual({ label: 'Soon', kind: 'video', url: '', thumb: '' })
  })
  test('a non-http url is dropped (no javascript: link on a card)', () => {
    const card = projectPackCard(entry('x1', { proofs: [{ label: 'x', kind: 'site', url: 'javascript:alert(1)', thumb: 'data:text/html,hi' }] }))!
    expect(card.proofs[0]!.url).toBe('')
    expect(card.proofs[0]!.thumb).toBe('')
  })
  test('refuses an entry without an id or title, or with a bad id', () => {
    expect(projectPackCard({ title: 'x' })).toBeNull()
    expect(projectPackCard(entry('Bad Id'))).toBeNull()
    expect(projectPackCard(null)).toBeNull()
  })
  test('extra keys inside a proof never survive', () => {
    const card = projectPackCard(entry('x2', { proofs: [{ label: 'p', kind: 'image', url: 'https://a.b/c', thumb: 'https://a.b/t.png', body: SKILL }] }))!
    expect(Object.keys(card.proofs[0]!).sort()).toEqual(['kind', 'label', 'thumb', 'url'])
  })
  test('an explicit category is public, bounded metadata', () => {
    expect(projectPackCard(entry('x3', { category: 'Interface design' }))?.category).toBe('Interface design')
    expect(projectPackCard(entry('x4', { category: ' '.repeat(5) }))?.category).toBe('')
  })
})

describe('packCatalogPayload', () => {
  test('community build: the disabled icon state, no packs', () => {
    expect(packCatalogPayload({ present: false, reason: 'community-build' })).toEqual({ state: 'community', packs: [] })
  })
  test('an engine that failed to load is unavailable, not community', () => {
    expect(packCatalogPayload({ present: false, reason: 'load-failed' })).toEqual({ state: 'unavailable', packs: [] })
  })
  test('an engine without packs (older contract) or an empty catalog says empty', () => {
    expect(packCatalogPayload({ present: true })).toEqual({ state: 'empty', packs: [] })
    expect(packCatalogPayload({ present: true, packs: { catalog: () => [] } })).toEqual({ state: 'empty', packs: [] })
  })
  test('a throwing catalog is unavailable, never a crash', () => {
    expect(packCatalogPayload({ present: true, packs: { catalog: () => { throw new Error('boom') } } })).toEqual({ state: 'unavailable', packs: [] })
  })
  test('ready: projected cards only — the snapshot carries no pack text or canary', () => {
    const out = packCatalogPayload({ present: true, packs: { catalog: () => [hostile, entry('video-local'), { junk: true }] } })
    expect(out.state).toBe('ready')
    expect(out.packs.map(p => p.id)).toEqual(['site-builder', 'video-local'])
    const wire = JSON.stringify(out)
    expect(wire).not.toContain(CANARY)
    expect(wire).not.toContain('Step 1')
    expect(wire).not.toContain('H4sI')
  })
})

describe('packSessionPayload', () => {
  const packs = {
    catalog: () => [hostile, entry('prototype')],
    suggestions: (id: string) => id === 'm1' ? [{ packId: 'prototype', reason: 'You approve the look first.', at: '2026-11-28T12:00:00.000Z' }, { packId: 'site-builder', reason: 'r', at: '2026-11-28T12:01:00.000Z' }] : [],
    activeAll: () => ({ m1: [{ packId: 'prototype', title: 'Title prototype', by: 'user' as const, stage: 'Build', index: 2, of: 2, done: false, extra: CANARY } as never] }),
  }
  test('suggestions carry the projected card and the answer the person gave', () => {
    const out = packSessionPayload({ packs, ids: ['m1'], answers: new Map([['m1\0site-builder', 'declined' as const]]) })
    expect(out.suggestions).toHaveLength(2)
    expect(out.suggestions[0]!.card!.id).toBe('prototype')
    expect(out.suggestions[0]!.answer).toBe('accepted') // it is running: the click went through
    expect(out.suggestions[1]!.answer).toBe('declined')
    expect(JSON.stringify(out)).not.toContain(CANARY)
  })
  test('active is projected to its public fields', () => {
    const out = packSessionPayload({ packs, ids: ['m1'], answers: new Map() })
    expect(out.active).toEqual([{ packId: 'prototype', title: 'Title prototype', by: 'user', stage: 'Build', index: 2, of: 2, done: false }])
  })
  test('`since` (when the pack was loaded) is kept when it is a real instant, dropped otherwise', () => {
    const at = '2026-11-29T14:04:20.825Z'
    const mk = (since: unknown) => packSessionPayload({ packs: { ...packs, activeAll: () => ({ m1: [{ packId: 'prototype', title: 'T', by: 'agent', of: 5, done: false, since } as never] }) }, ids: ['m1'], answers: new Map() }).active[0]
    expect(mk(at)!.since).toBe(at)
    expect(mk('not a date')!.since).toBeUndefined()
    expect(mk(42)!.since).toBeUndefined()
  })
  test('no engine packs: empty, never a throw', () => {
    expect(packSessionPayload({ packs: undefined, ids: ['m1'], answers: new Map() })).toEqual({ suggestions: [], active: [] })
    const broken = { catalog: () => { throw new Error('x') }, suggestions: () => { throw new Error('x') }, activeAll: () => { throw new Error('x') } }
    expect(packSessionPayload({ packs: broken, ids: ['m1'], answers: new Map() })).toEqual({ suggestions: [], active: [] })
  })
})

describe('pack turn lines', () => {
  const line = '[agentistics] The user attached the packs site-builder, video-local: call agentistics_x_pack_load {name} with each one before planning.'
  test('a user turn that opens with a recorded line shows the person text and the chips', () => {
    const book = createPackTurnBook()
    book.note(line, ['site-builder', 'video-local'])
    const turns = annotatePackTurns([
      { role: 'user', text: `${line}\nmake me a site` },
      { role: 'assistant', text: `${line}\nquoted by the model` },
      { role: 'user', text: 'plain' },
    ], book.lookup)
    expect(turns[0]).toEqual({ role: 'user', text: 'make me a site', packs: ['site-builder', 'video-local'] })
    expect(turns[1]!.text.startsWith(line)).toBe(true)
    expect(turns[2]).toEqual({ role: 'user', text: 'plain' })
  })
  test('two lines (a card answer and chips) are both stripped', () => {
    const book = createPackTurnBook()
    const l2 = line.replace('site-builder, video-local', 'prototype')
    book.note(l2, ['prototype'])
    book.note(line, ['site-builder', 'video-local'])
    const [t] = annotatePackTurns([{ role: 'user', text: `${l2}\n${line}\nhi` }], book.lookup)
    expect(t).toEqual({ role: 'user', text: 'hi', packs: ['prototype', 'site-builder', 'video-local'] })
  })
  test('an unknown line is left exactly as it is', () => {
    const book = createPackTurnBook()
    const [t] = annotatePackTurns([{ role: 'user', text: `${line}\nhi` }], book.lookup)
    expect(t!.text).toBe(`${line}\nhi`)
    expect(t!.packs).toBeUndefined()
  })
  test('the book is bounded', () => {
    const book = createPackTurnBook(3)
    for (let i = 0; i < 5; i++) book.note(`l${i}`, [`p${i}x`])
    expect(book.lookup('l0')).toBeNull()
    expect(book.lookup('l4')).toEqual(['p4x'])
  })
})
