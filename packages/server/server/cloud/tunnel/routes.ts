/**
 * cloud/tunnel/routes.ts — PURE: T3, the routes a viewer may reach through the tunnel (contract §4.3).
 *
 * DEFAULT DENY. A route that is not in `REMOTE_ROUTES` is unreachable from afar, so a route someone
 * adds to the app tomorrow starts closed and has to be put here, by name, with its scope. The set is
 * the CHAT half of the fleet plus the board's read view: never the vault, accounts, preferences, a
 * terminal, files, a cwd or running commands (`NEVER`, pinned by the test beside this file).
 *
 * The machine decides — the same answer whatever the Cloud or the viewer claims.
 */

export type RemoteScope = 'read' | 'interact'
export const CAPS = ['http/1', 'events/1', 'run/1'] as const

/** The path of D3's `session.open`: answered inside the box, never forwarded to the local API. */
export const SESSION_OPEN_PATH = '/api/remote/session-open'

export interface RemoteRoute {
  method: 'GET' | 'POST'
  /** Exact path, or a prefix ending in `/` for `<prefix><one segment>`. */
  path: string
  scope: RemoteScope
  /** POST /api/fleet/act: only these verbs, and never with the fields in `forbidFields`. */
  verbs?: readonly string[]
  forbidFields?: readonly string[]
  /** Answered by this machine's own handler, not the local HTTP API. */
  virtual?: 'session.open'
}

export const REMOTE_ROUTES: readonly RemoteRoute[] = [
  { method: 'GET', path: '/api/fleet', scope: 'read' },
  { method: 'GET', path: '/api/fleet/closed', scope: 'read' },
  { method: 'GET', path: '/api/fleet/chat', scope: 'read' },
  // The project list the machine knows (ids, never paths, are what `session.open` takes).
  { method: 'GET', path: '/api/fleet/new', scope: 'read' },
  { method: 'GET', path: '/api/tasks', scope: 'read' },
  { method: 'GET', path: '/api/tasks/', scope: 'read' },
  // Composer, approval/question answer, stop a turn: the chat verbs only. `task`, `terminal`, `kill`, `resume`… are not.
  { method: 'POST', path: '/api/fleet/act', scope: 'interact', verbs: ['prompt', 'approve', 'interrupt'], forbidFields: ['asTask', 'handoff', 'packs', 'packAnswer', 'confirm', 'ids'] },
  { method: 'POST', path: SESSION_OPEN_PATH, scope: 'interact', virtual: 'session.open' },
]

/** What must stay closed whatever else changes. The test asserts none of these is reachable. */
export const NEVER: readonly string[] = [
  '/api/vault', '/api/accounts', '/api/preferences', '/api/user-prefs', '/api/cloud', '/api/shell', '/api/fs', '/api/editor',
  '/api/fleet/input', '/api/fleet/terminal', '/api/fleet/attach', '/api/fleet/spawn', '/api/fleet/nay', '/api/fleet/transcribe', '/api/browser',
  '/api/backup', '/api/mcp', '/api/chat-tty', '/api/fleet/tree', '/api/fleet/artifact',
]

/** Topics a viewer may subscribe to (`sub`), each mapped to the local live stream it reads. */
export const REMOTE_TOPICS = [
  { prefix: 'fleet', scope: 'read' as const },
  { prefix: 'chat:', scope: 'read' as const },
] as const

export type Decision =
  | { allow: true; route: RemoteRoute; path: string }
  | { allow: false; status: 403 | 404 | 405 | 400; code: 'not_allowed' | 'not_found' | 'invalid'; route?: undefined }

const norm = (path: string): { pathname: string; search: string } | null => {
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(path)) return null
  let u: URL
  try { u = new URL(path, 'http://tunnel.invalid') } catch { return null }
  if (u.origin !== 'http://tunnel.invalid') return null
  // Dot segments or encoded separators would let a path name something the table did not.
  if (/(^|\/)\.\.?(\/|$)/.test(u.pathname) || /%2e|%2f|%5c/i.test(u.pathname)) return null
  return { pathname: u.pathname, search: u.search }
}

export function decide(method: string, path: string, body: unknown, scope: RemoteScope): Decision {
  const n = norm(path)
  if (!n) return { allow: false, status: 400, code: 'invalid' }
  const m = method.toUpperCase()
  const matches = REMOTE_ROUTES.filter((r) => (r.path.endsWith('/') ? n.pathname.startsWith(r.path) && n.pathname.length > r.path.length && !n.pathname.slice(r.path.length).includes('/') : n.pathname === r.path))
  if (matches.length === 0) return { allow: false, status: 404, code: 'not_found' }
  const route = matches.find((r) => r.method === m)
  if (!route) return { allow: false, status: 405, code: 'not_allowed' }
  if (route.scope === 'interact' && scope !== 'interact') return { allow: false, status: 403, code: 'not_allowed' }
  if (route.verbs) {
    const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
    if (!b || typeof b.action !== 'string' || !route.verbs.includes(b.action)) return { allow: false, status: 403, code: 'not_allowed' }
    for (const f of route.forbidFields ?? []) if (Object.hasOwn(b, f)) return { allow: false, status: 403, code: 'not_allowed' }
  }
  return { allow: true, route, path: n.pathname + n.search }
}

/** `fleet` | `chat:<id>` → the local stream path, or null for a topic that is not allowed. */
export function topicPath(topic: string, scope: RemoteScope): string | null {
  void scope // every topic today is read-only; the parameter keeps the call site honest when one is not.
  if (topic === 'fleet') return '/api/fleet/events'
  const m = /^chat:([A-Za-z0-9._:-]{1,128})$/.exec(topic)
  return m ? `/api/fleet/chat-stream?id=${encodeURIComponent(m[1]!)}` : null
}

/** Headers that may cross: the channel is the credential, so nothing that carries another one. */
const DROP = new Set(['cookie', 'authorization', 'host', 'origin', 'referer', 'connection', 'upgrade', 'content-length', 'transfer-encoding', 'proxy-authorization'])
export function cleanHeaders(h: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!h || typeof h !== 'object') return out
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    const key = k.toLowerCase()
    if (typeof v === 'string' && !DROP.has(key) && !key.startsWith('sec-') && !key.startsWith('x-forwarded') && /^[a-z0-9-]{1,64}$/.test(key) && v.length < 1024 && !/[\r\n]/.test(v)) out[key] = v
  }
  return out
}
