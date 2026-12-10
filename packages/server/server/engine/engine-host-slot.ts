/**
 * engine/engine-host-slot.ts — the module the web app is told to load into its host slot.
 *
 * `GET /api/engine` carries `hostSlot` only when a loaded engine names a module that passes the same rule as a
 * surface's (`surfaceModuleOk`). `checkEngine` judged it at load, and it is judged again here: the answer may
 * change with the person's sign-in.
 */
import { surfaceModuleOk, type Engine } from '@agentistics/engine-api'

export function hostSlotFor(engine: Pick<Engine, 'hostSlot'> | null): { module: string } | undefined {
  try {
    const module: unknown = engine?.hostSlot?.()?.module
    return surfaceModuleOk(module) ? { module } : undefined
  } catch {
    return undefined
  }
}
