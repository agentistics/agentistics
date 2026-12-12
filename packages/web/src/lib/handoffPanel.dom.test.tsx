/**
 * A session with no leader has no handoff panel: the server answers an empty state (200 `{ absent: true }`), and the
 * store stops polling it instead of logging a 404 every five seconds.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act, createElement as h } from 'react'

const originalFetch = globalThis.fetch

beforeAll(() => {
  GlobalRegistrator.register({ width: 800, height: 600 })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(async () => { globalThis.fetch = originalFetch; await GlobalRegistrator.unregister() })

test('an absent panel (no leader) is not polled again and stays empty', async () => {
  const { createRoot } = await import('react-dom/client')
  const { useHandoffPanel } = await import('./handoffPanel')
  let calls = 0
  const intervals: Array<{ fn: () => void; cleared: boolean }> = []
  const realSet = globalThis.setInterval, realClear = globalThis.clearInterval
  globalThis.setInterval = ((fn: () => void, ms?: number) => { if (ms === 5_000) { const rec = { fn, cleared: false }; intervals.push(rec); return rec as unknown as ReturnType<typeof setInterval> } return realSet(fn, ms) }) as unknown as typeof setInterval
  globalThis.clearInterval = ((h: unknown) => { const rec = intervals.find(i => i === h); if (rec) rec.cleared = true; else realClear(h as ReturnType<typeof setInterval>) }) as unknown as typeof clearInterval
  globalThis.fetch = (async () => { calls++; return Response.json({ absent: true }) }) as unknown as typeof fetch
  let seen: unknown = 'unset'
  const Probe = () => { seen = useHandoffPanel('no-leader-session').panel; return null }
  const el = document.createElement('div')
  const root = createRoot(el)
  await act(async () => { root.render(h(Probe)) })
  await act(async () => { await new Promise(r => setTimeout(r, 20)) })
  expect(calls).toBe(1)
  expect(seen).toBeNull()
  // The poll interval is 5 s: capture it and fire it; an absent panel must have cleared the timer.
  expect(intervals.filter(i => !i.cleared).length).toBe(0)
  expect(intervals.length).toBe(1) // it WAS armed (5 s) and then cleared: a live timer would poll again
  await act(async () => { root.unmount() })
  globalThis.setInterval = realSet; globalThis.clearInterval = realClear
})
