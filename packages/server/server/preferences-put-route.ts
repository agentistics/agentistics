/**
 * preferences-put-route.ts — the body of `PUT /api/preferences`, with its IO INJECTED (index.ts binds it).
 * It deliberately does not import `preferences.ts`: that module writes files.
 *
 * Two rules, both decided on the value the write itself read, under the write lock:
 *
 * - WITHOUT `localShell`, a body that CHANGES a host field is refused and nothing is written. A comparison made
 *   before the lock can be overtaken by the host's own write, and the visitor's echo would then undo it.
 * - A host EFFECT (full mirror, rebuild, forgotten project index) runs only when the STORED value changed in this
 *   write. The page re-sends the whole document it read, so a field being present says nothing.
 */
import { changedHostKeys } from './preferences-scope'

export const ARCHIVE_MODE_FIXED_EN = 'There is no metrics mode to choose: your usage metrics are always saved (consolidated).'
export const ARCHIVE_MODE_FIXED_PT = 'Não existe mais modo de métricas para escolher: as métricas de uso são sempre salvas (consolidadas).'

export interface PreferencesPutDeps {
  /** Does this server give the caller host power (`CAPS.localShell`)? */
  localShell: boolean
  /** The locked read-merge-write. `guard` runs inside its critical section; a non-empty answer writes nothing. */
  write(body: Record<string, unknown>, guard: (current: object) => string[]): Promise<string[]>
  read(): Promise<object>
  /** The refusal response (and its audit line) for these host fields. */
  denied(fields: string[]): Response
  forgetProjects(): void
  invalidateCache(): void
  rebuild(): Promise<unknown>
  /** Drops the local usage counts when telemetry is (still) off. */
  clearTelemetry?(): Promise<unknown>
}

/**
 * `cloud.remoteAccess` (the tunnel) and `cloud.remoteSessions` ("accept sessions requested from afar") are the
 * person's switches ON THIS COMPUTER and move only through their dedicated routes. `cloud` is a host field, so a
 * caller with `localShell` could otherwise flip them here; the write is a shallow merge, so the sent `cloud`
 * object is rebuilt with the STORED values of these (and an absent stored value stays absent).
 */
export const CLOUD_LOCAL_SWITCHES = ['remoteAccess', 'remoteSessions', 'brought', 'broughtFolders', 'sent'] as const
export function pinCloudSwitches(body: Record<string, unknown>, current: Record<string, unknown>): void {
  if (body.cloud === undefined) return
  const stored = (current.cloud && typeof current.cloud === 'object' ? current.cloud : {}) as Record<string, unknown>
  const sentCloud = body.cloud && typeof body.cloud === 'object' && !Array.isArray(body.cloud) ? { ...(body.cloud as Record<string, unknown>) } : null
  if (!sentCloud) return
  for (const k of CLOUD_LOCAL_SWITCHES) {
    if (stored[k] === undefined) delete sentCloud[k]
    else sentCloud[k] = stored[k]
  }
  body.cloud = sentCloud
}

export async function handlePreferencesPut(
  body: Record<string, unknown>,
  cors: Record<string, string>,
  deps: PreferencesPutDeps,
): Promise<Response> {
  // ENTREGA.GARANTIDA: `delivery.ownerProof` moves only through the owner's fresh proof (vault door), so a
  // whole-document PUT (the page echoes the document it read) can neither flip the mode nor erase it.
  delete body.delivery
  // METRICAS.CONSOLIDAR-SEMPRE: there is one metrics mode. Anything else is refused in a sentence, before a write
  // (a caller without host power gets the capability refusal below instead, like every host field).
  if (deps.localShell && body.archiveMode !== undefined && body.archiveMode !== 'consolidate') {
    return new Response(JSON.stringify({ error: 'archive_mode_fixed', message: ARCHIVE_MODE_FIXED_EN, message_pt: ARCHIVE_MODE_FIXED_PT }), {
      status: 422,
      headers: { ...cors, 'Content-Type': 'application/json' },
    })
  }
  // What the visitor SENT is what gets compared: normalizing first would make an echo of an older stored shape
  // look like a change.
  const sent = { ...body }
  if (body.handoffConfig !== undefined) {
    const { normalizeHandoffConfig } = await import('@agentistics/core')
    body.handoffConfig = normalizeHandoffConfig(body.handoffConfig as never)
  }

  let before: Record<string, unknown> = {}
  const refused = await deps.write(body, current => {
    before = current as Record<string, unknown>
    pinCloudSwitches(body, before)
    return deps.localShell ? [] : changedHostKeys(before, sent)
  })
  if (refused.length > 0) return deps.denied(refused)

  const changed = new Set(changedHostKeys(before, body))
  if (changed.has('scanRoots')) deps.forgetProjects()
  // A stored value that moved onto `consolidate` (an older file being migrated): refresh the cache and warm a
  // build, which writes the consolidated metrics store.
  if (changed.has('archiveMode')) {
    deps.invalidateCache()
    deps.rebuild().catch(err => console.warn('[archive] post-migration consolidation failed:', String(err)))
  }

  // Redacted on the way out too — the response is the same document the GET returns.
  if (body.telemetryEnabled === false) await deps.clearTelemetry?.()

  return new Response(JSON.stringify(await deps.read()), {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}
