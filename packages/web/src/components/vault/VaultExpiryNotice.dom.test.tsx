/**
 * The auto-lock warning in a real DOM (happy-dom): the page's watcher + the Nay card, against a fake
 * `/api/vault`. The owner's bug: with a 5-minute lock the warning showed right after unlocking.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { act } from 'react'

const MIN = 60_000
let autoLockInMs = 5 * MIN
const raised: string[] = []
let fetchBefore: typeof fetch

beforeAll(() => {
  GlobalRegistrator.register({ width: 1280, height: 800 })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // Reduced motion: the card's entrance animations are not under test.
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never
  // The card's stores open push streams; none of them is under test.
  Object.assign(globalThis, {
    EventSource: class { readyState = 0; addEventListener() {} removeEventListener() {} close() {} },
    WebSocket: class { readyState = 0; addEventListener() {} removeEventListener() {} send() {} close() {} },
  })
  fetchBefore = globalThis.fetch
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    if (String(path) === '/api/vault') return Response.json({ state: 'open', autoLockInMs, autoLockMinutes: 5, wrappers: [], gates: {} })
    if (String(path).startsWith('/api/notifications') && init?.method === 'POST') {
      const b = JSON.parse(String(init.body)) as { code?: string; title?: string }
      if (b.code === 'vault.autolock-soon') raised.push(b.title ?? '')
    }
    return Response.json([])
  }) as typeof fetch
})
afterAll(async () => {
  globalThis.fetch = fetchBefore
  await GlobalRegistrator.unregister()
  delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
})

const flush = async () => { await act(async () => { await new Promise(r => setTimeout(r, 10)) }) }

test('no warning right after opening with a 5-minute lock; it appears with 1 minute left and counts down', async () => {
  const { createRoot } = await import('react-dom/client')
  const { MemoryRouter } = await import('react-router-dom')
  const { VaultExpiryNotice } = await import('./VaultExpiryNotice')
  const { NayNotifyCard } = await import('../nay/NayNotifyCard')
  const { refreshVaultWatch } = await import('../../lib/vaultWatch')
  const { readNayAlerts, resetNayNotifyStore } = await import('../../lib/nayNotifyStore')
  resetNayNotifyStore()
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const poll = async (ms: number) => { autoLockInMs = ms; await act(async () => { await refreshVaultWatch() }); await flush() }
  const said = () => document.querySelector('[data-say]')?.textContent ?? null
  try {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <VaultExpiryNotice lang="pt" />
          <NayNotifyCard lang="pt" isMobile={false} rows={[]} finishedTasks={[]} act={(async () => ({ ok: true })) as never}
            fabStyle={'jelly' as never} onReply={() => {}} zIndex={10} />
        </MemoryRouter>,
      )
    })
    await flush()
    for (const ms of [5 * MIN, 4 * MIN, 2 * MIN, MIN + 5000]) {
      await poll(ms)
      expect(readNayAlerts()).toEqual([])
      expect(said()).toBeNull()
    }
    expect(raised).toEqual([])

    await poll(MIN)
    expect(readNayAlerts().map(a => a.kind)).toEqual(['vault-expiry'])
    expect(said()).toBe('Seu cofre tranca em 1 min. Manter aberto?')
    expect(raised).toEqual(['Seu cofre tranca em 1 min'])

    await poll(30_000)
    expect(said()).toBe('Seu cofre tranca em 30 s. Manter aberto?')
    // …and it ticks between two polls.
    await act(async () => { await new Promise(r => setTimeout(r, 2100)) })
    // Real clock: under load the tick may land late, so assert it counted down, not the exact second.
    const left = Number(/^Seu cofre tranca em (\d+) s\. Manter aberto\?$/.exec(said() ?? '')?.[1])
    expect(left >= 15 && left <= 28).toBe(true)
    expect(raised).toHaveLength(1)

    // Extended: the warning goes away.
    await poll(5 * MIN)
    expect(readNayAlerts()).toEqual([])
  } finally {
    await act(async () => root.unmount()); host.remove(); resetNayNotifyStore()
  }
}, 20_000)
