import { patchSession, readRegistry } from './registry'

/**
 * The model a live switch was ACCEPTED for is written onto the registry row: a row's `model` was only the
 * START model, so a Reopen (`inheritedLaunch`) and a relaunch after the driver died both went back to it.
 * Call it only after the backend said ok — a refused switch records nothing.
 */
export async function recordSwitchedModel(id: string, model: string): Promise<void> {
  // The switch already happened in the live session: a failed write must not report it as refused.
  await patchSession(id, { model }).catch(e => { console.warn(`[sessions] could not record the model of ${id}:`, e); return false })
}

/** The model the session's registry row records; null = none stated. */
export async function recordedModelOf(id: string): Promise<string | null> {
  return (await readRegistry()).find(r => r.id === id)?.model ?? null
}
