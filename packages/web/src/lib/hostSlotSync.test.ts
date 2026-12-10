import { afterEach, describe, expect, test } from 'bun:test'
import { HOST_SLOT_KEY } from './cloudSlotBoot'
import { forgetHostSlot, syncHostSlot, waitForHostSlot } from './hostSlotSync'
import { readEngineStatus } from '../hooks/useEngineSurfaces'
import { signOut } from './cloudStore'
import { invalidateEngineCaps } from './engineCapsBus'

const PATH = '/api/engine/x/host-ui/entry.js'
const store = (seed: Record<string, string> = {}) => {
  const data = new Map(Object.entries(seed))
  const writes: string[] = []
  return {
    data, writes,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { writes.push(`set ${k}`); data.set(k, v) },
    removeItem: (k: string) => { writes.push(`remove ${k}`); data.delete(k) },
  }
}
const announced = { hostSlot: { module: PATH } }

describe('syncHostSlot', () => {
  test('writes a new path once', () => {
    const s = store()
    expect(syncHostSlot(announced, s)).toBe('written')
    expect(s.data.get(HOST_SLOT_KEY)).toBe(PATH)
    expect(syncHostSlot(announced, s)).toBe('unchanged')
    expect(s.writes).toEqual([`set ${HOST_SLOT_KEY}`])
  })
  test('removes the key when nothing is announced, and a path that is not allowed counts as nothing', () => {
    for (const status of [{}, { hostSlot: null }, { hostSlot: { module: 'https://evil.example/x.js' } }]) {
      const s = store({ [HOST_SLOT_KEY]: PATH })
      expect(syncHostSlot(status, s)).toBe('removed')
      expect(s.data.has(HOST_SLOT_KEY)).toBe(false)
    }
  })
  test('does nothing with no key and no field, with no answer, or with a blocked storage', () => {
    const s = store()
    expect(syncHostSlot({}, s)).toBe('unchanged')
    expect(s.writes).toEqual([])
    const kept = store({ [HOST_SLOT_KEY]: PATH })
    for (const none of [null, undefined, 'x', []]) expect(syncHostSlot(none, kept)).toBe('unchanged')
    expect(kept.data.get(HOST_SLOT_KEY)).toBe(PATH)
    expect(syncHostSlot(announced, null)).toBe('unchanged')
    expect(syncHostSlot(announced, { getItem: () => { throw new Error('blocked') }, setItem() {}, removeItem() {} })).toBe('unchanged')
  })
  test('forgetHostSlot says whether there was one', () => {
    expect(forgetHostSlot(store())).toBe(false)
    const s = store({ [HOST_SLOT_KEY]: PATH })
    expect(forgetHostSlot(s)).toBe(true)
    expect(s.data.has(HOST_SLOT_KEY)).toBe(false)
  })
})

describe('waitForHostSlot', () => {
  test('asks until the module is announced, then stores it', async () => {
    const s = store()
    let asked = 0
    const ok = await waitForHostSlot({ storage: s, everyMs: 1, read: async () => (++asked < 3 ? {} : announced) })
    expect(ok).toBe(true)
    expect(asked).toBe(3)
    expect(s.data.get(HOST_SLOT_KEY)).toBe(PATH)
  })
  test('gives up after the tries and stops when cancelled', async () => {
    let asked = 0
    expect(await waitForHostSlot({ storage: store(), everyMs: 1, read: async () => { asked++; return {} } })).toBe(false)
    expect(asked).toBe(10)
    let stop = false
    asked = 0
    expect(await waitForHostSlot({ storage: store(), everyMs: 1, cancelled: () => stop, read: async () => { asked++; stop = true; return announced } })).toBe(false)
    expect(asked).toBe(1)
  })
})

describe('where the app reads and signs out', () => {
  const g = globalThis as unknown as { window?: unknown; fetch: unknown }
  const had = { hasWindow: 'window' in g, window: g.window, fetch: g.fetch }
  // Remove, never assign undefined: other files test `'window' in globalThis` before installing their own.
  afterEach(() => {
    if (had.hasWindow) g.window = had.window
    else delete g.window
    g.fetch = had.fetch
  })

  test('the shared engine read keeps the key, with one request', async () => {
    const s = store()
    g.window = { localStorage: s }
    invalidateEngineCaps() // the answer is shared with every other test file in the process
    let calls = 0
    g.fetch = async () => { calls++; return new Response(JSON.stringify(announced)) }
    await readEngineStatus()
    await readEngineStatus()
    expect(calls).toBe(1)
    expect(s.data.get(HOST_SLOT_KEY)).toBe(PATH)
  })

  const answer = (url: string) => new Response(url === '/api/cloud/status' ? '{}' : '{"ok":true}')

  test('sign-out with a stored module removes it and reloads', async () => {
    const s = store({ [HOST_SLOT_KEY]: PATH })
    let reloads = 0
    g.window = { localStorage: s, location: { reload: () => { reloads++ } } }
    g.fetch = async (url: string) => answer(url)
    expect(await signOut()).toBeNull()
    expect(s.data.has(HOST_SLOT_KEY)).toBe(false)
    expect(reloads).toBe(1)
  })

  test('sign-out with none stored, or a failed sign-out, does not reload', async () => {
    let reloads = 0
    const location = { reload: () => { reloads++ } }
    g.window = { localStorage: store(), location }
    g.fetch = async (url: string) => answer(url)
    await signOut()
    const s = store({ [HOST_SLOT_KEY]: PATH })
    g.window = { localStorage: s, location }
    g.fetch = async (url: string) => (url === '/api/cloud/logout' ? new Response('{"ok":false,"code":"x"}') : answer(url))
    expect(await signOut()).toBe('x')
    expect(s.data.get(HOST_SLOT_KEY)).toBe(PATH)
    expect(reloads).toBe(0)
  })
})
