import { useSyncExternalStore } from 'react'
import { findModel } from '@agentistics/core'
import { createSharedPref, PERSONAL_PREFS } from './sharedPref'

export type DefaultModels = Record<string, string>

/** Preferences may outlive an assistant/model. Ignore malformed entries; availability is checked
 * against the current assistant's catalog at use time. Never read or write a harness config. */
export function parseDefaultModels(raw: unknown): DefaultModels {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: DefaultModels = {}
  for (const [harness, model] of Object.entries(raw)) {
    if (/^[a-z][a-z0-9-]{0,63}$/.test(harness)
      && typeof model === 'string' && model.length <= 256 && /^[^\s\x00-\x1f-][^\s\x00-\x1f]*$/.test(model)) {
      out[harness] = model
    }
  }
  return out
}

const store = createSharedPref<DefaultModels>({
  key: 'agentistics-default-models-v1', prefKey: 'newSessionDefaultModels', endpoint: PERSONAL_PREFS,
  fallback: {}, parse: parseDefaultModels, adoptLocalWhenAbsent: true,
})

export function offeredDefaultModel(defaults: DefaultModels, harness: string, models: readonly { id: string; also?: string[] }[]): string {
  const id = defaults[harness]
  return id && findModel(models, id) ? id : ''
}

export function setDefaultModel(harness: string, model: string): void {
  const next = { ...store.get() }
  if (model) next[harness] = model
  else delete next[harness]
  store.set(parseDefaultModels(next))
}

export const useDefaultModels = (): DefaultModels => useSyncExternalStore(store.subscribe, store.get, store.serverSnapshot)
