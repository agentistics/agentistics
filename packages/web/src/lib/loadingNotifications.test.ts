import { describe, expect, test } from 'bun:test'
import { journalLoadingNotification, startupLoadingNotification, loadingDoneNotification, type LoadingNotification } from './loadingNotifications'
import { resolveNotification, type AppNotification } from './notifications'

const stored = (n: LoadingNotification): AppNotification => JSON.parse(JSON.stringify({ id: 'x', ts: 0, read: false, ...n }))

describe('loading notification mapping', () => {
  test('maps startup progress in both languages', () => {
    const state = { partial: true, partialReason: 'quick' as const, projects: 0.42 }
    const n = stored(startupLoadingNotification(state)!)
    expect(resolveNotification(n, 'en').message).toContain('42%')
    expect(resolveNotification(n, 'pt').message).toContain('carregando')
  })

  test('keeps one stable identity while progress changes', () => {
    const a = journalLoadingNotification({ state: 'running', written: 1, harness: 'codex', done: 1, total: 2 })!
    const b = journalLoadingNotification({ state: 'running', written: 2, harness: 'codex', done: 2, total: 2 })!
    expect(a.meta.notificationKey).toBe('loading.journal')
    expect(b.meta.notificationKey).toBe(a.meta.notificationKey)
    expect(resolveNotification(stored(b), 'en').message).not.toBe(resolveNotification(stored(a), 'en').message)
  })

  test('maps completion and failure action state', () => {
    expect(journalLoadingNotification({ state: 'done', written: 2, harness: null, done: null, total: null })?.code).toBe('loading.journal.done')
    expect(journalLoadingNotification({ state: 'failed', written: 2, harness: null, done: null, total: null })?.meta.state).toBe('failed')
  })
})

test('running replaces a previous done code under the same identity, even without the POST handler', () => {
  const running = [
    startupLoadingNotification({ partial: true, projects: 0.42 })!,
    journalLoadingNotification({ state: 'running', written: 1234, harness: 'codex', done: 1, total: 2 })!,
  ]
  for (const [index, kind] of (['startup', 'journal'] as const).entries()) {
    const next = running[index]!
    const done = stored(loadingDoneNotification(kind))
    expect(next.code).toBe(`loading.${kind}.running`)
    expect(next.meta.notificationKey).toBe(done.meta?.notificationKey)
    expect('title' in next || 'message' in next).toBe(false)
    // The store's spread merge must replace the old code explicitly, with no undefined clearing.
    const reemitted = { ...done, ...stored(next) }
    for (const lang of ['pt', 'en'] as const) {
      const display = resolveNotification(reemitted, lang)
      expect(display.title).toBe(kind === 'startup'
        ? (lang === 'pt' ? 'Carregamento em andamento' : 'Loading in progress')
        : (lang === 'pt' ? 'Importação do histórico' : 'History import'))
      expect(display.title).not.toBe(resolveNotification(done, lang).title)
      expect(display.message).not.toBe(resolveNotification(done, lang).message)
      expect(display.message).not.toMatch(/concluíd|complete|imported/)
      expect(display.message).toContain(kind === 'startup' ? '42%' : (lang === 'pt' ? '1.234' : '1,234'))
    }
  }
})

test('startup snapshot and deferred repository wording follows the display language', () => {
  const snapshot = stored(startupLoadingNotification({ partial: true, partialReason: 'snapshot', projects: 0.42 })!)
  expect(resolveNotification(snapshot, 'pt').message).toBe('Mostrando os dados da última vez — atualizando — 42%…')
  expect(resolveNotification(snapshot, 'en').message).toBe('Showing your data from last time — refreshing — 42%…')
  for (const count of [1, 2]) {
    const n = stored(startupLoadingNotification({ partial: false, deferredRepos: count })!)
    expect(resolveNotification(n, 'pt').message).toContain(count === 1 ? '1 repositório está' : '2 repositórios estão')
    expect(resolveNotification(n, 'en').message).toContain(count === 1 ? '1 repository is' : '2 repositories are')
  }
  expect(startupLoadingNotification({ partial: false })).toBeNull()
  expect(journalLoadingNotification(null)).toBeNull()
})

test('journal state and numeric progress remain readable after a language change', () => {
  const expected = {
    pending: ['será atualizado em segundo plano', 'will be updated in the background'],
    running: ['Atualizando o histórico', 'Updating this machine'],
    paused: ['Importação do histórico pausada', 'History import paused'],
    interrupted: ['Importação do histórico interrompida', 'History import interrupted'],
    failed: ['A importação do histórico falhou.', 'The history import failed.'],
  }
  for (const state of ['pending', 'running', 'paused', 'interrupted', 'failed'] as const) {
    const n = stored(journalLoadingNotification({ state, written: 1234, harness: 'codex', done: 1, total: 2 })!)
    expect(resolveNotification(n, 'pt').message).toContain(expected[state][0]!)
    expect(resolveNotification(n, 'en').message).toContain(expected[state][1]!)
    if (state === 'running' || state === 'paused' || state === 'interrupted') {
      expect(resolveNotification(n, 'pt').message).toContain('codex 1/2 · 1.234')
      expect(resolveNotification(n, 'en').message).toContain('codex 1/2 · 1,234')
    }
  }
})

test('the finished notice stores a code and reads in the language asked at display time', async () => {
  const { loadingDoneNotification } = await import('./loadingNotifications')
  const { resolveNotification } = await import('./notifications')
  for (const kind of ['startup', 'journal'] as const) {
    const n = loadingDoneNotification(kind)
    expect('title' in n || 'message' in n).toBe(false)
    const stored = { id: 'x', ts: 0, read: false, ...n } as Parameters<typeof resolveNotification>[0]
    const pt = resolveNotification(stored, 'pt')
    const en = resolveNotification(stored, 'en')
    expect(pt.title).not.toBe(en.title)
    expect(pt.message).not.toContain('The ')
  }
  expect(resolveNotification({ id: 'x', ts: 0, read: false, ...loadingDoneNotification('startup') } as never, 'pt').message).toBe('Os dados estão atualizados.')
})
