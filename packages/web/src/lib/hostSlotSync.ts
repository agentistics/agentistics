/**
 * hostSlotSync — keeps the stored host module path (`HOST_SLOT_KEY`, read by the boot in
 * `cloudSlotBoot.ts`) equal to what the host announces in `GET /api/engine` → `hostSlot.module`.
 * Nothing announced and nothing stored: nothing happens, and no request is made here at boot.
 */
import { surfaceModulePathOk } from './surfaceModulePath'

export const HOST_SLOT_KEY = 'agentistics.hostSlot'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function browserStorage(): Store | null {
  try { return window.localStorage ?? null } catch { return null }
}

/** PURE. The module path an `/api/engine` answer announces, or `null`. */
export function hostSlotFrom(status: unknown): string | null {
  const path = (status as { hostSlot?: { module?: unknown } } | null)?.hostSlot?.module
  return surfaceModulePathOk(path) ? path : null
}

export type HostSlotSync = 'written' | 'removed' | 'unchanged'

/** `status` that is no answer at all (a refused or failed read) changes nothing. Never throws. */
export function syncHostSlot(status: unknown, storage: Store | null = browserStorage()): HostSlotSync {
  if (!storage || !status || typeof status !== 'object' || Array.isArray(status)) return 'unchanged'
  const path = hostSlotFrom(status)
  try {
    const stored = storage.getItem(HOST_SLOT_KEY)
    if (path) {
      if (stored === path) return 'unchanged'
      storage.setItem(HOST_SLOT_KEY, path)
      return 'written'
    }
    if (stored === null) return 'unchanged'
    storage.removeItem(HOST_SLOT_KEY)
    return 'removed'
  } catch { return 'unchanged' }
}

/** Sign-out: drop the stored path. `true` when there was one (the app is showing the host's pages). */
export function forgetHostSlot(storage: Store | null = browserStorage()): boolean {
  try {
    if (!storage || storage.getItem(HOST_SLOT_KEY) === null) return false
    storage.removeItem(HOST_SLOT_KEY)
    return true
  } catch { return false }
}

export interface WaitForHostSlot {
  storage?: Store | null
  read?: () => Promise<unknown>
  tries?: number
  everyMs?: number
  cancelled?: () => boolean
}

const readFresh = (): Promise<unknown> =>
  fetch('/api/engine', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null)

/**
 * Right after a first sign-in the host may still be fetching its module: ask again, once a second, for
 * up to ten tries. `true` once it is announced (and stored); a reload then shows it.
 */
export async function waitForHostSlot(o: WaitForHostSlot = {}): Promise<boolean> {
  const { read = readFresh, tries = 10, everyMs = 1000, cancelled = () => false } = o
  const storage = o.storage === undefined ? browserStorage() : o.storage
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise(r => setTimeout(r, everyMs))
    if (cancelled()) return false
    const status = await read()
    if (cancelled()) return false
    if (hostSlotFrom(status)) {
      syncHostSlot(status, storage)
      return true
    }
  }
  return false
}
