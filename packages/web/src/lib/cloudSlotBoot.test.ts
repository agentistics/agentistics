import { afterEach, describe, expect, test } from 'bun:test'
import { HOST_SLOT_CAP_MS, HOST_SLOT_KEY, awaitHostSlot, bootWithHostSlot, hostSlotModule } from './cloudSlotBoot'
import { cloudSlot, fillCloudSlot, resetCloudSlotForTests } from './cloudSlot'

afterEach(() => resetCloudSlotForTests())

const store = (v: string | null) => ({ getItem: (k: string) => (k === HOST_SLOT_KEY ? v : null) })
const PATH = '/api/engine/x/host-ui/entry.js'

describe('hostSlotModule', () => {
  test('only a same-origin engine module path counts', () => {
    expect(hostSlotModule(null)).toBeNull()
    expect(hostSlotModule(store(null))).toBeNull()
    expect(hostSlotModule(store(PATH))).toBe(PATH)
    for (const bad of ['1', 'https://evil.example/x.js', '/api/engine/x/../x.js', '/api/engine/x/a.css', '//evil/x.js', '/assets/x.js']) {
      expect(hostSlotModule(store(bad))).toBeNull()
    }
    expect(hostSlotModule({ getItem: () => { throw new Error('blocked') } })).toBeNull()
  })
})

describe('boot', () => {
  test('no flag: mounts synchronously, never imports', () => {
    let mounted = false
    let imported = 0
    const out = bootWithHostSlot(() => { mounted = true }, store(null), { importModule: async () => { imported++ } })
    expect(out).toBeNull()
    expect(mounted).toBe(true)
    expect(imported).toBe(0)
    // Sealed at mount: a slot arriving later changes nothing.
    expect(fillCloudSlot({ basename: '/app' })).toBe(false)
  })

  test('flag + module resolves: the slot is filled BEFORE mount', async () => {
    let seenAtMount: string | undefined = 'unset'
    let asked = ''
    const g = { basename: '/app' }
    const out = await bootWithHostSlot(() => { seenAtMount = cloudSlot.basename }, store(PATH), {
      importModule: async p => { asked = p },
      readGlobal: () => g,
    })
    expect(asked).toBe(PATH)
    expect(out).toBe('filled')
    expect(seenAtMount).toBe('/app')
  })

  test('flag + module hangs: mounts at the cap without the slot, and a late arrival is ignored', async () => {
    let release!: () => void
    const hang = new Promise<void>(r => { release = r })
    let mountedAt = 0
    const t0 = Date.now()
    const out = await bootWithHostSlot(() => { mountedAt = Date.now() }, store(PATH), {
      importModule: () => hang, readGlobal: () => ({ basename: '/late' }), capMs: 120,
    })
    expect(out).toBe('timeout')
    expect(mountedAt - t0).toBeGreaterThanOrEqual(100)
    expect(mountedAt - t0).toBeLessThan(1000)
    expect(cloudSlot.basename).toBeUndefined()
    release()
    await new Promise(r => setTimeout(r, 10))
    expect(cloudSlot.basename).toBeUndefined()
  })

  test('the real cap is 1.5 s', () => {
    expect(HOST_SLOT_CAP_MS).toBe(1500)
  })

  test('a failing import or a module that sets nothing mounts without the slot, at once', async () => {
    expect(await awaitHostSlot(PATH, { importModule: () => Promise.reject(new Error('404')), capMs: 5000 })).toBe('failed')
    expect(await awaitHostSlot(PATH, { importModule: () => { throw new Error('sync') }, capMs: 5000 })).toBe('failed')
    expect(await awaitHostSlot(PATH, { importModule: async () => {}, readGlobal: () => undefined, capMs: 5000 })).toBe('failed')
    expect(cloudSlot.basename).toBeUndefined()
  })
})
