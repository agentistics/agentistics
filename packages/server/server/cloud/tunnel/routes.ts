/**
 * cloud/tunnel/routes.ts — PURE: T3, the routes a viewer may reach through the tunnel (contract 02 §4.3).
 *
 * DEFAULT DENY. A route that is not in `REMOTE_ROUTES` is unreachable from afar, so a route someone
 * adds to the app tomorrow starts closed and has to be put here, by name, with its capability set and
 * its scope (`remote-routes.lint.test.ts` pins the exact list, so a new entry is a reviewed change).
 *
 * What crosses (V1V.8 decision, docs/remote-viewer.md):
 *  - `http/1`     the fleet's chat half (read + the composer's three verbs) and the READ pages of a
 *                 session (its conversation facts, subagents, artifacts list, PRs, workflows, search),
 *                 the live list, the projects list and the board's machine-only reads (live delivery,
 *                 native filings, the delivery calendar/integrity).
 *  - `run/1`      D3's `session.open` only. `/api/fleet/spawn` and `POST /api/fleet/new` stay closed:
 *                 the Cloud translates "New session" into `session.open`.
 *  - `leaders/1`  READ only: groups, roles, check-ins, autonomous-mode state, the waits list.
 *  - `usage/1`    READ only: plan limits, the machine's resources, price tables and project disks.
 *  - `settings/1` READ only: accessibility, notifications, chat harnesses, experimental flags, skills.
 *  - `board/1` is NOT announced: writing the board (and filing a machine's session on it) from afar is
 *    not offered in 1.x. Every write outside the composer stays on the machine.
 *  - `events/1`   the live topics: `fleet`, `chat:<id>` and `events` (the app's change signals,
 *                 filtered to `EVENT_TOPIC_NAMES`; content-free nudges, the reader refetches).
 *
 * Never, whatever the set: the vault, accounts, credentials, preferences, the Cloud link, approvals of
 * remote viewers, a terminal, files, a cwd, MCP servers, packs, memory, backups, the browser, or
 * running commands (`NEVER`, asserted unreachable by any method, scope or sub-path).
 *
 * The machine decides — the same answer whatever the Cloud or the viewer claims.
 */

import { displayBody, displayText } from '../display-text'

export type RemoteScope = 'read' | 'interact'

/** The capability sets this machine announces in `hello` (§4.3). Order is the wire order. */
export const CAPS = ['http/1', 'events/1', 'run/1', 'leaders/1', 'usage/1', 'settings/1'] as const
export type RemoteCap = (typeof CAPS)[number]
/** Sets the Cloud's table knows that this machine deliberately does NOT announce, with the reason. */
export const CAPS_WITHHELD: Readonly<Record<string, string>> = {
  'board/1': 'Writing the board or filing a machine session from afar is not offered in 1.x; the board is read through http/1 and written in the Cloud.',
}

/** The path of D3's `session.open`: answered inside the box, never forwarded to the local API. */
export const SESSION_OPEN_PATH = '/api/remote/session-open'

export interface RemoteRoute {
  method: 'GET' | 'POST'
  /** Exact path, or a prefix ending in `/` for `<prefix><one segment>`. */
  path: string
  scope: RemoteScope
  /** The `hello` capability set this route belongs to. */
  cap: RemoteCap
  /** POST /api/fleet/act: only these verbs, and never with the fields in `forbidFields`. */
  verbs?: readonly string[]
  forbidFields?: readonly string[]
  /** Answered by this machine's own handler, not the local HTTP API. */
  virtual?: 'session.open'
}

const read = (path: string, cap: RemoteCap): RemoteRoute => ({ method: 'GET', path, scope: 'read', cap })

export const REMOTE_ROUTES: readonly RemoteRoute[] = [
  // http/1 — sessions, their conversation, projects, the board's machine-only reads.
  read('/api/fleet', 'http/1'),
  read('/api/fleet/closed', 'http/1'),
  read('/api/fleet/chat', 'http/1'),
  read('/api/fleet/chat-search', 'http/1'),
  read('/api/fleet/conversation', 'http/1'),
  read('/api/fleet/subagents', 'http/1'),
  read('/api/fleet/artifacts', 'http/1'),
  read('/api/fleet/prs', 'http/1'),
  read('/api/fleet/workflows', 'http/1'),
  read('/api/fleet/new', 'http/1'),
  read('/api/live-sessions', 'http/1'),
  read('/api/projects-list', 'http/1'),
  read('/api/tasks', 'http/1'),
  read('/api/tasks/', 'http/1'),
  read('/api/deliveries', 'http/1'),
  read('/api/deliveries/calendar', 'http/1'),
  read('/api/deliveries/integrity', 'http/1'),
  { method: 'POST', path: '/api/fleet/act', scope: 'interact', cap: 'http/1', verbs: ['prompt', 'approve', 'interrupt'], forbidFields: ['asTask', 'handoff', 'packs', 'packAnswer', 'confirm', 'ids'] },
  // run/1 — D3.
  { method: 'POST', path: SESSION_OPEN_PATH, scope: 'interact', cap: 'run/1', virtual: 'session.open' },
  // leaders/1 — read only.
  read('/api/session-groups', 'leaders/1'),
  read('/api/session-roles', 'leaders/1'),
  read('/api/checkin', 'leaders/1'),
  read('/api/checkin/defaults', 'leaders/1'),
  read('/api/away', 'leaders/1'),
  read('/api/flows/waits', 'leaders/1'),
  // usage/1 — read only.
  read('/api/plan-limits', 'usage/1'),
  read('/api/hardware-resources', 'usage/1'),
  read('/api/resources', 'usage/1'),
  read('/api/pricing', 'usage/1'),
  read('/api/rates', 'usage/1'),
  read('/api/project-disks', 'usage/1'),
  read('/api/billing/plan-prices', 'usage/1'),
  // settings/1 — read only.
  read('/api/accessibility', 'settings/1'),
  read('/api/notifications', 'settings/1'),
  read('/api/chat-harnesses', 'settings/1'),
  read('/api/experimental', 'settings/1'),
  read('/api/fleet/skills', 'settings/1'),
]

/** What must stay closed whatever else changes. The test asserts none of these is reachable. */
export const NEVER: readonly string[] = [
  '/api/vault', '/api/accounts', '/api/preferences', '/api/user-prefs', '/api/cloud', '/api/shell', '/api/fs', '/api/editor',
  '/api/fleet/input', '/api/fleet/terminal', '/api/fleet/attach', '/api/fleet/spawn', '/api/fleet/nay', '/api/fleet/transcribe', '/api/browser',
  '/api/backup', '/api/mcp', '/api/chat-tty', '/api/fleet/tree', '/api/fleet/artifact',
  // V1V.8 additions: approvals are never remote, the terminal frame stream, file bytes, credentials-adjacent reads, packs.
  '/api/remote-viewers', '/api/fleet/stream', '/api/fleet/file', '/api/fleet/attachment', '/api/fleet/media', '/api/task-files',
  '/api/harness-providers', '/api/provider', '/api/opencode', '/api/billing/detect', '/api/memory', '/api/fleet/packs', '/api/fleet/switch-account',
  '/api/config', '/api/journal', '/api/clean', '/api/upgrade', '/api/telemetry', '/api/engine', '/api/stream-mux', '/api/data-stream',
]

/** The app change signals the `events` topic forwards (each carries `{}` or the state a listed read route already serves). */
export const EVENT_TOPIC_NAMES: ReadonlySet<string> = new Set(['book', 'plan-limits', 'session-groups', 'away', 'flows', 'checkin', 'notification'])

/** Topics a viewer may subscribe to (`sub`), each mapped to the local live stream it reads. */
export const REMOTE_TOPICS = [
  { prefix: 'fleet', scope: 'read' as const, cap: 'events/1' as const },
  { prefix: 'chat:', scope: 'read' as const, cap: 'events/1' as const },
  { prefix: 'events', scope: 'read' as const, cap: 'events/1' as const },
] as const

export type Decision =
  | { allow: true; route: RemoteRoute; path: string }
  | { allow: false; status: 403 | 404 | 405 | 400; code: 'not_allowed' | 'not_found' | 'invalid'; route?: undefined }

const norm = (path: string): { pathname: string; search: string } | null => {
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(path)) return null
  let u: URL
  try { u = new URL(path, 'http://tunnel.invalid') } catch { return null }
  if (u.origin !== 'http://tunnel.invalid') return null
  if (/(^|\/)\.\.?(\/|$)/.test(u.pathname) || /%2e|%2f|%5c/i.test(u.pathname)) return null
  return { pathname: u.pathname, search: u.search }
}

export const neverCovers = (pathname: string): boolean => NEVER.some((p) => pathname === p || pathname.startsWith(`${p}/`))

export function decide(method: string, path: string, body: unknown, scope: RemoteScope): Decision {
  const n = norm(path)
  if (!n) return { allow: false, status: 400, code: 'invalid' }
  // A belt to the list's braces: a NEVER path is closed even if a REMOTE_ROUTES prefix would match it.
  if (neverCovers(n.pathname)) return { allow: false, status: 404, code: 'not_found' }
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

/** `fleet` | `chat:<id>` | `events` → the local stream path, or null for a topic that is not allowed. */
export function topicPath(topic: string, scope: RemoteScope): string | null {
  void scope // every topic today is read-only; the parameter keeps the call site honest when one is not.
  if (topic === 'fleet') return '/api/fleet/events'
  if (topic === 'events') return '/api/events'
  const m = /^chat:([A-Za-z0-9._:-]{1,128})$/.exec(topic)
  return m ? `/api/fleet/chat-stream?id=${encodeURIComponent(m[1]!)}` : null
}

/** Which named SSE events of a topic may cross. `null` = every event of that stream (fleet, chat). */
export function topicEventFilter(topic: string): ReadonlySet<string> | null {
  return topic === 'events' ? EVENT_TOPIC_NAMES : null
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

/**
 * What a remote viewer is shown of the fleet: the verbs T3 lets through (`prompt`/`approve`/`interrupt`) and nothing
 * else. The row's own verbs come already decided by `sessionActions` for a person at this computer (kill, rename,
 * reopen, attach…), and a button the machine would refuse is a dead control — so the machine strips them, whatever
 * the Cloud's own filter later does (defence in depth). `attachCommand` is advice for a terminal this viewer does not
 * have, and goes too. Pure; a body that is not a fleet payload comes back unchanged.
 */
export const REMOTE_FLEET_VERBS: readonly string[] = ['prompt', 'approve', 'interrupt']
export const FLEET_FILTERED_PATHS: readonly string[] = ['/api/fleet', '/api/fleet/closed']

/**
 * IDENTIFIER fields: a viewer sends them BACK (session-open's `projectId` is a project's `encodedDir`, an act names a
 * session `id`), and the machine matches them against its own raw list — rewriting one would turn a hostile-looking
 * but valid id into an `unknown_project`/`no such session`. Everything else on a viewer-facing JSON route is text a
 * person or a tool wrote and is shown through `displayText` (single-line) or, on the body routes
 * (`neutralizesBody`, `topicTextRule`), `displayBody` (keeps `\n`/`\t`). Object KEYS are never rewritten.
 *  - id / sessionId / conversationId: a session's identities (fleet rows, deltas, `/api/live-sessions`).
 *  - handoffTo: the successor's managed id (a fleet row).
 *  - parentSessionId / parentConversationId: a row's parent, matched by the client against `id`/`conversationId`.
 *  - encodedDir: the project id `/api/projects-list` hands back and session-open sends.
 *  - key: the grouping key a client indexes rows by (`view` groups).
 *  - LISTS of ids, matched by the client against `id`: `ids` (compact `view` groups), `remove` / `order` (the stream
 *    delta) and `liveSessionIds` (`/api/live-sessions`). A list that is cleaned while the id it names is not would
 *    leave a stale row on the viewer's screen.
 *  - parentId: a session group's parent group id, matched against the groups' own `id`.
 *  - leaderSessionId / authorSessionId / qaSessionId: the sessions a delivery record names, matched against fleet ids.
 *  - before / snapshot / epoch / cursor: opaque paging tokens of the chat history and the chat search. The viewer
 *    sends them back verbatim in the next request, so a cleaned token would page the wrong window (or none).
 * Not here on purpose: task / subtask / thread / comment / file / group / wait ids are minted `<letter>-<hex>`
 * (`task-model.ts mint`) and status / type ids are slugs, all of which `displayText` leaves byte for byte; artifact
 * paths and names are text (the file routes that would take one back, `/api/fleet/artifact` and `/file`, are in
 * `NEVER`), and a tool call's `ref` is only read by `/api/fleet/step`, which is not reachable from afar either.
 * Every name here is one a viewer-facing payload really carries AND matches back. managedId, groupKey and projectKey
 * appear in no viewer-facing payload; taskId/subtaskId do appear (`rows[].taskId`, from ControlSession) but are always
 * minted `t-`/`s-` + hex, which `displayText` leaves byte for byte, so they need no exemption.
 */
export const IDENTIFIER_FIELDS: ReadonlySet<string> = new Set(['id', 'sessionId', 'conversationId', 'parentSessionId', 'parentConversationId', 'handoffTo', 'encodedDir', 'key', 'ids', 'remove', 'order', 'liveSessionIds', 'parentId', 'leaderSessionId', 'authorSessionId', 'qaSessionId', 'before', 'snapshot', 'epoch', 'cursor'])

export type TextRule = (v: string) => string

/** One SSE event of a non-fleet topic, neutralized: a JSON document value by value, anything else as one text. */
export function neutralizeEventData(d: string, text: TextRule = displayText): string {
  try { return JSON.stringify(neutralizeJson(JSON.parse(d), false, text)) } catch { return text(d) }
}

/**
 * Does a topic event carry multi-line text? A conversation (`chat:<id>`) does, and so does the `checkin` event of
 * `events`: it carries the whole CheckinState (`last` round, `needs[].text`), the same prose `/api/checkin` serves
 * on the body rule. Every other listed `events` signal is an empty `{}`.
 */
export const topicTextRule = (topic: string, event?: string): TextRule => (topic.startsWith('chat:') || (topic === 'events' && event === 'checkin') ? displayBody : displayText)

/** Every string VALUE of a JSON document through `text` (default `displayText`), except under an identifier key. Pure; returns a copy. */
export function neutralizeJson(v: unknown, identifier = false, text: (s: string) => string = displayText): unknown {
  if (typeof v === 'string') return identifier ? v : text(v)
  if (Array.isArray(v)) return v.map((x) => neutralizeJson(x, identifier, text))
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    // A `__proto__` key from JSON.parse is an own property and must stay one: defineProperty only there, so every
    // other key keeps the fast assignment path (defineProperty on every key measured 1.5–1.7x slower on a 4 MB fleet).
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const y = neutralizeJson(x, IDENTIFIER_FIELDS.has(k), text)
      if (k === '__proto__') Object.defineProperty(out, k, { value: y, enumerable: true, writable: true, configurable: true })
      else out[k] = y
    }
    return out
  }
  return v
}

/** The routes whose text is prose a person or a tool wrote over several lines: they keep `\n` and `\t` (`displayBody`). */
const BODY_PATHS: readonly string[] = ['/api/fleet/chat', '/api/fleet/chat-search', '/api/fleet/conversation', '/api/fleet/subagents', '/api/fleet/workflows', '/api/notifications', '/api/away']
const BODY_PREFIXES: readonly string[] = ['/api/tasks', '/api/deliveries', '/api/checkin']
const isBodyPath = (p: string): boolean => BODY_PATHS.includes(p) || BODY_PREFIXES.some((x) => p === x || p.startsWith(`${x}/`))

/**
 * The text rule of a successful answer, or `null` when it is not neutralized here. Every allowed GET route is
 * neutralized except the two the fleet filter already handles (it neutralizes after stripping verbs). The default is
 * the SINGLE-LINE `displayText` — a name, a path or a label sits in one slot, so a `\n` in it would let it forge a
 * line — and only the routes in `BODY_PATHS`/`BODY_PREFIXES` (conversation, board, deliveries, notices, check-ins)
 * keep lines with `displayBody`. A per-path rule, not a per-field one: those routes hold prose in nearly every
 * string, and a route added to `REMOTE_ROUTES` tomorrow starts on the safer single-line rule. Only a JSON body is
 * touched (`isJsonResponse`); a file, a stream or any other content type crosses byte for byte.
 */
export const neutralizesBody = (method: string, pathname: string): TextRule | null => {
  if (method !== 'GET' || FLEET_FILTERED_PATHS.includes(pathname)) return null
  return isBodyPath(pathname) ? displayBody : displayText
}

export function isJsonResponse(headers: unknown): boolean {
  if (!headers || typeof headers !== 'object') return false
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) if (k.toLowerCase() === 'content-type') return typeof v === 'string' && /^application\/(?:[\w.+-]*\+)?json\b/i.test(v.trim())
  return false
}

/** `/api/projects-list` as a viewer sees it: names and paths shown without bidi/control characters; `encodedDir` (the id) is untouched. */
export const filterProjectsList = (payload: unknown): unknown => neutralizeJson(payload)

const keepVerb = (v: unknown): boolean => typeof (v as { action?: unknown })?.action === 'string' && REMOTE_FLEET_VERBS.includes((v as { action: string }).action)

/**
 * Every shape a fleet payload takes: the default one (`sessions[].verbs`), the compact one
 * (`sessions[].verbKey` into `verbCatalog: verb[][]`, on `?format=compact-v1`, the closed list and the `fleet`
 * stream's `snapshot`) and the stream's `delta` (`upsert.{sessions,verbCatalog}`). The catalogue is filtered
 * ELEMENT-wise, so every `verbKey` index stays valid. A body that is none of these comes back unchanged.
 */
export function filterFleetVerbs(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload
  return neutralizeJson(stripFleetVerbs(payload))
}

function stripFleetVerbs(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload
  const p = payload as Record<string, unknown>
  const out: Record<string, unknown> = { ...p }
  if (Array.isArray(p.sessions)) {
    out.sessions = p.sessions.map((row) => {
      if (!row || typeof row !== 'object') return row
      const { attachCommand: _drop, ...rest } = row as Record<string, unknown>
      const verbs = Array.isArray(rest.verbs) ? (rest.verbs as unknown[]).filter(keepVerb) : rest.verbs
      return { ...rest, ...(verbs !== undefined ? { verbs } : {}) }
    })
  }
  if (Array.isArray(p.verbCatalog)) out.verbCatalog = p.verbCatalog.map((set) => (Array.isArray(set) ? set.filter(keepVerb) : []))
  if (p.upsert && typeof p.upsert === 'object' && !Array.isArray(p.upsert)) out.upsert = stripFleetVerbs(p.upsert)
  return out
}

/** One SSE event of the `fleet` topic, filtered. An event that is not JSON is DROPPED (`null`): nothing unfiltered crosses. */
export function filterFleetEventData(d: string): string | null {
  try { return JSON.stringify(filterFleetVerbs(JSON.parse(d))) } catch { return null }
}
