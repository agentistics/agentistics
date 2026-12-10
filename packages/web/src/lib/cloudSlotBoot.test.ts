import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { HOST_SLOT_CAP_MS, HOST_SLOT_KEY, awaitHostSlot, bootWithHostSlot, hostSlotModule } from './cloudSlotBoot'
import { cloudSlot, fillCloudSlot, resetCloudSlotForTests } from './cloudSlot'
import { surfaceLoader } from './engineSurfaces'

afterEach(() => resetCloudSlotForTests())

const store = (v: string | null) => ({ getItem: (k: string) => (k === HOST_SLOT_KEY ? v : null) })
const PATH = '/api/engine/x/host-ui/entry.js'
/** The app's real path rule with a fake `import()`. */
const loader = (load: (path: string) => Promise<unknown>) => ({ pathOk: surfaceLoader.pathOk, load })
const BAD = ['1', 'https://evil.example/x.js', '/api/engine/x/../x.js', '/api/engine/x/a.css', '//evil/x.js', '/assets/x.js']

describe('hostSlotModule', () => {
  test('only a same-origin engine module path counts', () => {
    const ok = surfaceLoader.pathOk
    expect(hostSlotModule(null, ok)).toBeNull()
    expect(hostSlotModule(store(null), ok)).toBeNull()
    expect(hostSlotModule(store(PATH), ok)).toBe(PATH)
    for (const bad of BAD) expect(hostSlotModule(store(bad), ok)).toBeNull()
    expect(hostSlotModule({ getItem: () => { throw new Error('blocked') } }, ok)).toBeNull()
  })
})

describe('boot', () => {
  test('no flag: mounts synchronously, never imports', () => {
    let mounted = false
    let imported = 0
    const out = bootWithHostSlot(() => { mounted = true }, store(null), { loader: loader(async () => { imported++ }) })
    expect(out).toBeNull()
    expect(mounted).toBe(true)
    expect(imported).toBe(0)
    // Sealed at mount: a slot arriving later changes nothing.
    expect(fillCloudSlot({ basename: '/app' })).toBe(false)
  })

  test('a planted path outside /api/engine/x/: no import, mounts at once', () => {
    for (const bad of BAD) {
      let mounted = false
      let imported = 0
      const out = bootWithHostSlot(() => { mounted = true }, store(bad), { loader: loader(async () => { imported++ }) })
      expect(out).toBeNull()
      expect(mounted).toBe(true)
      expect(imported).toBe(0)
    }
  })

  test('flag + module resolves: the slot is filled BEFORE mount', async () => {
    let seenAtMount: string | null | undefined = 'unset'
    let asked = ''
    // A stored module is filtered (`localHostSlot`): the sentence it may re-word, never a basename.
    const g = { basename: '/app', copy: () => 'host words' }
    const out = await bootWithHostSlot(() => { seenAtMount = cloudSlot.copy?.('footer.history', 'en') }, store(PATH), {
      loader: loader(async p => { asked = p }),
      readGlobal: () => g,
    })
    expect(asked).toBe(PATH)
    expect(out).toBe('filled')
    expect(seenAtMount).toBe('host words')
    expect(cloudSlot.basename).toBeUndefined()
  })

  test('flag + module hangs: mounts at the cap without the slot, and a late arrival is ignored', async () => {
    let release!: () => void
    const hang = new Promise<void>(r => { release = r })
    let mountedAt = 0
    const t0 = Date.now()
    const out = await bootWithHostSlot(() => { mountedAt = Date.now() }, store(PATH), {
      loader: loader(() => hang), readGlobal: () => ({ basename: '/late' }), capMs: 120,
    })
    expect(out).toBe('timeout')
    expect(mountedAt - t0).toBeGreaterThanOrEqual(100)
    expect(mountedAt - t0).toBeLessThan(1000)
    expect(cloudSlot.basename).toBeUndefined()
    release()
    await new Promise(r => setTimeout(r, 10))
    expect(cloudSlot.basename).toBeUndefined()
  })

  test('with no capMs given, the timer armed is 1.5 s', async () => {
    expect(HOST_SLOT_CAP_MS).toBe(1500)
    const timers = spyOn(globalThis, 'setTimeout')
    try {
      const out = awaitHostSlot(PATH, { loader: loader(async () => {}), readGlobal: () => undefined })
      expect(timers.mock.calls.map(c => c[1])).toEqual([1500])
      await out
    } finally {
      timers.mockRestore()
    }
  })

  test('a failing import or a module that sets nothing mounts without the slot, at once', async () => {
    expect(await awaitHostSlot(PATH, { loader: loader(() => Promise.reject(new Error('404'))), capMs: 5000 })).toBe('failed')
    expect(await awaitHostSlot(PATH, { loader: loader(() => { throw new Error('sync') }), capMs: 5000 })).toBe('failed')
    expect(await awaitHostSlot(PATH, { loader: loader(async () => {}), readGlobal: () => undefined, capMs: 5000 })).toBe('failed')
    expect(cloudSlot.basename).toBeUndefined()
  })
})
