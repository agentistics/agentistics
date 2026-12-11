/**
 * engine/host-cloud.ts — `EngineHostServices.cloud` (engine-api 1.34): signed in or not, to which Cloud, and
 * which app version asks. Read from the same status the web page reads (`readCloudStatus`); only those three
 * fields cross. `onChange` is the pairing being written or removed (`onCredentialChange`).
 */
import type { EngineCloud } from '@agentistics/engine-api'

export interface HostCloudDeps {
  readStatus: () => Promise<{ connected: boolean; cloudUrl?: string }>
  version: string
  /** Drops the cached status, so the next read after a change is a new one. */
  forget: () => void
  subscribe: (cb: () => void) => () => void
}

export function createHostCloud(deps: HostCloudDeps): EngineCloud {
  return {
    status: async () => {
      try {
        const s = await deps.readStatus()
        return { connected: s.connected === true, ...(s.connected && s.cloudUrl ? { cloudUrl: s.cloudUrl } : {}), appVersion: deps.version }
      } catch {
        return { connected: false, appVersion: deps.version }
      }
    },
    onChange: (fn) => deps.subscribe(() => {
      deps.forget()
      fn()
    }),
  }
}
