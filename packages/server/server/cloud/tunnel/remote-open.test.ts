// V1V.15 · the machine side of `session.open` (04-runner §2, §4, §8): the ceiling, the ids resolved only against THIS
// machine's own lists, every refusal, the owner-only rule, the machine-side fleet filter and the switch's default.
import { describe, expect, test } from 'bun:test'
import { Box, type BoxPorts, type LocalApi, type SessionOpenRequest } from './box'
import { clampMode, createRemoteOpener, LADDER_TO_CANONICAL, localCeiling, type LadderMode } from './remote-open'
import { filterFleetVerbs, REMOTE_FLEET_VERBS, SESSION_OPEN_PATH } from './routes'

const enc = new TextEncoder()
const UUID = '0b6f3c1e-1111-4222-8333-444455556666'
const json = (status: number, body: unknown) => ({ status, headers: { 'content-type': 'application/json' }, body: enc.encode(JSON.stringify(body)) })

function machine(over: { projects?: unknown; harnesses?: unknown; spawn?: (b: Record<string, unknown>) => ReturnType<typeof json> } = {}) {
  const spawned: Record<string, unknown>[] = []
  const logs: string[] = []
  const local: LocalApi = {
    async fetch(method, path, _h, body) {
      if (path === '/api/projects-list') return json(200, over.projects ?? [{ name: 'app', path: '/home/u/app', encodedDir: '-home-u-app', sessionCount: 2 }, { name: 'x', path: '/home/u/x', encodedDir: '', sessionCount: 1 }])
      if (path.startsWith('/api/fleet/new') && method === 'GET') return json(200, over.harnesses ?? { harnesses: [{ id: 'claude', installed: true }, { id: 'codex', installed: false }] })
      if (path === '/api/fleet/new' && method === 'POST') {
        const b = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>
        spawned.push(b)
        return over.spawn ? over.spawn(b) : json(200, { ok: true, id: 'sess-1', message: 'started' })
      }
      return json(404, {})
    },
  }
  const open = createRemoteOpener({ local, log: (l) => logs.push(l) })
  return { open, spawned, logs, local }
}
const req = (x: Partial<SessionOpenRequest> = {}): SessionOpenRequest => ({ idempotencyKey: UUID, projectId: '-home-u-app', harness: 'claude', ...x })
const viewer = { viewerId: 'v1', label: 'phone' }

describe('the permission ceiling (§2)', () => {
  test('never more permissive than the local default; stricter is always honoured', () => {
    const c = localCeiling('claude')
    expect(c).toBe('ask')
    expect(clampMode('bypass', c)).toEqual({ mode: 'ask', clamped: true })
    expect(clampMode('accept-edits', c)).toEqual({ mode: 'ask', clamped: true })
    expect(clampMode('plan', c)).toEqual({ mode: 'plan', clamped: false })
    expect(clampMode(undefined, c)).toEqual({ mode: 'ask', clamped: false })
    for (const m of ['plan', 'ask', 'accept-edits', 'bypass'] as LadderMode[]) expect(clampMode(m, 'bypass')).toEqual({ mode: m, clamped: false })
  })
  test('a clamped request starts at the ceiling and says so; a harness with its own ceiling is read per request', async () => {
    const m = machine()
    const out = await m.open(req({ permissionMode: 'bypass' }), viewer)
    expect(out).toMatchObject({ ok: true, sessionId: 'sess-1', permissionMode: 'ask', clamped: true })
    expect(m.spawned[0]!.mode).toBeUndefined() // ask = the harness's own default: nothing is passed
    const loose = createRemoteOpener({ local: m.local, ceiling: (h) => (h === 'claude' ? 'accept-edits' : 'ask') })
    expect(await loose(req({ permissionMode: 'bypass' }), viewer)).toMatchObject({ ok: true, permissionMode: 'accept-edits', clamped: true })
    expect(m.spawned[1]!.mode).toBe(LADDER_TO_CANONICAL['accept-edits'])
    await m.open(req({ permissionMode: 'plan' }), viewer)
    expect(m.spawned.at(-1)!.mode).toBe('plan')
  })
})

describe('session.open on the machine (§4.2)', () => {
  test('opens through the local door with the project path from the machine\'s own list, no account, no request path', async () => {
    const m = machine()
    const out = await m.open(req({ prompt: 'hi', model: 'opus', title: 'T' }), viewer)
    expect(out.ok).toBe(true)
    expect(m.spawned[0]).toEqual({ harness: 'claude', cwd: '/home/u/app', label: 'T', prompt: 'hi', model: 'opus' })
    expect(Object.keys(m.spawned[0]!)).not.toContain('account')
  })
  test('unknown project / an empty encodedDir / a worktree → unknown_project; nothing is started', async () => {
    const m = machine()
    for (const x of [{ projectId: 'nope' }, { projectId: '' }, { worktreeId: 'w1' }]) {
      expect(await m.open(req(x as Partial<SessionOpenRequest>), viewer)).toMatchObject({ ok: false, code: 'unknown_project' })
    }
    expect(m.spawned).toHaveLength(0)
  })
  test('a harness not installed, or outside the startable set (frozen/not allowed), → harness_missing', async () => {
    const m = machine()
    expect(await m.open(req({ harness: 'codex' }), viewer)).toMatchObject({ ok: false, code: 'harness_missing' })
    expect(await m.open(req({ harness: 'kimi' }), viewer)).toMatchObject({ ok: false, code: 'harness_missing' })
    expect(m.spawned).toHaveLength(0)
  })
  test('no room (queued / memory budget) → busy; a refused request → invalid', async () => {
    expect(await machine({ spawn: () => json(409, { ok: false, code: 'memory_budget', message: 'full' }) }).open(req(), viewer)).toMatchObject({ ok: false, code: 'busy' })
    expect(await machine({ spawn: () => json(200, { ok: true, id: 's', queued: { id: 'q', position: 1 }, message: 'q' }) }).open(req(), viewer)).toMatchObject({ ok: false, code: 'busy' })
    expect(await machine({ spawn: () => json(200, { ok: false, message: 'model not offered' }) }).open(req({ model: 'zzz' }), viewer)).toMatchObject({ ok: false, code: 'invalid' })
  })
  test('the machine keeps its own complete log line (who, when, project, harness, asked, applied) and never the prompt', async () => {
    const m = machine()
    await m.open(req({ prompt: 'TOP-SECRET', permissionMode: 'bypass' }), { viewerId: 'v1', label: 'phone' })
    expect(m.logs[0]).toContain('viewer=v1 (phone)')
    expect(m.logs[0]).toContain('asked=bypass')
    expect(m.logs[0]).toContain('applied=ask (clamped)')
    expect(m.logs[0]).not.toContain('TOP-SECRET')
  })
})

describe('inside the box: the switch, the owner, the fleet', () => {
  function rig(over: Partial<BoxPorts>, viewerOver: { userId?: string; ownerUserId?: string } = {}) {
    const sent: Record<string, unknown>[] = []
    const audits: unknown[] = []
    const m = machine()
    const ports: BoxPorts = { local: m.local, stream: () => () => {}, remoteSessions: () => false, openSession: m.open, audit: (o, e) => audits.push({ o, ...e }), ...over }
    const box = new Box(ports, { viewerId: 'v1', label: 'phone', scope: 'interact', ...viewerOver }, (x) => sent.push(x))
    const call = (x: unknown) => box.handle(enc.encode(JSON.stringify(x)))
    const body = Buffer.from(JSON.stringify(req())).toString('base64')
    return { sent, audits, call, body, m }
  }
  test('switch off (the default) → 403 remote_sessions_off with the sentence; nothing starts', async () => {
    const r = rig({})
    await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: r.body })
    expect(r.sent[0]).toMatchObject({ status: 403 })
    const answer = JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString()) as { error: string; reason: string }
    expect(answer.error).toBe('remote_sessions_off')
    expect(answer.reason).toBe('This computer is not accepting sessions requested from afar.')
    expect(r.m.spawned).toHaveLength(0)
    expect(r.audits).toEqual([{ o: 'refused', code: 'remote_sessions_off', harness: 'claude' }])
  })
  test('another person (an org member, even an admin) is refused not_allowed; the owner opens', async () => {
    const other = rig({ remoteSessions: () => true }, { userId: 'admin-1', ownerUserId: 'owner-1' })
    await other.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: other.body })
    expect(other.sent[0]).toMatchObject({ status: 403 })
    expect(other.m.spawned).toHaveLength(0)
    expect(other.audits).toEqual([{ o: 'refused', code: 'not_allowed', harness: 'claude' }])
    const owner = rig({ remoteSessions: () => true }, { userId: 'owner-1', ownerUserId: 'owner-1' })
    await owner.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: owner.body })
    expect(owner.sent[0]).toMatchObject({ status: 201 })
  })
  test('/api/fleet carries only the verbs T3 lets through, and no attach command', async () => {
    const fleet = { attention: 1, sessions: [{ id: 'a', attachCommand: 'agentop session attach a', verbs: [{ action: 'prompt', enabled: true }, { action: 'kill', enabled: true }, { action: 'approve', enabled: false }, { action: 'interrupt', enabled: true }, { action: 'rename', enabled: true }, { action: 'reopen', enabled: true }] }] }
    const r = rig({ local: { async fetch() { return json(200, fleet) } } })
    await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/fleet' })
    const out = JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString()) as typeof fleet
    expect(out.sessions[0]!.verbs.map((v) => v.action)).toEqual(['prompt', 'approve', 'interrupt'])
    expect(out.sessions[0]).not.toHaveProperty('attachCommand')
    expect(out.attention).toBe(1)
  })
  test('filterFleetVerbs leaves a body that is not a fleet untouched', () => {
    expect(filterFleetVerbs({ x: 1 })).toEqual({ x: 1 })
    expect(filterFleetVerbs(null)).toBeNull()
    expect([...REMOTE_FLEET_VERBS]).toEqual(['prompt', 'approve', 'interrupt'])
  })
})
