/**
 * cloud/tunnel/remote-open.ts — D3's `session.open` carried out on THIS machine (04-runner §2, §4).
 *
 * The box (box.ts) already enforces the closed body, the switch and the idempotency window; this module
 * is the part that touches the machine: it resolves the request's ids against THIS machine's own lists,
 * clamps the permission mode to the local ceiling, and starts the session through the SAME local door a
 * person at the keyboard uses (`POST /api/fleet/new`). It never resolves a path, a command or an account
 * from the request — the closed body has none, and the only directory it ever hands on comes out of the
 * machine's own project list.
 *
 * Pure but for the injected `Machine` port, so the refusals are tested without a server.
 */
import { hasRolePrefix, stripRolePrefix, type CanonicalMode } from '@agentistics/core'
import type { LocalApi, SessionOpenOutcome, SessionOpenRequest } from './box'

/** The ladder of §2, least to most permissive. */
export const MODE_LADDER = ['plan', 'ask', 'accept-edits', 'bypass'] as const
export type LadderMode = (typeof MODE_LADDER)[number]

/** The ladder's word → the app's canonical mode (`ask` is "whatever the harness asks by default"). */
export const LADDER_TO_CANONICAL: Record<LadderMode, CanonicalMode> = {
  plan: 'plan', ask: 'default', 'accept-edits': 'accept-edits', bypass: 'no-questions',
}

/**
 * What a harness does with no flags here, on the ladder. Every harness starts by ASKING, so that is the
 * ceiling for all of them: reading each CLI's own permission configuration to find a more permissive
 * default is not done, and a ceiling this machine cannot read must be the cautious one (§2: never more
 * permissive than the local default). A person who wants a looser remote ceiling raises it by changing
 * this machine's own default, not through the request.
 */
export function localCeiling(_harness: string): LadderMode { return 'ask' }

/** Clamp what the request asked for to the ceiling; `clamped` says so. A stricter request is always honoured. */
export function clampMode(asked: LadderMode | undefined, ceiling: LadderMode): { mode: LadderMode; clamped: boolean } {
  if (!asked) return { mode: ceiling, clamped: false }
  const rank = (m: LadderMode) => MODE_LADDER.indexOf(m)
  return rank(asked) > rank(ceiling) ? { mode: ceiling, clamped: true } : { mode: asked, clamped: false }
}

export interface RemoteOpenPorts {
  local: LocalApi
  /** Read at the moment of each request: a changed ceiling applies to the next one. */
  ceiling?: (harness: string) => LadderMode
  /** Written to this machine's own log (never leaves it): who asked, when, what, outcome. */
  log?: (line: string) => void
  now?: () => number
}

const td = new TextDecoder()
const te = new TextEncoder()
const parse = (b: Uint8Array): unknown => { try { return JSON.parse(td.decode(b)) } catch { return null } }

const refuse = (code: Extract<SessionOpenOutcome, { ok: false }>['code'], reason: string): SessionOpenOutcome => ({ ok: false, code, reason })

export function createRemoteOpener(p: RemoteOpenPorts) {
  return async function openSession(req: SessionOpenRequest, viewer: { viewerId: string; label: string }): Promise<SessionOpenOutcome> {
    const log = (outcome: string) => p.log?.(`[remote-session] ${new Date((p.now ?? Date.now)()).toISOString()} viewer=${viewer.viewerId} (${viewer.label}) harness=${req.harness} project=${req.projectId} asked=${req.permissionMode ?? '-'} → ${outcome}`)
    const done = (o: SessionOpenOutcome, extra: string): SessionOpenOutcome => { log(o.ok ? `opened ${extra}` : `refused ${o.code}`); return o }

    // A worktree id names a path inside the project; this machine offers no worktree list over the tunnel, so none is resolvable.
    if (req.worktreeId !== undefined) return done(refuse('unknown_project', 'This computer does not know that worktree.'), '')

    // 1. the project: an id from THIS machine's own list, never a path.
    const list = parse((await p.local.fetch('GET', '/api/projects-list', {}, undefined).catch(() => ({ status: 502, headers: {}, body: new Uint8Array() }))).body)
    const project = Array.isArray(list)
      ? (list as { path?: unknown; encodedDir?: unknown }[]).find((e) => typeof e.encodedDir === 'string' && e.encodedDir !== '' && e.encodedDir === req.projectId && typeof e.path === 'string' && e.path.startsWith('/'))
      : undefined
    if (!project) return done(refuse('unknown_project', 'This computer does not know that project.'), '')

    // 2. the harness: installed and startable HERE (a harness outside the spawnable set is simply absent from the list).
    const opts = parse((await p.local.fetch('GET', `/api/fleet/new?harness=${encodeURIComponent(req.harness)}`, {}, undefined).catch(() => ({ status: 502, headers: {}, body: new Uint8Array() }))).body) as { harnesses?: { id?: unknown; installed?: unknown }[] } | null
    const harness = opts?.harnesses?.find((h) => h.id === req.harness && h.installed !== false)
    if (!harness) return done(refuse('harness_missing', 'That assistant is not installed or not signed in on this computer.'), '')

    // 3. the permission ceiling.
    const ceiling = (p.ceiling ?? localCeiling)(req.harness)
    const { mode, clamped } = clampMode(req.permissionMode, ceiling)

    // 4. start it through the same door a person at the keyboard uses. No account, no cwd from the request, nothing else.
    // Control characters (a newline, an escape) never reach a label: it is drawn in terminals and typed into panes.
    const clean = (t: string) => t.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
    // B9: a session opened from afar never gets a role from its title — the local door reads a leader prefix as `role: leader`,
    // so the prefix is stripped here (the rest of the title is kept) and the session opens as a normal one.
    // Strip on the FINAL label, after the inner clean, until no prefix is left (control characters between prefixes collapse to spaces first).
    let titled = req.title ? clean(req.title) : ''
    for (let i = 0; i < 200 && hasRolePrefix(titled); i++) titled = clean(stripRolePrefix(titled))
    const label = (titled && !hasRolePrefix(titled) && titled) || clean(`Remote · ${viewer.label}`) || 'Remote'
    const body = {
      harness: req.harness, cwd: project.path as string, label,
      // `busy` must mean NOT started: a refused spawn is never queued to start by itself later.
      queue: false,
      ...(req.prompt ? { prompt: req.prompt } : {}),
      ...(req.model ? { model: req.model } : {}),
      ...(LADDER_TO_CANONICAL[mode] !== 'default' ? { mode: LADDER_TO_CANONICAL[mode] } : {}),
    }
    let res
    try { res = await p.local.fetch('POST', '/api/fleet/new', { 'content-type': 'application/json' }, te.encode(JSON.stringify(body))) } catch { return done(refuse('busy', 'This computer could not start the session right now.'), '') }
    const out = parse(res.body) as { ok?: boolean; id?: string; code?: string; message?: string; queued?: unknown } | null
    if (res.status === 409 || res.status === 429 || out?.queued) return done(refuse('busy', 'This computer has no room for another session right now.'), '')
    if (!out?.ok || !out.id) {
      // The local door's own `message` can name a path or a command; it stays in the local log and never travels (§4.2 codes only).
      if (typeof out?.message === 'string') log(`local refusal: ${out.message.slice(0, 300)}`)
      // A refusal of the request's own content (a model the harness does not offer, a mode it cannot honour) is the request's fault.
      return res.status >= 500 || res.status === 429
        ? done(refuse('busy', 'This computer could not start the session right now.'), '')
        : done(refuse('invalid', 'This computer could not open the session as asked.'), '')
    }
    return done({ ok: true, sessionId: out.id, harness: req.harness, model: req.model ?? '', permissionMode: mode, clamped, state: 'starting' }, `session=${out.id} applied=${mode}${clamped ? ' (clamped)' : ''}`)
  }
}
