/**
 * `useFleet().act` when the act request fails: a prompt carrying a message ID is returned as
 * `queued` (durable, settled by the retry under the same ID) and the chat is never consulted —
 * an old, identical text there must not confirm a NEW message.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement } from 'react'

let createRoot: typeof import('react-dom/client').createRoot
let useFleet: typeof import('./fleet').useFleet
const originalFetch = globalThis.fetch
const urls: string[] = []

beforeAll(async () => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url))
    if (String(url).includes('/api/fleet/act')) throw new TypeError('network down')
    if (String(url).includes('/api/fleet/chat')) return Response.json({ turns: [{ role: 'user', text: 'same words' }], pending: [] })
    return new Response('{}', { status: 500 })
  }) as typeof fetch
  createRoot = (await import('react-dom/client')).createRoot
  useFleet = (await import('./fleet')).useFleet
})
afterAll(async () => { globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })

test('a failed act returns queued without consulting the chat for an older identical text', async () => {
  let act_: ReturnType<typeof useFleet>['act'] | null = null
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  function Probe() { act_ = useFleet('en', false).act; return null }
  await act(async () => root.render(createElement(Probe)))
  try {
    const out = await act_!({ id: 'row', action: 'prompt', text: 'same words', messageId: 'm-new' })
    expect(out).toMatchObject({ ok: false, delivery: 'queued', messageId: 'm-new' })
    expect(urls.some(u => u.includes('/api/fleet/chat'))).toBe(false)
  } finally { await act(async () => root.unmount()); host.remove() }
})
