import { describe, expect, test } from 'bun:test'
import type { HarnessChatStatus } from '../hooks/useChatHarnesses'
import { assistantHeader, assistantMenu, assistantMeta, assistantState, assistantSummary, foldLabel, pendingUpdates, splitAssistants } from './assistantRows'

const h = (id: string, over: Partial<HarnessChatStatus> = {}): HarnessChatStatus =>
  ({ id, label: id, installed: true, authReady: true, ready: true, authKnown: true, canInstall: true, installKind: 'script', models: [], defaultModel: '', setup: {}, ...over })

describe('assistantState', () => {
  test('every state, in the order the row reads them', () => {
    expect(assistantState(h('a'))).toBe('ok')
    expect(assistantState(h('a', { updateAvailable: true }))).toBe('update')
    expect(assistantState(h('a', { authReady: false, ready: false }))).toBe('signin')
    expect(assistantState(h('a', { authReady: false, ready: false, authKnown: false }))).toBe('ok')
    expect(assistantState(h('a', { installed: false }))).toBe('missing')
    expect(assistantState(h('a', { installed: false, canInstall: false, installKind: 'link' }))).toBe('link')
    expect(assistantState(h('a', { installed: false, installUnverified: true }))).toBe('unverified')
  })
})

describe('header and fold', () => {
  const cat = [h('a'), h('b', { updateAvailable: true }), h('c', { authReady: false, ready: false }), h('d', { installed: false }), h('e', { installed: false })]
  test('counts, a zero is not said', () => {
    expect(assistantSummary(cat)).toEqual({ total: 5, installed: 3, updates: 1, needSignIn: 1 })
    expect(assistantHeader(assistantSummary(cat), 'pt')).toBe('3 de 5 instalados · 1 atualização · 1 precisa entrar')
    expect(assistantHeader(assistantSummary([h('a')]), 'en')).toBe('1 of 1 installed')
    expect(assistantHeader({ total: 9, installed: 4, updates: 2, needSignIn: 2 }, 'pt')).toBe('4 de 9 instalados · 2 atualizações · 2 precisam entrar')
  })
  test('open list holds the installed and the unverified; the rest folds', () => {
    const s = splitAssistants([...cat, h('f', { installed: false, installUnverified: true })])
    expect(s.open.map(x => x.id)).toEqual(['a', 'b', 'c', 'f'])
    expect(s.folded.map(x => x.id)).toEqual(['d', 'e'])
    expect(foldLabel(2, false, 'pt')).toBe('Mostrar 2 não instalados')
    expect(foldLabel(1, true, 'pt')).toBe('Ocultar 1 não instalado')
    expect(foldLabel(3, false, 'en')).toBe('Show 3 not installed')
  })
  test('pendingUpdates', () => { expect(pendingUpdates(cat).map(x => x.id)).toEqual(['b']) })
})

describe('menu and meta', () => {
  test('menu: models only with models, sign-in unless it is already the primary, uninstall only where we can', () => {
    expect(assistantMenu(h('a', { models: [{ id: 'm', label: 'M' }] }))).toEqual(['models', 'sign-in', 'uninstall'])
    expect(assistantMenu(h('a', { authReady: false, ready: false }))).toEqual(['uninstall'])
    expect(assistantMenu(h('a', { canInstall: false }))).toEqual(['sign-in'])
    expect(assistantMenu(h('a', { installed: false }))).toEqual([])
    expect(assistantMenu(h('a', { installUnverified: true }))).toEqual([])
  })
  test('meta: "N contas · modelos e padrão no menu" — accounts counted, never a model id', () => {
    const withModels = h('a', { models: [{ id: 'claude-opus-5', label: 'Opus' }], defaultModel: 'claude-opus-5' })
    expect(assistantMeta(withModels, 'pt', 2)).toBe('2 contas · modelos e padrão no menu')
    expect(assistantMeta(withModels, 'pt', 1)).toBe('1 conta · modelos e padrão no menu')
    expect(assistantMeta(withModels, 'en', 2)).toBe('2 accounts · models and default in the menu')
    expect(assistantMeta(withModels, 'pt')).toBe('modelos e padrão no menu') // count unknown or zero: only where the models are
    expect(assistantMeta(withModels, 'pt', 0)).toBe('modelos e padrão no menu')
    expect(assistantMeta(withModels, 'pt', 2)).not.toContain('claude-opus-5')
    expect(assistantMeta(h('a'), 'pt')).toBe('')
    expect(assistantMeta(h('a', { updateAvailable: true }), 'en')).toContain('new version')
  })
})
