/**
 * cloud/tunnel/box.ts — what the machine does with a message that came out of the E2E box (§4.3):
 * `req` → the route table (routes.ts) → the device's OWN local API, with the viewer's rights, or
 * `session.open` (D3) answered here; `sub`/`unsub` → a live local stream. Output goes back through `send`.
 *
 * Nothing here knows about sockets or keys. The local API, the session opener and the stream
 * source are PORTS, so the tests drive it with fakes and the service wires the real ones.
 */
import { remoteModelGuard, remoteTitleGuard, remotePromptGuard, remotePromptAuditDetail, remotePromptSentence } from './remote-prompt-guard'
import { SESSION_OPEN_REFUSE_CODES, MAX_PLAINTEXT_BYTES, type SessionOpenRefuseCode } from './wire'
import { cleanHeaders, decide, FLEET_FILTERED_PATHS, filterFleetEventData, isJsonResponse, neutralizeEventData, neutralizeJson, neutralizesBody, filterFleetVerbs, SESSION_OPEN_PATH, topicEventFilter, topicPath, topicTextRule, type RemoteScope } from './routes'

export interface LocalResponse { status: number; headers: Record<string, string>; body: Uint8Array }
export interface LocalApi { fetch(method: string, path: string, headers: Record<string, string>, body: Uint8Array | undefined): Promise<LocalResponse> }
/** One event of a local SSE stream: `d` the joined `data:` lines, `e` the `event:` name (absent = `message`), `lid` the `id:`. */
export interface StreamEvent { d: string; e?: string; lid?: string }
export type StreamSource = (path: string, onData: (event: StreamEvent) => void, onEnd: () => void) => () => void

/**
 * `evt.data` on the wire (V1V.8 decision, §4.3 leaves it to the app): ALWAYS an object `{d, e?, lid?}` —
 * `d` the SSE `data:` payload (a string, usually JSON), `e` the SSE event name when the stream named one
 * (a reader treats an absent `e` as `message`), `lid` the SSE `id:` when present. A refusal is
 * `{error}` with `end: true`; the end of a stream is `{t:'evt', id, end: true}` with no data.
 */
export function evtData(ev: StreamEvent): { d: string; e?: string; lid?: string } {
  return { d: ev.d, ...(ev.e && ev.e !== 'message' ? { e: ev.e } : {}), ...(ev.lid !== undefined ? { lid: ev.lid } : {}) }
}

export interface SessionOpenRequest {
  idempotencyKey: string; projectId: string; worktreeId?: string; harness: string; model?: string
  permissionMode?: 'plan' | 'ask' | 'accept-edits' | 'bypass'; prompt?: string; title?: string
  attachments?: { name: string; mime: string; data: string }[]
}
export type SessionOpenOutcome =
  | { ok: true; sessionId: string; harness: string; model: string; permissionMode: string; clamped: boolean; state: string }
  | { ok: false; code: SessionOpenRefuseCode; reason: string }

export interface BoxPorts {
  local: LocalApi
  stream: StreamSource
  /** Is "Accept sessions requested from afar" on? Kept on the machine; never settable through the tunnel. */
  remoteSessions: () => boolean | Promise<boolean>
  openSession: (req: SessionOpenRequest, viewer: { viewerId: string; label: string }) => Promise<SessionOpenOutcome>
  /** The machine's word to the relay, content-free (§3.3). */
  audit: (outcome: 'opened' | 'refused', extra: { code?: SessionOpenRefuseCode; harness?: string; /** Content-free: `l4:<class>, line N`. */ detail?: string }) => void
  now?: () => number
  /** This machine's own log, content-free (L-4 refusals: class and line, never the text). */
  log?: (line: string) => void
  /** Logged by the host when a stream event was too large for one frame (content-free: topic and size). */
  truncated?: (info: { topic: string; bytes: number }) => void
}

const MAX_REQ_BODY = 8 * 1024 * 1024 + 64 * 1024
const MAX_PROMPT = 64 * 1024
const MAX_ATTACH = 8 * 1024 * 1024
export const MAX_SUBS = 8
const IDEMPOTENCY_MS = 24 * 60 * 60_000
const OPEN_KEYS = new Set(['idempotencyKey', 'projectId', 'worktreeId', 'harness', 'model', 'permissionMode', 'prompt', 'attachments', 'title'])
const MODES = ['plan', 'ask', 'accept-edits', 'bypass']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IDENT = /^[A-Za-z0-9_.:-]{1,128}$/
const HARNESS = /^[a-z0-9][a-z0-9-]{0,31}$/

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'))
const json = (status: number, body: unknown) => ({ status, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) })

/** The closed body of §4.1: anything outside it (a cwd, a command, an account) is `invalid`. */
export function parseSessionOpen(body: unknown): SessionOpenRequest | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const o = body as Record<string, unknown>
  for (const k of Object.keys(o)) if (!OPEN_KEYS.has(k)) return null
  if (typeof o.idempotencyKey !== 'string' || !UUID.test(o.idempotencyKey)) return null
  if (typeof o.projectId !== 'string' || !IDENT.test(o.projectId)) return null
  if (typeof o.harness !== 'string' || !HARNESS.test(o.harness)) return null
  if (o.worktreeId !== undefined && (typeof o.worktreeId !== 'string' || !IDENT.test(o.worktreeId))) return null
  if (o.model !== undefined && (typeof o.model !== 'string' || o.model.length > 128)) return null // charset and a leading `-` are the L-4 model guard's, in the box (it audits)
  if (o.permissionMode !== undefined && !MODES.includes(o.permissionMode as string)) return null
  if (o.prompt !== undefined && (typeof o.prompt !== 'string' || Buffer.byteLength(o.prompt) > MAX_PROMPT)) return null
  if (o.title !== undefined && (typeof o.title !== 'string' || o.title.length > 120)) return null
  if (o.attachments !== undefined) {
    if (!Array.isArray(o.attachments) || o.attachments.length > 16) return null
    let total = 0
    for (const a of o.attachments) {
      if (!a || typeof a !== 'object') return null
      const x = a as Record<string, unknown>
      if (Object.keys(x).some((k) => !['name', 'mime', 'data'].includes(k)) || typeof x.name !== 'string' || typeof x.mime !== 'string' || typeof x.data !== 'string') return null
      if (x.name.length > 200 || /[\\/\u0000-\u001f]/.test(x.name) || x.mime.length > 100) return null
      total += Math.floor(x.data.length * 3 / 4)
    }
    if (total > MAX_ATTACH) return null
  }
  return o as unknown as SessionOpenRequest
}

export class Box {
  private subs = new Map<string, () => void>()
  private idem = new Map<string, { at: number; res: { status: number; body: unknown } }>()
  /** How many stream events were too large for one frame and were reported as `{truncated}` instead. */
  truncated = 0
  constructor(
    private readonly ports: BoxPorts,
    private readonly viewer: { viewerId: string; label: string; scope: RemoteScope; /** Defence in depth: both given and different = not the owner. */ userId?: string; ownerUserId?: string },
    /** Plaintext out (already a JSON message); the channel seals and chunks it. */
    private readonly send: (message: Record<string, unknown>) => void,
  ) {}

  /** Called when the channel ends (any reason): live streams stop with it. */
  dispose(): void { for (const stop of this.subs.values()) stop(); this.subs.clear() }

  async handle(plaintext: Uint8Array): Promise<void> {
    let m: Record<string, unknown>
    try { m = JSON.parse(new TextDecoder().decode(plaintext)) as Record<string, unknown> } catch { return }
    if (!m || typeof m !== 'object') return
    const id = typeof m.id === 'string' && m.id.length > 0 && m.id.length <= 64 ? m.id : null
    switch (m.t) {
      case 'req': if (id) await this.request(id, m); return
      case 'sub': if (id) this.subscribe(id, m); return
      case 'unsub': if (id) { this.subs.get(id)?.(); this.subs.delete(id) } return
      default: return // `bye` and unknown types: nothing to do, a tolerant reader
    }
  }

  private reply(id: string, status: number, headers: Record<string, string>, body: Uint8Array): void {
    if (body.length <= MAX_PLAINTEXT_BYTES * 0.7) {
      this.send({ t: 'res', id, status, headers, ...(body.length ? { body: b64(body) } : {}), more: false })
      return
    }
    // Chunk so every sealed frame stays under the relay's ceiling (base64 inflates by 4/3).
    const size = Math.floor(MAX_PLAINTEXT_BYTES * 0.7)
    this.send({ t: 'res', id, status, headers, more: true })
    for (let i = 0, seq = 0; i < body.length; i += size, seq++) this.send({ t: 'chunk', id, seq, data: b64(body.slice(i, i + size)), end: i + size >= body.length })
  }

  private async request(id: string, m: Record<string, unknown>): Promise<void> {
    const method = typeof m.method === 'string' ? m.method : ''
    const path = typeof m.path === 'string' ? m.path : ''
    let raw: Uint8Array | undefined
    if (typeof m.body === 'string') {
      if (m.body.length > MAX_REQ_BODY * 1.4) return void this.refuse(id, 400, 'invalid')
      raw = unb64(m.body)
    }
    let parsed: unknown
    if (raw && raw.length) { try { parsed = JSON.parse(new TextDecoder().decode(raw)) } catch { parsed = undefined } }
    const d = decide(method, path, parsed, this.viewer.scope)
    if (!d.allow) {
      if (method.toUpperCase() === 'POST' && path.split('?')[0] === SESSION_OPEN_PATH && d.status === 403) this.ports.audit('refused', { code: 'not_allowed' })
      return void this.refuse(id, d.status, d.code)
    }
    if (d.route.virtual === 'session.open') return void (await this.sessionOpen(id, parsed))
    // L-4: the composer's `prompt` verb and the free text of `approve` from afar are held to the same guard as session.open.
    if (d.route.path === '/api/fleet/act' && parsed && typeof parsed === 'object') {
      const b = parsed as Record<string, unknown>
      const verb = b.action === 'prompt' ? 'prompt' : b.action === 'approve' ? 'approve' : ''
      // B3: a remote `prompt` may not name an outbox record to discard (`supersedes`); it never reaches the local handler.
      if (verb === 'prompt' && 'supersedes' in b) {
        this.ports.log?.('[remote-prompt] refused invalid (l4:supersedes) path=prompt')
        const r = json(200, { ok: false, reason: 'invalid' })
        return this.reply(id, 200, r.headers, r.body)
      }
      if (verb) {
        // A text that is not a string is never forwarded (the local handler would throw on it); `approve` may have none.
        if (b.text !== undefined && typeof b.text !== 'string' || verb === 'prompt' && typeof b.text !== 'string') {
          this.ports.log?.(`[remote-prompt] refused invalid (l4:type) path=${verb}`)
          return void this.refuse(id, 400, 'invalid')
        }
        if (typeof b.text === 'string') {
          const harness = await this.harnessOf(typeof b.id === 'string' ? b.id : '')
          const g = remotePromptGuard(harness, b.text, verb === 'prompt' ? 'composer' : 'answer')
          if (!g.ok) {
            this.ports.log?.(`[remote-prompt] refused invalid (${remotePromptAuditDetail(g.code, g.line)}) path=${verb} harness=${harness || '-'}`)
            const r = json(200, { ok: false, reason: 'remote_command_trigger', message: remotePromptSentence(g.code) })
            return this.reply(id, 200, r.headers, r.body)
          }
          raw = new TextEncoder().encode(JSON.stringify({ ...b, text: g.text }))
        }
      }
    }
    try {
      const r = await this.ports.local.fetch(d.route.method, d.path, cleanHeaders(m.headers), raw)
      const pathname = d.path.split('?')[0]!
      if (r.status === 200 && r.body.length > 0 && FLEET_FILTERED_PATHS.includes(pathname)) {
        try {
          const filtered = new TextEncoder().encode(JSON.stringify(filterFleetVerbs(JSON.parse(new TextDecoder().decode(r.body)))))
          return this.reply(id, r.status, r.headers, filtered)
        } catch { return this.refuse(id, 502, 'unavailable') }
      }
      const rule = neutralizesBody(d.route.method, pathname)
      if (rule && r.status === 200 && r.body.length > 0 && isJsonResponse(r.headers)) {
        try { return this.reply(id, r.status, r.headers, new TextEncoder().encode(JSON.stringify(neutralizeJson(JSON.parse(new TextDecoder().decode(r.body)), false, rule)))) } catch { return this.refuse(id, 502, 'unavailable') }
      }
      this.reply(id, r.status, r.headers, r.body)
    } catch {
      this.refuse(id, 502, 'unavailable')
    }
  }

  /** The harness of a session, from this machine's own fleet list; unknown = '' (the guard then reads STRICT). */
  private async harnessOf(sessionId: string): Promise<string> {
    try {
      const r = await this.ports.local.fetch('GET', '/api/fleet', {}, undefined)
      const list = (JSON.parse(new TextDecoder().decode(r.body)) as { sessions?: { id?: unknown; harness?: unknown }[] }).sessions
      const row = Array.isArray(list) ? list.find((s) => s.id === sessionId) : undefined
      return typeof row?.harness === 'string' ? row.harness : ''
    } catch { return '' }
  }

  private refuse(id: string, status: number, code: string): void {
    const r = json(status, { error: code })
    this.reply(id, status, r.headers, r.body)
  }

  private async sessionOpen(id: string, body: unknown): Promise<void> {
    const refused = (status: number, code: SessionOpenRefuseCode, reason: string, harness?: string, detail?: string) => {
      this.ports.audit('refused', { code, ...(harness ? { harness } : {}), ...(detail ? { detail } : {}) })
      const r = json(status, { error: code, reason })
      this.reply(id, status, r.headers, r.body)
    }
    let req = parseSessionOpen(body)
    if (!req) return refused(400, 'invalid', 'The request is not in the form this machine accepts.')
    // A personal machine opens sessions for its owner ONLY — not an org member, not an Admin. The handshake already
    // refuses another person's device; this repeats it where the session would actually start.
    // Fails CLOSED: a viewer whose user or whose owner is not known is not the owner.
    if (!this.viewer.userId || !this.viewer.ownerUserId || this.viewer.userId !== this.viewer.ownerUserId) return refused(403, 'not_allowed', 'Only the owner of this computer can open sessions on it.', req.harness)
    // The switch is checked before anything else is looked at, and it only ever narrows what reading allows.
    if (!(await this.ports.remoteSessions())) return refused(403, 'remote_sessions_off', 'This computer is not accepting sessions requested from afar.', req.harness)
    if (req.attachments !== undefined) return refused(400, 'invalid', 'Attachments are not accepted for a session opened from afar.', req.harness)
    // L-4: a title is refused, never cleaned, when it carries control, bidi or a line break.
    if (req.title !== undefined) {
      const t = remoteTitleGuard(req.title)
      if (!t.ok) {
        this.ports.log?.(`[remote-prompt] refused invalid (${remotePromptAuditDetail(t.code, t.line)}) path=open-title harness=${req.harness}`)
        return refused(400, 'invalid', remotePromptSentence(t.code), req.harness, remotePromptAuditDetail(t.code, t.line))
      }
    }
    // L-4 r3: a model becomes the argv element after `--model`; one starting with `-` is read as a FLAG by yargs CLIs.
    if (req.model !== undefined && !remoteModelGuard(req.model)) {
      this.ports.log?.(`[remote-prompt] refused invalid (l4:model) path=open-model harness=${req.harness}`)
      return refused(400, 'invalid', 'The model name is not accepted from afar.', req.harness, 'l4:model')
    }
    // L-4: a prompt from afar never starts an assistant command; what is delivered is the normalized text.
    if (req.prompt !== undefined) {
      const g = remotePromptGuard(req.harness, req.prompt, 'open')
      if (!g.ok) this.ports.log?.(`[remote-prompt] refused invalid (${remotePromptAuditDetail(g.code, g.line)}) path=open harness=${req.harness}`)
      if (!g.ok) return refused(400, 'invalid', remotePromptSentence(g.code), req.harness, remotePromptAuditDetail(g.code, g.line))
      req = { ...req, prompt: g.text }
    }
    const now = (this.ports.now ?? Date.now)()
    for (const [k, v] of this.idem) if (now - v.at > IDEMPOTENCY_MS) this.idem.delete(k)
    const again = this.idem.get(req.idempotencyKey)
    if (again) { const r = json(again.res.status, again.res.body); return this.reply(id, again.res.status, r.headers, r.body) }
    let out: SessionOpenOutcome
    try { out = await this.ports.openSession(req, { viewerId: this.viewer.viewerId, label: this.viewer.label }) } catch { return refused(500, 'invalid', 'This computer could not open the session.', req.harness) }
    if (!out.ok) {
      const status = { remote_sessions_off: 403, unknown_project: 404, harness_missing: 422, busy: 429, invalid: 400, not_allowed: 403 }[out.code]
      if (!(SESSION_OPEN_REFUSE_CODES as readonly string[]).includes(out.code)) return refused(500, 'invalid', 'This computer could not open the session.', req.harness)
      // `busy` is a statement about the moment: a retry after memory frees must be able to succeed, so it is not remembered.
      if (out.code !== 'busy') this.idem.set(req.idempotencyKey, { at: now, res: { status, body: { error: out.code, reason: out.reason } } })
      return refused(status, out.code, out.reason, req.harness)
    }
    const answer = { sessionId: out.sessionId, harness: out.harness, model: out.model, permissionMode: out.permissionMode, clamped: out.clamped, state: out.state }
    this.idem.set(req.idempotencyKey, { at: now, res: { status: 201, body: answer } })
    this.ports.audit('opened', { harness: out.harness })
    const r = json(201, answer)
    this.reply(id, 201, r.headers, r.body)
  }

  private subscribe(id: string, m: Record<string, unknown>): void {
    const path = typeof m.topic === 'string' ? topicPath(m.topic, this.viewer.scope) : null
    if (!path || this.subs.has(id) || this.subs.size >= MAX_SUBS) return void this.send({ t: 'evt', id, data: { error: 'not_allowed' }, end: true })
    const only = topicEventFilter(m.topic as string)
    const stop = this.ports.stream(path, (ev) => {
      if (only && !only.has(ev.e ?? 'message')) return
      if (m.topic === 'fleet') {
        const d = filterFleetEventData(ev.d)
        if (d === null) return
        ev = { ...ev, d }
      } else ev = { ...ev, d: neutralizeEventData(ev.d, topicTextRule(m.topic as string, ev.e)) }
      const message = { t: 'evt', id, data: evtData(ev) }
      // `evt` has no chunking in the contract (only `res` does), so an event that cannot fit one sealed frame is
      // never sent half and never dropped silently: the viewer gets its name, id and size and can re-read it
      // over `http` (e.g. GET /api/fleet), and the machine counts it.
      if (new TextEncoder().encode(JSON.stringify(message)).length > MAX_PLAINTEXT_BYTES) {
        this.truncated++
        this.ports.truncated?.({ topic: m.topic as string, bytes: ev.d.length })
        this.send({ t: 'evt', id, data: { truncated: true, size: ev.d.length, ...(ev.e && ev.e !== 'message' ? { e: ev.e } : {}), ...(ev.lid !== undefined ? { lid: ev.lid } : {}) } })
        return
      }
      this.send(message)
    },() => { this.subs.delete(id); this.send({ t: 'evt', id, end: true }) })
    this.subs.set(id, stop)
  }
}
