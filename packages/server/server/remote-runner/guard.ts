/**
 * remote-runner/guard.ts — PURE: what the viewer's `session.open` may ask of a remote execution.
 *
 * The opener a person uses at the keyboard CLAMPS a too-permissive mode to the local ceiling. Here the answer to `bypass` is a
 * REFUSAL (`not_allowed`), so the viewer is told the mode does not exist in this place instead of being given a stricter one.
 */
import type { SessionOpenOutcome, SessionOpenRequest } from '../cloud/tunnel/box'
import { checkRemoteMode } from './mode'

type Opener = (req: SessionOpenRequest, viewer: { viewerId: string; label: string }) => Promise<SessionOpenOutcome>

export function guardOpener(inner: Opener, log?: (line: string) => void): Opener {
  return async (req, viewer) => {
    const m = checkRemoteMode(req.permissionMode)
    if (!m.ok) {
      log?.(`[remote-runner] session.open refused: ${m.reason}`)
      return { ok: false, code: 'not_allowed', reason: 'That permission mode is not available in a remote runner.' }
    }
    return inner(req, viewer)
  }
}

/** One project, one slot: what the runner tells the relay. */
export function capacityOf(c: { projectId: string; harness: string; openSessions: number; now: Date }) {
  return {
    slotsTotal: 1, slotsUsed: Math.min(1, c.openSessions), queueDepth: 0, oldestWaitS: 0, basis: 'cpu' as const, measuredAt: c.now.toISOString(),
    harnesses: [c.harness], projects: [c.projectId], remoteSessions: true,
  }
}

/**
 * The host lists projects from the history of past sessions, so a freshly cloned workspace is not in `/api/projects-list` yet.
 * A remote runner has exactly ONE project, so the list it answers `session.open` from is that one — and a viewer that names any other
 * project id is refused `unknown_project` by the ordinary opener, with no special case.
 */
import type { LocalApi } from '../cloud/tunnel/box'
export function singleProjectApi(inner: LocalApi, project: { projectId: string; path: string }): LocalApi {
  const name = project.path.split('/').filter(Boolean).pop() ?? project.projectId
  return {
    fetch(method, path, headers, body) {
      if (method === 'GET' && path.split('?')[0] === '/api/projects-list') {
        return Promise.resolve({ status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify([{ name, path: project.path, encodedDir: project.projectId, sessionCount: 0 }])) })
      }
      return inner.fetch(method, path, headers, body)
    },
  }
}

/** The directory name Claude Code files a project's transcripts under. */
export const encodeProjectDir = (path: string) => path.replace(/[/.]/g, '-')
