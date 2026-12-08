/**
 * cloudSlotBoot — the ONE place the app may wait for an optional host slot (`cloudSlot.ts`) before
 * its first render.
 *
 * NO FLAG, NO WAIT. Only when a host module path is stored under `HOST_SLOT_KEY` (written by the
 * host module itself when a person signs in, removed when they sign out) does `main.tsx` `import()`
 * it before mounting — and never for longer than `HOST_SLOT_CAP_MS`. With nothing stored there is no
 * `import()`, no request and no await: `main.tsx` mounts synchronously, exactly as before.
 *
 * WHY THE FLAG HOLDS THE PATH: reading it costs no request. The path must pass the engine-surface
 * rule (`surfaceModulePathOk`: same origin, under `/api/engine/x/`, no dot-segments, `.js`), so a
 * value planted in storage cannot point `import()` anywhere else. The host should store a STABLE
 * path (an entry that re-exports its hashed module), because a stale one only costs that boot's slot.
 *
 * THE CONTRACT is the global `__agxCloudSlot`: importing the module sets it, and the boot adopts it
 * (`fillCloudSlot`). A module that does not arrive within the cap is ignored for this page's life —
 * the app mounts without it and picks it up on the next reload; the slot is sealed at mount.
 */
import { fillCloudSlot, sealCloudSlot } from './cloudSlot'
import { surfaceModulePathOk } from './engineSurfaces'

export const HOST_SLOT_KEY = 'agentistics.hostSlot'
export const HOST_SLOT_CAP_MS = 1500

/** PURE. The stored host module path, or `null` (nothing stored, unreadable storage, or an unacceptable path). */
export function hostSlotModule(storage: Pick<Storage, 'getItem'> | null | undefined): string | null {
  let raw: string | null = null
  try { raw = storage?.getItem(HOST_SLOT_KEY) ?? null } catch { return null }
  return surfaceModulePathOk(raw) ? raw : null
}

export type HostSlotOutcome = 'filled' | 'timeout' | 'failed'

export interface HostSlotDeps {
  importModule?: (path: string) => Promise<unknown>
  readGlobal?: () => unknown
  fill?: (raw: unknown) => boolean
  capMs?: number
}

/**
 * Import `path`, then adopt the global it set — or give up at the cap. NEVER rejects: whatever
 * happens, the caller mounts.
 */
export function awaitHostSlot(path: string, deps: HostSlotDeps = {}): Promise<HostSlotOutcome> {
  const importModule = deps.importModule ?? ((p: string) => import(/* @vite-ignore */ p))
  const readGlobal = deps.readGlobal ?? (() => globalThis.__agxCloudSlot)
  const fill = deps.fill ?? fillCloudSlot
  const capMs = deps.capMs ?? HOST_SLOT_CAP_MS
  return new Promise(resolve => {
    let done = false
    const finish = (o: HostSlotOutcome) => { if (!done) { done = true; clearTimeout(timer); resolve(o) } }
    const timer = setTimeout(() => finish('timeout'), capMs)
    let loading: Promise<unknown>
    try { loading = importModule(path) } catch { finish('failed'); return }
    loading.then(
      () => { if (done) return; const g = readGlobal(); finish(g && fill(g) ? 'filled' : 'failed') },
      () => finish('failed'),
    )
  })
}

/** What `main.tsx` calls: mount now when nothing is stored, otherwise after the slot or the cap. */
export function bootWithHostSlot(mount: () => void, storage: Pick<Storage, 'getItem'> | null | undefined, deps?: HostSlotDeps): Promise<HostSlotOutcome> | null {
  const path = hostSlotModule(storage)
  const go = () => { sealCloudSlot(); mount() }
  if (!path) { go(); return null }
  return awaitHostSlot(path, deps).then(o => { go(); return o })
}
