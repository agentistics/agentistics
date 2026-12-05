import { lastAssistantModel, pickModel, type ObservedModel } from './effective-model'
import { HARNESS_TRANSCRIPTS } from './harness-transcript'
import { patchSession, readRegistry } from './registry'
import { readTailWindow } from './transcript-window'
import type { ManagedSession } from './types'

/**
 * The model a live switch was ACCEPTED for is written onto the registry row: a row's `model` was only the
 * START model, so a Reopen (`inheritedLaunch`) and a relaunch after the driver died both went back to it.
 * Call it only after the backend said ok — a refused switch records nothing. A terminal session's typed
 * `/model` records here too; `modelAt` lets a later transcript turn outrank it (`effective-model.ts`).
 */
export async function recordSwitchedModel(id: string, model: string): Promise<void> {
  // The switch already happened in the live session: a failed write must not report it as refused.
  await patchSession(id, { model, modelAt: new Date().toISOString() }).catch(e => { console.warn(`[sessions] could not record the model of ${id}:`, e); return false })
}

/** The model the session's registry row records; null = none stated. */
export async function recordedModelOf(id: string): Promise<string | null> {
  return (await readRegistry()).find(r => r.id === id)?.model ?? null
}

async function observedModelOf(row: Pick<ManagedSession, 'harness' | 'conversationId' | 'cwd'>): Promise<ObservedModel | null> {
  if (row.harness !== 'claude' || !row.conversationId) return null
  try {
    const path = await HARNESS_TRANSCRIPTS.claude!.resolve({ conversationId: row.conversationId, cwd: row.cwd })
    if (!path) return null
    const found = await readTailWindow(path, 1, lines => {
      const m = lastAssistantModel(lines)
      return m ? [m] : []
    })
    return found[0] ?? null
  } catch {
    return null
  }
}

export async function effectiveModelOf(row: ManagedSession): Promise<string | undefined> {
  return pickModel(row, await observedModelOf(row))
}

/** The row with `model` set to the effective one — what every reopen hands to `inheritedLaunch`. */
export async function withEffectiveModel<T extends ManagedSession | undefined>(row: T): Promise<T> {
  if (!row) return row
  const model = await effectiveModelOf(row)
  return model && model !== row.model ? { ...row, model } : row
}

/** The chat header's model for a Claude session, by managed id; undefined = say nothing. */
export async function headerModelOf(id: string): Promise<string | undefined> {
  try {
    const row = (await readRegistry()).find(r => r.id === id)
    return row?.harness === 'claude' ? await effectiveModelOf(row) : undefined
  } catch {
    return undefined
  }
}
