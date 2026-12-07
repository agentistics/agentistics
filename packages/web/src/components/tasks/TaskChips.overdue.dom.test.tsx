import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'

// OVERDUE.REACAO: the due-date pill asks why before moving a late date, and sends the answer with the write.
let root: Root | undefined
let createRoot: typeof import('react-dom/client').createRoot
let Chips: typeof import('./TaskChips').TaskChips
const posts: Array<{ url: string; body: Record<string, unknown> }> = []
let realFetch: typeof fetch

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 900, url: 'http://localhost/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // The board's push stream: silent here, nothing in this test depends on it.
  class SilentStream { readyState = 0; addEventListener() {} removeEventListener() {} close() {} }
  for (const key of ['EventSource', 'WebSocket'] as const) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key)
    restore.push(() => { if (before) Object.defineProperty(globalThis, key, before); else delete (globalThis as Record<string, unknown>)[key] })
    Object.defineProperty(globalThis, key, { value: SilentStream, configurable: true, writable: true })
  }
  realFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: unknown }) => {
    if (init?.method === 'POST') posts.push({ url: String(input), body: JSON.parse(String(init.body)) as Record<string, unknown> })
    return new Response(JSON.stringify({ ok: true, rows: [], types: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  Chips = (await import('./TaskChips')).TaskChips
})
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ''; posts.length = 0 })
const restore: Array<() => void> = []
afterAll(async () => { globalThis.fetch = realFetch; for (const undo of restore) undo(); await GlobalRegistrator.unregister() })

async function pickDay(dueDate: string, day: string, answer: string | null) {
  const asked: string[] = []
  window.prompt = (q?: string) => { asked.push(String(q)); return answer }
  const host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const detail = { task: { id: 't1', title: 'T', status: 'in_progress', dueDate, createdAt: '2020-01-01', updatedAt: '2020-01-01' } }
  await act(async () => root!.render(createElement(Chips, { id: 't1', detail: detail as never, lang: 'en', statuses: null, reload: () => {} })))
  const click = async (selector: string) => {
    const el = document.querySelector<HTMLButtonElement>(selector)
    expect(el).not.toBeNull()
    await act(async () => { el!.click(); await Bun.sleep(20) })
  }
  await click('button[aria-label="Due"]')
  await click(`button[aria-label="${day}"]`)
  return { asked, writes: posts.filter(p => p.url.includes('/api/tasks/t1')).map(p => p.body) }
}

test('a late date: it asks why and sends the reason with the new day', async () => {
  const { asked, writes } = await pickDay('2020-01-10', '2020-01-20', '  waiting on the vendor ')
  expect(asked).toHaveLength(1)
  expect(writes).toEqual([{ dueDate: '2020-01-20', reason: 'waiting on the vendor' }])
})

test('a late date with no answer writes nothing', async () => {
  const { asked, writes } = await pickDay('2020-01-10', '2020-01-20', null)
  expect(asked).toHaveLength(1)
  expect(writes).toEqual([])
})

test('a date that has not passed moves without a question', async () => {
  const { asked, writes } = await pickDay('2099-01-10', '2099-01-20', null)
  expect(asked).toEqual([])
  expect(writes).toEqual([{ dueDate: '2099-01-20' }])
})
