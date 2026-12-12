/** §6.2 / §11.1: where a workspace's book and its sidecar live. PURE: the caller injects the data directory (this module
 * names no store path, so it reaches no book by itself — see `local.ts`). */
import { join } from 'node:path'

const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,64}$/

function checked(wsId: string): string {
  if (!WORKSPACE_ID.test(wsId)) throw new Error(`board-sync: not a workspace id: ${JSON.stringify(wsId)}`)
  return wsId
}

/** `tasks.<wsId>.json`: the workspace book, read and written through `createTaskStore(file)`. */
export const workspaceBookFile = (dir: string, wsId: string): string => join(dir, `tasks.${checked(wsId)}.json`)

/** `tasks.<wsId>.sync.json`: bases, set items, idMap, outbox, "not sent", trash, remote refs — via `createSyncSidecarStore(file)`. */
export const workspaceSidecarFile = (dir: string, wsId: string): string => join(dir, `tasks.${checked(wsId)}.sync.json`)

/** §6.3 `fresh` on a re-pair into the same workspace sets the old book aside under this name. */
export const workspaceBookAside = (dir: string, wsId: string, date: string): string =>
  join(dir, `tasks.${checked(wsId)}.local-${date.replace(/[^0-9A-Za-z-]/g, '')}.json`)
