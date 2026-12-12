/**
 * task-remote.ts — PURE. The sessions of ANOTHER machine, as the board brought them (05-board-sync §11.4, S12), turned into the read
 * rows every rollup already walks.
 *
 * "Remote session references count": wherever a local rule counts the sessions of a task or subtask (`done_needs_session`, the
 * group-join rule, the rollups), a `remote.sessionRefs` entry received from the Cloud counts as a session — so machine B may close a
 * piece whose session ran on machine A. Exactly like a `HistoricalRow` (task-historical.ts) the row is built in memory per read from
 * the sidecar and handed ONLY to the readers (`TaskWorld.rollupRows`): the fleet registry never contains one, so nothing that
 * probes, attaches to, reopens or lists a session can see it, and it carries no cost (its conversation is not in this machine's
 * store — a session used with no numbers, never a confident zero).
 */
import type { HarnessId } from '@agentistics/core'

/** What the sidecar remembers of a remote session link (`Sidecar.remote.sessionRefs`). */
export interface RemoteRef {
  machineId: string
  ref: string
  conversationId?: string
  harness?: string
  taskId?: string
  subtaskId?: string
}

/** A read-only row for a session that ran on another machine. Never written anywhere. */
export interface RemoteRow {
  id: string
  harness: HarnessId
  cwd: string
  createdAt: string
  taskId: string
  subtaskId?: string
  conversationId?: string
  conversationLink?: 'assigned'
  historical: true
  remote: true
}

/** One row per remote link that names a task (a link that names none files nothing); `at` stamps the filing. */
export function remoteRows(refs: Readonly<Record<string, RemoteRef>>, at: string, localConversations: ReadonlySet<string> = new Set()): RemoteRow[] {
  const out: RemoteRow[] = []
  for (const [key, r] of Object.entries(refs)) {
    if (!r.taskId) continue
    out.push({
      id: `remote:${key}`,
      harness: (r.harness ?? 'claude') as HarnessId,
      cwd: '',
      createdAt: at,
      taskId: r.taskId,
      ...(r.subtaskId ? { subtaskId: r.subtaskId } : {}),
      ...(r.conversationId && !localConversations.has(r.conversationId) ? { conversationId: r.conversationId, conversationLink: 'assigned' as const } : {}),
      historical: true as const,
      remote: true as const,
    })
  }
  return out
}
