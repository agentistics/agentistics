import { describe, expect, test } from 'bun:test'
import {
  AGENTISKILLS_PRODUCT_NAME, AGENTISKILLS_TEXT, addDisabled, addLabel, answerText, byLine, catalogCountText, filterPackCards, keptChips,
  packCategories, packCategoryLabel, packCategoryOf, parseCatalog, parseSessionPacks, elapsedLabel, pillParts,
  placeSuggestions, promptActRequest, selectionSummary, skillText, toggleDraft, type PackCard,
} from './agentiskills'
import { stripComments } from './stripComments'

const card = (id: string): PackCard => ({ id, title: `T ${id}`, oneLiner: 'o', canDo: ['a'], proofs: [], stages: ['A', 'B', 'C'], status: 'ready' })

describe('agentiskills i18n', () => {
  test('pt and en carry the same agentiskills.* keys, none empty', () => {
    const pt = Object.keys(AGENTISKILLS_TEXT.pt).sort(), en = Object.keys(AGENTISKILLS_TEXT.en).sort()
    expect(en).toEqual(pt)
    for (const k of pt) expect(k.startsWith('agentiskills.')).toBe(true)
    for (const l of ['pt', 'en'] as const) for (const v of Object.values(AGENTISKILLS_TEXT[l])) expect(v.trim()).not.toBe('')
  })
  test('the community line is the approved one', () => {
    expect(skillText('pt', 'agentiskills.community')).toBe('Disponível no agentistics oficial')
  })
  test('the visible product name has one shared source, per language', () => {
    for (const lang of ['pt', 'en'] as const) {
      expect(AGENTISKILLS_TEXT[lang]['agentiskills.name']).toBe(AGENTISKILLS_PRODUCT_NAME[lang])
      expect(skillText(lang, 'agentiskills.tooltip')).toContain(AGENTISKILLS_PRODUCT_NAME[lang])
    }
  })
  test('counts are singular for exactly one, and never both at once', () => {
    expect(catalogCountText(1, true, 'pt')).toBe('1 habilidade')
    expect(catalogCountText(0, true, 'pt')).toBe('0 habilidades')
    expect(catalogCountText(3, true, 'pt')).toBe('3 habilidades')
    expect(catalogCountText(1, false, 'pt')).toBe('1 disponível')
    expect(catalogCountText(3, false, 'pt')).toBe('3 disponíveis')
    expect(catalogCountText(1, true, 'en')).toBe('1 skill')
    expect(catalogCountText(2, true, 'en')).toBe('2 skills')
  })
  test('sentences never use the product name as a common noun', () => {
    expect(skillText('pt', 'agentiskills.empty')).toStartWith('Nenhuma habilidade disponível')
    expect(skillText('pt', 'agentiskills.communityBody')).toContain('As habilidades vêm')
    for (const key of ['agentiskills.loading', 'agentiskills.empty', 'agentiskills.offline', 'agentiskills.communityBody', 'agentiskills.attached'] as const) {
      for (const lang of ['pt', 'en'] as const) expect(AGENTISKILLS_TEXT[lang][key]).not.toContain('{product}')
    }
  })
})

describe('popover wraps: the one-line rules are scoped to the grid', () => {
  test('no nowrap / clipping rule reaches the shared card body outside .ags-grid', async () => {
    const css = stripComments(await Bun.file(new URL('../components/chat/agentiskills.css', import.meta.url).pathname).text())
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selectors: m[1]!.split(',').map(x => x.trim()), body: m[2]! }))
    const clipping = rules.filter(r => /white-space:\s*nowrap|flex-wrap:\s*nowrap|overflow:\s*hidden|text-overflow/.test(r.body))
    const shared = clipping.flatMap(r => r.selectors).filter(x => /\.ags-(body|proofs|proof|can)\b/.test(x))
    expect(shared.length).toBeGreaterThan(0)
    expect(shared.filter(x => !x.startsWith('.ags-grid '))).toEqual([])
    // and the grid's proof ROW never clips, or the focus ring of a link is cut
    expect(rules.filter(r => r.selectors.includes('.ags-grid .ags-proofs') && /overflow/.test(r.body))).toEqual([])
  })
})

describe('picker rules (mockup v3)', () => {
  test('summary and add label', () => {
    expect(selectionSummary(0, 'pt')).toBe('Nenhuma selecionada')
    expect(selectionSummary(1, 'pt')).toBe('1 selecionada')
    expect(selectionSummary(2, 'pt')).toBe('2 selecionadas')
    expect(addLabel(0, 'pt')).toBe('Adicionar')
    expect(addLabel(2, 'pt')).toBe('Adicionar (2)')
  })
  test('add is off only with nothing picked and nothing attached', () => {
    expect(addDisabled(0, 0)).toBe(true)
    expect(addDisabled(0, 1)).toBe(false)
    expect(addDisabled(1, 0)).toBe(false)
  })
  test('toggle and stale chips', () => {
    expect(toggleDraft(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggleDraft(['a', 'b'], 'a')).toEqual(['b'])
    expect(keptChips(['x', 'site-builder'], [card('site-builder')])).toEqual(['site-builder'])
  })
})

describe('catalog parsing', () => {
  test('states', () => {
    expect(parseCatalog(null).state).toBe('offline')
    expect(parseCatalog({ state: 'community', packs: [] }).state).toBe('community')
    expect(parseCatalog({ state: 'ready', packs: [] }).state).toBe('empty')
    expect(parseCatalog({ state: 'ready', packs: [card('a1')] }).packs).toHaveLength(1)
    expect(parseCatalog({ state: 'weird' }).state).toBe('offline')
  })
})

describe('pack catalogue filters', () => {
  const packs: PackCard[] = [
    { ...card('site-builder'), title: 'Interface para café', oneLiner: 'Crie um site com identidade visual', category: 'site' },
    { ...card('video-local'), title: 'Vídeo de produto', oneLiner: 'Renderize um filme curto', category: 'video' },
    { ...card('character-3d'), title: 'Personagens 3D', oneLiner: 'Modele e ilumine personagens', category: 'image' },
    { ...card('future-pack'), title: 'Uma categoria nova', oneLiner: 'Prototipe algo diferente', category: 'Laboratório' },
  ]

  test('categories come from the catalogue and proof kinds provide the compatibility fallback', () => {
    expect(packCategoryOf({ category: '', proofs: [{ label: 'x', kind: 'image', url: '', thumb: '' }] })).toBe('image')
    expect(packCategories(packs)).toEqual(['site', 'video', 'image', 'Laboratório'])
    expect(packCategoryLabel('site', 'pt')).toBe('Interface')
    expect(packCategoryLabel('image', 'en')).toBe('3D modeling')
    expect(packCategoryLabel('Laboratório', 'pt')).toBe('Laboratório')
  })
  test('filters by category and accent-insensitive name, description and category as typed', () => {
    expect(filterPackCards(packs, '', 'video', 'pt').map(p => p.id)).toEqual(['video-local'])
    expect(filterPackCards(packs, 'cafe', '', 'pt').map(p => p.id)).toEqual(['site-builder'])
    expect(filterPackCards(packs, 'MODELAGEM', '', 'pt').map(p => p.id)).toEqual(['character-3d'])
    expect(filterPackCards(packs, 'LABORATORIO', '', 'en').map(p => p.id)).toEqual(['future-pack'])
  })
})

describe('suggestion placement', () => {
  const turns = [
    { role: 'user', at: '2026-11-28T12:00:00Z' },
    { role: 'assistant', at: '2026-11-28T12:00:05Z' },
    { role: 'user', at: '2026-11-28T12:05:00Z' },
    { role: 'assistant', at: '2026-11-28T12:05:04Z' },
  ]
  test('a card sits on the assistant turn that asked for it', () => {
    const m = placeSuggestions(turns, [{ packId: 'p1', reason: 'r', at: '2026-11-28T12:00:06Z', card: null }])
    expect([...m.keys()]).toEqual([1])
  })
  test('clock slack: a tool call a moment before its turn was written', () => {
    const m = placeSuggestions(turns, [{ packId: 'p1', reason: 'r', at: '2026-11-28T12:05:01Z', card: null }])
    expect([...m.keys()]).toEqual([3])
  })
  test('no time: the last assistant turn; no assistant: nowhere', () => {
    expect([...placeSuggestions(turns, [{ packId: 'p', reason: 'r', at: '', card: null }]).keys()]).toEqual([3])
    expect(placeSuggestions([{ role: 'user' }], [{ packId: 'p', reason: 'r', at: '', card: null }]).size).toBe(0)
  })
  test('the click is words plus structure', () => {
    expect(answerText('Sites 3D', true, 'pt')).toBe('Usar a habilidade «Sites 3D».')
    expect(answerText('Sites 3D', false, 'en')).toBe('Not now — go on without «Sites 3D».')
  })
  test('session payload parsing drops junk', () => {
    expect(parseSessionPacks({ suggestions: [{ packId: 'a' }, null, 3], active: [{ x: 1 }] })).toEqual({ suggestions: [{ packId: 'a' } as never], active: [] })
  })
})

describe('running pill', () => {
  test('in progress: stage n/m and lit dots', () => {
    const p = pillParts({ packId: 'site-builder', title: 'Sites 3D e animados', by: 'user', stage: 'Paleta e movimento', index: 3, of: 5, done: false }, 'pt')
    expect(p.status).toBe('em execução')
    expect(p.stage).toBe('Paleta e movimento (3/5)')
    expect(p.dots).toEqual(['on', 'on', 'cur', '', ''])
  })
  test('loaded, no stage yet (owner 29/11): "em execução" + elapsed time, and NO empty dashes — never "começando" forever', () => {
    const since = '2026-11-29T14:04:20.000Z', t0 = Date.parse(since)
    const p = pillParts({ packId: 'character-3d', title: 'Personagens e objetos 3D', by: 'user', of: 5, done: false, since }, 'pt', t0 + 12 * 60_000 + 59_000)
    expect(p.status).toBe('em execução')
    expect(p.stage).toBe('há 12 min')
    expect(p.dots).toEqual([])
    expect(pillParts({ packId: 'a1', title: 'T', by: 'agent', of: 5, done: false, since }, 'en', t0 + 20_000).stage).toBe('just now')
    expect(pillParts({ packId: 'a1', title: 'T', by: 'agent', of: 5, done: false, since }, 'pt', t0 + 65 * 60_000).stage).toBe('há 1 h 5 min')
    expect(pillParts({ packId: 'a1', title: 'T', by: 'agent', of: 5, done: false, since }, 'en', t0 + 3 * 60_000).stage).toBe('3 min ago')
    // no load time (an older engine): the status alone, still no dashes
    expect(pillParts({ packId: 'a1', title: 'T', by: 'agent', of: 5, done: false }, 'pt')).toMatchObject({ stage: '', dots: [] })
    // an index without a stage name is not a report
    expect(pillParts({ packId: 'a1', title: 'T', by: 'agent', index: 2, of: 5, done: false }, 'pt').dots).toEqual([])
    expect(elapsedLabel('garbage', t0, 'pt')).toBe('')
  })
  test('closed by the session ending with no stage ever reported: done, no fake full track', () => {
    expect(pillParts({ packId: 'a1', title: 'T', by: 'agent', of: 5, done: true }, 'pt')).toMatchObject({ status: 'concluída', stage: '', dots: [] })
    const part = pillParts({ packId: 'a1', title: 'T', by: 'agent', stage: 'Modelagem', index: 2, of: 5, done: true }, 'pt')
    expect(part.dots).toEqual(['on', 'on', '', '', ''])
  })
  test('done: calm check', () => {
    const p = pillParts({ packId: 'a1', title: 'T', by: 'agent', stage: 'Aprovado', index: 5, of: 5, done: true }, 'pt')
    expect(p.status).toBe('concluída')
    expect(p.stage).toBe('Aprovado ✓')
    expect(p.dots.every(d => d === 'on')).toBe(true)
  })
  test('who picked it', () => {
    expect(byLine('user', 'pt')).toBe('escolhida por você')
    expect(byLine('agent', 'pt')).toBe('escolhida pelo agente')
    expect(byLine('leader', 'en')).toBe('picked by the leader')
  })
})

describe('promptActRequest — packs ride as metadata, never as text', () => {
  test('the text is exactly what was typed; the ids go in `packs`', () => {
    const r = promptActRequest('s1', 'faz o site primeiro', { asTask: false }, ['site-builder', 'video-local'])
    expect(r).toEqual({ id: 's1', action: 'prompt', text: 'faz o site primeiro', asTask: false, packs: ['site-builder', 'video-local'] })
    expect(r.text).not.toContain('site-builder')
    expect(r.text).not.toContain('video-local')
  })
  test('no packs: no `packs` field at all', () => {
    const r = promptActRequest('s1', 'oi', {}, [])
    expect('packs' in r).toBe(false)
    expect(r.text).toBe('oi')
  })
  test('the ids are copied, not shared with the caller', () => {
    const ids = ['site-builder']
    const r = promptActRequest('s1', 'x', {}, ids)
    ids.push('video-local')
    expect(r.packs).toEqual(['site-builder'])
  })
})
