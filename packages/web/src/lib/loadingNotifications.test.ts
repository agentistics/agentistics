import { describe, expect, test } from 'bun:test'
import { journalLoadingNotification, startupLoadingNotification } from './loadingNotifications'

describe('loading notification mapping', () => {
  test('maps startup progress in both languages', () => {
    const state = { partial: true, partialReason: 'quick' as const, projects: 0.42 }
    expect(startupLoadingNotification(state, 'en')?.message).toContain('42%')
    expect(startupLoadingNotification(state, 'pt')?.message).toContain('carregando')
  })

  test('keeps one stable identity while progress changes', () => {
    const a = journalLoadingNotification({ state: 'running', written: 1, harness: 'codex', done: 1, total: 2 }, 'en')!
    const b = journalLoadingNotification({ state: 'running', written: 2, harness: 'codex', done: 2, total: 2 }, 'en')!
    expect(a.meta.notificationKey).toBe('loading.journal')
    expect(b.meta.notificationKey).toBe(a.meta.notificationKey)
    expect(b.message).not.toBe(a.message)
  })

  test('maps completion and failure action state', () => {
    expect(journalLoadingNotification({ state: 'done', written: 2, harness: null, done: null, total: null }, 'pt')?.type).toBe('success')
    expect(journalLoadingNotification({ state: 'failed', written: 2, harness: null, done: null, total: null }, 'en')?.meta.state).toBe('failed')
  })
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
