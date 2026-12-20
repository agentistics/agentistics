import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'
import type { QueueReply, QueueRecent } from './queueModel'

let createRoot: typeof import('react-dom/client').createRoot
let TaskQueueTab: typeof import('./TaskQueueTab').TaskQueueTab
let originalActEnvironment: boolean | undefined

beforeAll(async () => {
  originalActEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  GlobalRegistrator.register({ width: 1280, height: 900 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  createRoot = (await import('react-dom/client')).createRoot
  TaskQueueTab = (await import('./TaskQueueTab')).TaskQueueTab
})

afterAll(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originalActEnvironment
  await GlobalRegistrator.unregister()
})

const recent = (actor: string): QueueRecent => ({
  subtaskId: 's-1234567890', taskId: 't-1234567890', title: 'Peça', phase: 'executando',
  at: '2026-12-20T09:00:00Z', actor, auto: false, sessionId: null,
})

async function render(actor: string, lang: 'pt' | 'en'): Promise<string> {
  const queue: QueueReply = { generatedAt: '2026-12-20T09:00:00Z', autonomous: false, total: 0, items: [], recent: [recent(actor)] }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(
      <TaskQueueTab
        taskId="t-1234567890" detail={{} as never} lang={lang} reload={() => {}} onOpenNotes={() => {}}
        queueState={{ queue, error: null, reload: async () => {} }}
      />,
    )
  })
  const text = host.querySelector('[data-queue-recent]')?.textContent ?? ''
  await act(async () => { root.unmount() })
  host.remove()
  return text
}

describe('the Queue tab "recent" rows name their actor', () => {
  test('"you" reads Você / You, never the raw word', async () => {
    expect(await render('you', 'pt')).toContain('por Você')
    expect(await render('you', 'en')).toContain('by You')
    expect(await render('you', 'pt')).not.toContain('por you')
  })
  test('a session reference reads Sessão / Session', async () => {
    expect(await render('session:abc', 'pt')).toContain('por Sessão')
    expect(await render('a35234b5-1111-2222', 'en')).toContain('by Session')
  })
  test('a plain name stays', async () => {
    expect(await render('Maria', 'pt')).toContain('por Maria')
  })
})
