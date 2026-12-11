/**
 * cloudSlotBoot — the ONE place the app may wait for an optional host slot (`cloudSlot.ts`) before
 * its first render.
 *
 * NO FLAG, NO WAIT. Only when a host module path is stored under `HOST_SLOT_KEY` (kept by
 * `hostSlotSync.ts` from what `/api/engine` announces, removed on sign-out) does `main.tsx` `import()`
 * it before mounting — and never for longer than `HOST_SLOT_CAP_MS`. With nothing stored there is no
 * `import()`, no request and no await: `main.tsx` mounts synchronously, exactly as before.
 *
 * WHY THE FLAG HOLDS THE PATH: reading it costs no request. The path must pass the engine-surface
 * rule (`surfaceModulePathOk`: same origin, under `/api/engine/x/`, no dot-segments, `.js`), so a
 * value planted in storage cannot point `import()` anywhere else. The host should store a STABLE
 * path (an entry that re-exports its hashed module), because a stale one only costs that boot's slot.
 *
 * THE LOADER IS HANDED IN (`surfaceLoader` of `lib/engineSurfaces.ts`, by `main.tsx`): the rule and
 * the one computed `import()` stay there, and this module imports nothing that can load code.
 *
 * THE CONTRACT is the global `__agxCloudSlot`: importing the module sets it, and the boot adopts it
 * (`fillCloudSlot`), through `localHostSlot` (`cloudSlotIslands.tsx`): islands, and only what such a
 * module may add. A module that does not arrive within the cap is ignored for this page's life —
 * the app mounts without it and picks it up on the next reload; the slot is sealed at mount.
 */
import { fillCloudSlot, sealCloudSlot } from './cloudSlot'
import { localHostSlot } from './cloudSlotIslands'
import { HOST_SLOT_KEY } from './hostSlotSync'

export { HOST_SLOT_KEY }
export const HOST_SLOT_CAP_MS = 1500

export interface HostModuleLoader {
  pathOk: (path: unknown) => path is string
  load: (path: string) => Promise<unknown>
}

/** PURE. The stored host module path, or `null` (nothing stored, unreadable storage, or an unacceptable path). */
export function hostSlotModule(storage: Pick<Storage, 'getItem'> | null | undefined, pathOk: HostModuleLoader['pathOk']): string | null {
  let raw: string | null = null
  try { raw = storage?.getItem(HOST_SLOT_KEY) ?? null } catch { return null }
  return pathOk(raw) ? raw : null
}

export type HostSlotOutcome = 'filled' | 'timeout' | 'failed'

export interface HostSlotDeps {
  loader: HostModuleLoader
  readGlobal?: () => unknown
  fill?: (raw: unknown) => boolean
  capMs?: number
}

/**
 * Import `path`, then adopt the global it set — or give up at the cap. NEVER rejects: whatever
 * happens, the caller mounts.
 */
export function awaitHostSlot(path: string, deps: HostSlotDeps): Promise<HostSlotOutcome> {
  const readGlobal = deps.readGlobal ?? (() => globalThis.__agxCloudSlot)
  const fill = deps.fill ?? ((raw: unknown) => fillCloudSlot(localHostSlot(raw)))
  const capMs = deps.capMs ?? HOST_SLOT_CAP_MS
  return new Promise(resolve => {
    let done = false
    const finish = (o: HostSlotOutcome) => { if (!done) { done = true; clearTimeout(timer); resolve(o) } }
    const timer = setTimeout(() => finish('timeout'), capMs)
    let loading: Promise<unknown>
    try { loading = deps.loader.load(path) } catch { finish('failed'); return }
    loading.then(
      () => { if (done) return; const g = readGlobal(); finish(g && fill(g) ? 'filled' : 'failed') },
      () => finish('failed'),
    )
  })
}

/** What `main.tsx` calls: mount now when nothing is stored, otherwise after the slot or the cap. */
export function bootWithHostSlot(mount: () => void, storage: Pick<Storage, 'getItem'> | null | undefined, deps: HostSlotDeps): Promise<HostSlotOutcome> | null {
  const path = hostSlotModule(storage, deps.loader.pathOk)
  const go = () => { sealCloudSlot(); mount() }
  if (!path) { go(); return null }
  return awaitHostSlot(path, deps).then(o => { go(); return o })
}
