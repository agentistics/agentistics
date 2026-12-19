import { hasRolePrefix } from '@agentistics/core'
// V1V.15 · the machine side of `session.open` (04-runner §2, §4, §8): the ceiling, the ids resolved only against THIS
// machine's own lists, every refusal, the owner-only rule, the machine-side fleet filter and the switch's default.
import { describe, expect, test } from 'bun:test'
import { Box, type BoxPorts, type LocalApi, type SessionOpenRequest } from './box'
import { clampMode, createRemoteOpener, LADDER_TO_CANONICAL, localCeiling, type LadderMode } from './remote-open'
import { filterFleetVerbs, IDENTIFIER_FIELDS, neutralizeJson, REMOTE_FLEET_VERBS, SESSION_OPEN_PATH } from './routes'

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
    expect(m.spawned[0]).toEqual({ harness: 'claude', cwd: '/home/u/app', label: 'T', queue: false, prompt: 'hi', model: 'opus' })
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
  test('the remote door never queues: the spawn carries queue:false, and a local refusal text never travels', async () => {
    const m = machine({ spawn: () => json(400, { ok: false, message: 'cwd /home/u/secret does not exist' }) })
    const out = await m.open(req(), viewer)
    expect(m.spawned[0]!.queue).toBe(false)
    expect(out).toMatchObject({ ok: false, code: 'invalid' })
    expect(JSON.stringify(out)).not.toContain('/home/u/secret')
  })
  test('control characters in the title never reach the label', async () => {
    const m = machine()
    await m.open(req({ title: 'a\u001b[31mb\nc\u0007' }), viewer)
    expect(m.spawned[0]!.label).toBe('a [31mb c')
  })
  test('B9: a leader-prefixed title never makes a leader — the prefix is stripped, the rest kept, an empty rest falls back', async () => {
    const m = machine()
    await m.open(req({ title: '[ LÍDER ] - Meu trabalho' }), viewer)
    await m.open(req({ title: '[ LEADER ] - [ LEADER ] - x' }), viewer)
    await m.open(req({ title: '[ LÍDER ]' }), viewer)
    expect(m.spawned.map((b) => b.label)).toEqual(['Meu trabalho', 'x', 'Remote · phone'])
    for (const b of m.spawned) expect(hasRolePrefix(String(b.label))).toBe(false)
  })
  test('B9 (r2): the prefix repeated 5, 10 and up to 120 characters, mixed PT/EN and with controls between, never makes a leader (real planFleetSpawn)', async () => {
    const { planFleetSpawn } = await import('../../sessions/fleet-spawn')
    const rep = (p: string, n: number) => p.repeat(n)
    const titles = [
      rep('[LEADER]', 5) + ' x', rep('[ LÍDER ] - ', 10) + 'x', rep('[LIDER]', 9) + ' y',
      rep('[ LEADER ] - [ LÍDER ] - ', 5) + 'z', rep('[L]'.replace('L', 'LEADER') + '\u0007', 8) + 'w',
      rep('[LEADER]', 15), (rep('[ LÍDER ]', 13)).slice(0, 120), rep('[ LEADER ]\n', 11) + 'ok',
    ]
    const m = machine()
    for (const title of titles) await m.open(req({ title }), viewer)
    expect(m.spawned).toHaveLength(titles.length)
    for (const b of m.spawned) {
      expect(hasRolePrefix(String(b.label))).toBe(false)
      const d = planFleetSpawn({ ...b } as never, [{ id: 'claude', supportsModel: true, efforts: [] }])
      expect(d.ok && d.plan.role).not.toBe('leader')
    }
    expect(m.spawned.map((b) => b.label)).toEqual(['x', 'x', 'y', 'z', 'w', 'Remote · phone', 'Remote · phone', 'ok'])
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
    const box = new Box(ports, { viewerId: 'v1', label: 'phone', scope: 'interact', userId: 'owner-1', ownerUserId: 'owner-1', ...viewerOver }, (x) => sent.push(x))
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
  test('a viewer with no userId or no ownerUserId is refused (fails closed)', async () => {
    for (const v of [{ userId: undefined }, { ownerUserId: undefined }, { userId: undefined, ownerUserId: undefined }]) {
      const r = rig({ remoteSessions: () => true }, v as { userId?: string; ownerUserId?: string })
      await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: r.body })
      expect(r.sent[0]).toMatchObject({ status: 403 })
      expect(r.m.spawned).toHaveLength(0)
    }
  })
  test('attachments are refused, not silently dropped', async () => {
    const r = rig({ remoteSessions: () => true })
    const body = Buffer.from(JSON.stringify(req({ attachments: [{ name: 'a.png', mime: 'image/png', data: 'AAAA' }] }))).toString('base64')
    await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body })
    expect(r.sent[0]).toMatchObject({ status: 400 })
    expect(r.m.spawned).toHaveLength(0)
  })
  test('a busy refusal is not remembered under the idempotency key: the retry can start', async () => {
    let full = true
    const m = machine({ spawn: () => (full ? json(409, { ok: false, code: 'memory_budget' }) : json(200, { ok: true, id: 'sess-2' })) })
    const r = rig({ remoteSessions: () => true, openSession: m.open })
    await r.call({ t: 'req', id: '1', method: 'POST', path: SESSION_OPEN_PATH, body: r.body })
    expect(r.sent[0]).toMatchObject({ status: 429 })
    full = false
    await r.call({ t: 'req', id: '2', method: 'POST', path: SESSION_OPEN_PATH, body: r.body })
    expect(r.sent[1]).toMatchObject({ status: 201 })
  })
  const verb = (a: string) => ({ action: a, enabled: true })
  const catalog = [[verb('prompt'), verb('kill'), verb('rename'), verb('reopen'), verb('approve')], [verb('reopen')]]
  const compact = { sessions: [{ id: 'a', verbKey: 0 }, { id: 'b', verbKey: 1 }], verbCatalog: catalog }
  const actionsOf = (b: unknown) => (b as { verbCatalog: { action: string }[][] }).verbCatalog.map((set) => set.map((v) => v.action))
  test('compact-v1 on /api/fleet and the closed list: the catalogue is filtered, indices stay valid', async () => {
    for (const path of ['/api/fleet?format=compact-v1', '/api/fleet/closed?limit=5&format=compact-v1']) {
      const r = rig({ local: { async fetch() { return json(200, compact) } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path })
      const out = JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString())
      expect(actionsOf(out)).toEqual([['prompt', 'approve'], []])
      expect(out.sessions.map((s: { verbKey: number }) => s.verbKey)).toEqual([0, 1])
    }
  })
  test('unparseable 200 on /api/fleet and /api/fleet/closed → 502, never raw bytes', async () => {
    for (const path of ['/api/fleet', '/api/fleet/closed']) {
      const r = rig({ local: { async fetch() { return { status: 200, headers: {}, body: enc.encode('<html>not json') } } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path })
      expect(r.sent[0]).toMatchObject({ status: 502 })
    }
  })
  test('the fleet stream: snapshot and delta are filtered; a non-JSON event is dropped', () => {
    const sent: Record<string, unknown>[] = []
    let push: (e: { d: string; e?: string }) => void = () => {}
    const m = machine()
    const ports: BoxPorts = { local: m.local, stream: (_p, on) => { push = on; return () => {} }, remoteSessions: () => true, openSession: m.open, audit: () => {} }
    const box = new Box(ports, { viewerId: 'v1', label: 'p', scope: 'interact', userId: 'o', ownerUserId: 'o' }, (x) => sent.push(x))
    void box.handle(enc.encode(JSON.stringify({ t: 'sub', id: 's1', topic: 'fleet' })))
    push({ e: 'snapshot', d: JSON.stringify({ seq: 1, ...compact }) })
    push({ e: 'delta', d: JSON.stringify({ seq: 2, upsert: { sessions: compact.sessions, verbCatalog: catalog } }) })
    push({ e: 'snapshot', d: 'not json' })
    expect(sent).toHaveLength(2)
    const snap = JSON.parse((sent[0]!.data as { d: string }).d)
    const delta = JSON.parse((sent[1]!.data as { d: string }).d)
    expect(actionsOf(snap)).toEqual([['prompt', 'approve'], []])
    expect(actionsOf(delta.upsert)).toEqual([['prompt', 'approve'], []])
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
  const BIDI = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x200e, 0x200f, 0x061c].map((n) => String.fromCodePoint(n))
  test('MÉDIO-1: a viewer never receives bidi/control characters in a fleet row or a project list (the stored value is untouched)', async () => {
    for (const c of BIDI) {
      const hostile = `atlas${c}gnp.exe -- session kill --all`
      const row = { id: 'a', title: `t${c}x`, project: hostile, cwd: `/home/u/${hostile}`, projectRoot: `/home/u/${hostile}`, verbs: [] }
      const stored = JSON.stringify({ sessions: [row] })
      const r = rig({ local: { async fetch(_m, path) { return path === '/api/fleet' ? json(200, { sessions: [row] }) : json(200, [{ name: hostile, path: `/home/u/${hostile}`, encodedDir: `-home-u-atlas${c}`, sessionCount: 1 }]) } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/fleet' })
      await r.call({ t: 'req', id: '2', method: 'GET', path: '/api/projects-list' })
      expect(Buffer.from(r.sent[0]!.body as string, 'base64').toString()).not.toContain(c)
      const shownList = JSON.parse(Buffer.from(r.sent[1]!.body as string, 'base64').toString()) as { name: string; path: string }[]
      expect(shownList[0]!.name + shownList[0]!.path).not.toContain(c) // the id (encodedDir) alone keeps it
      const fleet = JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString()) as { sessions: typeof row[] }
      expect(fleet.sessions[0]!.project).toBe('atlasgnp.exe -- session kill --all')
      const list = JSON.parse(Buffer.from(r.sent[1]!.body as string, 'base64').toString()) as { name: string; path: string; encodedDir: string }[]
      expect(list[0]!.name).toBe('atlasgnp.exe -- session kill --all')
      expect(list[0]!.encodedDir).toBe(`-home-u-atlas${c}`) // the id is the raw one: session-open matches it against the raw list
      expect(JSON.stringify({ sessions: [row] })).toBe(stored)
    }
  })
  // Every viewer-facing JSON route, every field: no raw bidi reaches the viewer, identifiers stay identical.
  const HOSTILE = String.fromCodePoint(0x202e)
  const dirty = (s: string) => `${s}${HOSTILE}x`
  const fleetRow = () => ({
    id: dirty('sid'), sessionId: dirty('sid2'), conversationId: dirty('conv'), title: dirty('t'), project: dirty('p'), cwd: dirty('/c'), projectRoot: dirty('/r'),
    task: dirty('task'), note: dirty('note'), model: dirty('m'), search: { n: dirty('n'), p: dirty('p') }, approvalLines: [dirty('l1')],
    dialogOptions: [{ n: 1, label: dirty('opt') }], verbs: [], handoffTo: dirty('succ'),
  })
  const fleetBody = () => ({ rows: [fleetRow()], sessions: [fleetRow()], tasks: [dirty('tk')], finishedTasks: [dirty('ft')], view: { groups: [{ key: dirty('gk'), label: dirty('gl'), ids: [dirty('sid')] }] }, remove: [dirty('gone')], order: [dirty('sid')] })
  const routes: [string, string, () => unknown][] = [
    ['fleet without format', '/api/fleet', fleetBody],
    ['fleet compact-v1', '/api/fleet?format=compact-v1', fleetBody],
    ['fleet closed', '/api/fleet/closed', fleetBody],
    ['fleet/new', '/api/fleet/new', () => ({ projects: [{ name: dirty('n'), path: dirty('/p'), encodedDir: dirty('e') }], tasks: [dirty('tk')], newParent: dirty('/np') })],
    ['projects-list', '/api/projects-list', () => [{ name: dirty('n'), path: dirty('/p'), encodedDir: dirty('e'), sessionCount: 1 }]],
    ['live-sessions', '/api/live-sessions', () => ({ liveSessionIds: [dirty('x')], liveProcesses: [{ pid: 1, harness: 'claude', cwd: dirty('/c'), sessionId: dirty('x') }] })],
  ]
  const ID_KEYS = new Set(['id', 'sessionId', 'conversationId', 'parentSessionId', 'parentConversationId', 'encodedDir', 'key', 'ids', 'remove', 'order', 'liveSessionIds', 'handoffTo'])
  /** Every string in `v` that is not under an identifier key must be free of the hostile character; identifiers must keep it. */
  function check(v: unknown, idKey = false, found = { ids: 0, text: 0 }): { ids: number; text: number } {
    if (typeof v === 'string') {
      if (idKey) { expect(v).toContain(HOSTILE); found.ids++ } else { expect(v).not.toContain(HOSTILE); if (v.length > 1) found.text++ }
    } else if (Array.isArray(v)) v.forEach((x) => check(x, idKey, found))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) check(x, ID_KEYS.has(k), found)
    return found
  }
  for (const [name, path, body] of routes) {
    test(`MÉDIO-1/A2: ${name} — no raw bidi in any text field, identifiers untouched`, async () => {
      const r = rig({ local: { async fetch() { return json(200, body()) } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path })
      const out = JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString())
      const found = check(out)
      expect(found.text).toBeGreaterThan(0)
      expect(found.ids).toBeGreaterThan(0)
    })
  }
  // B3: the other viewer-readable GET routes. Text a person or a tool wrote is neutralized; the identifiers a viewer
  // matches or sends back (session ids, group ids, paging tokens) stay byte for byte.
  const ID2 = new Set([...ID_KEYS, 'parentId', 'leaderSessionId', 'authorSessionId', 'qaSessionId', 'before', 'snapshot', 'epoch', 'cursor'])
  /** Walks the answer beside the body the machine produced: an identifier is byte-identical to its source, any other string is free of the hostile character. */
  function check2(v: unknown, src: unknown, idKey = false, found = { ids: 0, text: 0 }): { ids: number; text: number } {
    if (typeof v === 'string') {
      if (idKey) { expect(v).toBe(src as string); if (String(src).includes(HOSTILE)) found.ids++ } else { expect(v).not.toContain(HOSTILE); if (v.length > 1) found.text++ }
    } else if (Array.isArray(v)) v.forEach((x, i) => check2(x, (src as unknown[])[i], idKey, found))
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) check2(x, (src as Record<string, unknown>)[k], ID2.has(k), found)
    return found
  }
  const turn = () => ({ role: 'assistant', text: dirty('hello'), thinking: dirty('th'), system: dirty('sys'), systemRef: dirty('ref'), imagePaths: [dirty('/i.png')], tools: [{ name: dirty('Bash'), detail: dirty('ls'), writes: [dirty('/w')], output: dirty('out'), ref: dirty('toolu_1') }], task: { label: dirty('bg'), running: false }, shell: { command: dirty('cmd'), summary: dirty('s'), running: false, output: { stdout: dirty('o'), stderr: dirty('e') } } })
  const taskRow = () => ({ task: { id: 't-aaaaaaaaaa', title: dirty('Task'), detail: dirty('desc'), status: 'todo', tags: [dirty('tag')], assignee: dirty('who'), comments: [{ id: 'c-bbbbbbbbbb', author: dirty('a'), text: dirty('c'), threadId: 'th-1' }], subtasks: [{ id: 's-cccccccccc', title: dirty('sub'), parentGroupId: 'g-dddddddddd' }], files: [{ id: 'f-eeeeeeeeee', name: dirty('shot.png') }] }, counts: { subtasks: 1 }, harnesses: ['claude'], repos: [dirty('github.com/o/r')], sessions: [{ id: dirty('sid'), conversationId: dirty('conv'), label: dirty('lab'), cwd: dirty('/cwd'), taskId: 't-aaaaaaaaaa', subtaskId: null }] })
  const body2: [string, string, () => unknown][] = [
    ['fleet/chat (with history paging tokens)', '/api/fleet/chat?id=a', () => ({ turns: [turn()], unavailable: dirty('why'), linkNote: dirty('note'), history: { status: 'ready', start: 0, total: 9, before: dirty('b-tok'), snapshot: dirty('s-tok'), epoch: dirty('e-tok') }, attention: [{ kind: 'x', text: dirty('att') }] })],
    ['fleet/chat-search (cursor)', '/api/fleet/chat-search?id=a&q=hello', () => ({ query: dirty('hello'), total: 1, offset: 0, hits: [{ index: 0, role: 'user', text: dirty('t'), excerpt: dirty('ex'), highlights: [{ start: 0, end: 1 }], matches: 1 }], cursor: dirty('c-tok'), harness: 'claude' })],
    ['fleet/conversation', '/api/fleet/conversation?id=a', () => ({ compactions: 1, unavailable: dirty('why'), title: dirty('conv title') })],
    ['fleet/subagents', '/api/fleet/subagents?id=a', () => ({ agents: [{ id: dirty('ag'), agentType: dirty('Explore'), description: dirty('desc'), status: 'done' }] })],
    ['fleet/artifacts', '/api/fleet/artifacts?id=a', () => ({ files: [{ path: dirty('/home/u/out.txt'), name: dirty('out.txt'), kind: 'text' }] })],
    ['fleet/prs', '/api/fleet/prs?id=a', () => ({ pulls: [{ number: 1, title: dirty('PR title'), author: dirty('who'), branch: dirty('feat/x'), url: dirty('https://x/pr/1') }] })],
    ['fleet/workflows', '/api/fleet/workflows?id=a', () => ({ runs: [{ id: dirty('run'), name: dirty('wf'), phases: [{ title: dirty('ph'), agents: [{ label: dirty('ag') }] }] }] })],
    ['fleet/skills', '/api/fleet/skills?id=a', () => ({ skills: [{ name: dirty('sk'), description: dirty('d') }], reason: dirty('r') })],
    ['tasks list', '/api/tasks', () => ({ tasks: [taskRow()], statuses: [{ id: 'todo', label: dirty('A fazer'), color: '#fff' }] })],
    ['tasks detail', '/api/tasks/t-aaaaaaaaaa', () => ({ ...taskRow(), threads: [{ id: 'th-1', title: dirty('thr'), deliveries: [{ sessionId: dirty('sid'), text: dirty('x') }] }] })],
    ['deliveries', '/api/deliveries', () => ({ deliveries: [{ subtaskId: 's-cccccccccc', phase: 'qa', leaderSessionId: dirty('lead'), authorSessionId: dirty('auth'), qaSessionId: dirty('qa'), notes: dirty('n'), verdict: { findings: dirty('f') } }] })],
    ['deliveries/calendar', '/api/deliveries/calendar', () => ({ items: [{ title: dirty('cal'), at: '2026-01-01' }] })],
    ['deliveries/integrity', '/api/deliveries/integrity', () => ({ problems: [{ message: dirty('prob') }] })],
    ['session-groups', '/api/session-groups', () => ({ ok: true, groups: [{ id: 'grp-1', name: dirty('Folder'), parentId: 'grp-0', sessions: [{ key: dirty('closed:p/f'), id: dirty('sid'), title: dirty('t') }] }] })],
    ['session-roles', '/api/session-roles', () => ({ roles: { [dirty('sid')]: 'leader' }, origins: { [dirty('sid')]: dirty('why') } })],
    ['project-disks', '/api/project-disks', () => ({ disks: [{ path: dirty('/mnt/d'), kind: 'drive', label: dirty('Data') }] })],
    ['flows/waits', '/api/flows/waits', () => ({ waits: [{ sessionId: dirty('sid'), waitId: 'w1', describe: dirty('waiting'), deadlineAt: '2026-01-01', status: 'registered' }] })],
    ['checkin', '/api/checkin', () => [{ session: 'a1b2c3d4e5', headline: dirty('hl'), summary: dirty('sum'), needs: [{ text: dirty('need') }] }]],
    ['checkin/defaults', '/api/checkin/defaults', () => ({ followers: [dirty('f')] })],
    ['away', '/api/away', () => ({ on: true, notice: dirty('away msg') })],
    ['chat-harnesses', '/api/chat-harnesses', () => ({ harnesses: [{ id: 'claude', label: dirty('Claude') }] })],
  ]
  for (const [name, path, body] of body2) {
    test(`B3: ${name} — text neutralized, identifiers and paging tokens untouched`, async () => {
      const r = rig({ local: { async fetch() { return json(200, body()) } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path })
      const out = JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString())
      const found = check2(out, JSON.parse(JSON.stringify(body())))
      expect(found.text).toBeGreaterThan(0)
      // These routes carry a hostile-looking identifier or token that must have survived raw.
      if (/fleet\/chat|deliveries$|^tasks list|session-groups|waits/.test(name)) expect(found.ids).toBeGreaterThan(0)
    })
  }
  test('B3: a paging token taken from the chat answer is forwarded back byte for byte', async () => {
    const tok = dirty('opaque')
    const seen: string[] = []
    const r = rig({ local: { async fetch(_m, path) { seen.push(path); return json(200, { turns: [], history: { before: tok, snapshot: tok, epoch: tok } }) } } })
    await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/fleet/chat?id=a' })
    const h = (JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString()) as { history: { before: string; snapshot: string } }).history
    expect(h.before).toBe(tok)
    await r.call({ t: 'req', id: '2', method: 'GET', path: `/api/fleet/chat?id=a&before=${encodeURIComponent(h.before)}&snapshot=${encodeURIComponent(h.snapshot)}` })
    expect(seen[1]).toContain(encodeURIComponent(tok))
  })
  test('B3: multi-line text keeps its line breaks and tabs; only the controls go', async () => {
    const text = `line one\n\tline two${HOSTILE}\r\n\u0007\u0085end`
    const r = rig({ local: { async fetch() { return json(200, { turns: [{ role: 'assistant', text }], task: { detail: text } }) } } })
    await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/fleet/chat?id=a' })
    const out = JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString())
    expect(out.turns[0].text).toBe('line one\n\tline two\nend')
    expect(out.task.detail).toBe('line one\n\tline two\nend')
  })
  test('B3 (r3): single-line routes keep the single-line rule; only the body routes keep lines', async () => {
    const run = async (path: string, body: unknown) => {
      const r = rig({ local: { async fetch() { return json(200, body) } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path })
      return JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString())
    }
    const projects = await run('/api/projects-list', { projects: [{ encodedDir: 'a\nb', name: 'a\nb', path: '/x/a\nb' }] })
    expect(projects.projects[0].name).toBe('ab')
    expect(projects.projects[0].path).toBe('/x/ab')
    expect(projects.projects[0].encodedDir).toBe('a\nb')
    expect((await run('/api/fleet/new', { folders: [{ name: 'a\nb' }] })).folders[0].name).toBe('ab')
    expect((await run('/api/live-sessions', { sessions: [{ cwd: 'a\nb' }] })).sessions[0].cwd).toBe('ab')
    expect((await run('/api/fleet/prs?id=a', { pulls: [{ title: 'a\nb' }] })).pulls[0].title).toBe('ab')
    expect((await run('/api/tasks/t-a', { task: { detail: 'a\nb' } })).task.detail).toBe('a\nb')
    expect((await run('/api/fleet/chat?id=a', { turns: [{ text: 'a\nb' }] })).turns[0].text).toBe('a\nb')
  })
  test('B3 (r3 QA): every body route keeps lines — a subagent feed and a workflow agent included', async () => {
    const run = async (path: string) => {
      const r = rig({ local: { async fetch() { return json(200, { text: `a\nb${HOSTILE}` }) } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path })
      return JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString()).text
    }
    for (const p of ['/api/fleet/chat?id=a', '/api/fleet/chat-search?id=a&q=x', '/api/fleet/conversation?id=a', '/api/fleet/subagents?id=a&agent=g', '/api/fleet/workflows?id=a&run=r&agent=g', '/api/notifications', '/api/away', '/api/tasks', '/api/tasks/t-a', '/api/deliveries', '/api/deliveries/calendar', '/api/checkin', '/api/checkin/defaults']) {
      expect({ p, text: await run(p) }).toEqual({ p, text: 'a\nb' })
    }
  })
  test('B3 (r3 QA): the `checkin` event of the events topic keeps lines; the other events stay single-line', () => {
    const sent: Record<string, unknown>[] = []
    const pushes: ((e: { d: string; e?: string }) => void)[] = []
    const m = machine()
    const ports: BoxPorts = { local: m.local, stream: (_p, on) => { pushes.push(on); return () => {} }, remoteSessions: () => true, openSession: m.open, audit: () => {} }
    const box = new Box(ports, { viewerId: 'v1', label: 'p', scope: 'read', userId: 'o', ownerUserId: 'o' }, (x) => sent.push(x))
    void box.handle(enc.encode(JSON.stringify({ t: 'sub', id: 's1', topic: 'events' })))
    pushes[0]!({ e: 'checkin', d: JSON.stringify({ session: 'a1b2c3', last: { summary: `l1\nl2${HOSTILE}`, needs: [{ text: 'n1\nn2' }] } }) })
    pushes[0]!({ e: 'away', d: JSON.stringify({ notice: 'a\nb' }) })
    const first = JSON.parse((sent[0]!.data as { d: string }).d)
    expect(first.last).toEqual({ summary: 'l1\nl2', needs: [{ text: 'n1\nn2' }] })
    expect(JSON.parse((sent[1]!.data as { d: string }).d).notice).toBe('ab')
  })
  test('B3 (r3): a POST answer crosses byte for byte (only GET bodies are neutralized)', async () => {
    const raw = JSON.stringify({ ok: true, message: dirty('started\nok') })
    const r = rig({ remoteSessions: () => true, local: { async fetch() { return { status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(raw) } } } })
    await r.call({ t: 'req', id: '1', method: 'POST', path: '/api/fleet/act', body: Buffer.from(JSON.stringify({ action: 'interrupt', id: 'sess-1' })).toString('base64') })
    expect(r.sent[0]).toMatchObject({ status: 200 })
    expect(Buffer.from(r.sent[0]!.body as string, 'base64').toString()).toBe(raw)
  })
  test('B3: a JSON content-type with a charset or odd casing is neutralized too', async () => {
    for (const ct of ['application/json; charset=utf-8', 'Application/JSON;charset=UTF-8']) {
      const r = rig({ local: { async fetch() { return { ...json(200, { title: dirty('t') }), headers: { 'content-type': ct } } } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/tasks' })
      expect(Buffer.from(r.sent[0]!.body as string, 'base64').toString()).not.toContain(HOSTILE)
    }
  })
  test('B3: a non-200 JSON body crosses byte for byte', async () => {
    const raw = JSON.stringify({ error: dirty('nope') })
    for (const status of [400, 404, 500]) {
      const r = rig({ local: { async fetch() { return { status, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(raw) } } } })
      await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/tasks/t-x' })
      expect(Buffer.from(r.sent[0]!.body as string, 'base64').toString()).toBe(raw)
    }
  })
  test('B3: a session NAME under `session` (notification meta) is text, not an identifier', async () => {
    const r = rig({ local: { async fetch() { return json(200, [{ id: 'n1', code: 'account.auto_failed', meta: { id: 'a1b2c3d4e5', session: dirty('My session') } }]) } } })
    await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/notifications' })
    const out = JSON.parse(Buffer.from(r.sent[0]!.body as string, 'base64').toString())
    expect(out[0].meta.session).not.toContain(HOSTILE)
    expect(out[0].meta.id).toBe('a1b2c3d4e5')
  })
  test('B3: the chat topic (snapshot and delta) and the events topic are neutralized; a non-JSON event is cleaned as text', () => {
    const sent: Record<string, unknown>[] = []
    const pushes: ((e: { d: string; e?: string }) => void)[] = []
    const m = machine()
    const ports: BoxPorts = { local: m.local, stream: (_p, on) => { pushes.push(on); return () => {} }, remoteSessions: () => true, openSession: m.open, audit: () => {} }
    const box = new Box(ports, { viewerId: 'v1', label: 'p', scope: 'read', userId: 'o', ownerUserId: 'o' }, (x) => sent.push(x))
    void box.handle(enc.encode(JSON.stringify({ t: 'sub', id: 's1', topic: 'chat:abc' })))
    void box.handle(enc.encode(JSON.stringify({ t: 'sub', id: 's2', topic: 'events' })))
    pushes[0]!({ e: 'chat', d: JSON.stringify({ turns: [{ role: 'assistant', text: dirty('a\nb') }], history: { before: dirty('tok') } }) })
    pushes[0]!({ e: 'chat-delta', d: JSON.stringify({ drop: 0, keep: 1, append: [{ role: 'user', text: dirty('hi') }] }) })
    pushes[0]!({ e: 'chat', d: `not json ${HOSTILE}` })
    pushes[1]!({ e: 'away', d: JSON.stringify({ notice: dirty('away') }) })
    expect(sent).toHaveLength(4)
    for (const s of sent.slice(1)) expect((s.data as { d: string }).d).not.toContain(HOSTILE)
    expect((sent[2]!.data as { d: string }).d).toBe('not json ')
    const first = JSON.parse((sent[0]!.data as { d: string }).d)
    expect(first.turns[0].text).toBe('a\nbx')
    expect(first.history.before).toBe(dirty('tok'))
  })
  test('B3: a non-JSON body and a non-200 status cross unchanged', async () => {
    const raw = new TextEncoder().encode(`plain ${HOSTILE} text`)
    const r = rig({ local: { async fetch() { return { status: 200, headers: { 'content-type': 'text/plain' }, body: raw } } } })
    await r.call({ t: 'req', id: '1', method: 'GET', path: '/api/fleet/artifacts?id=a' })
    expect(Buffer.from(r.sent[0]!.body as string, 'base64').toString()).toContain(HOSTILE)
    const e = rig({ local: { async fetch() { return json(404, { error: dirty('nope') }) } } })
    await e.call({ t: 'req', id: '1', method: 'GET', path: '/api/tasks/t-x' })
    expect(e.sent[0]!.status).toBe(404)
  })
  test('MÉDIO-1/A1: the fleet stream (snapshot and delta) neutralizes rows, rows[] and the payload text', () => {
    const sent: Record<string, unknown>[] = []
    let push: (e: { d: string; e?: string }) => void = () => {}
    const m = machine()
    const ports: BoxPorts = { local: m.local, stream: (_p, on) => { push = on; return () => {} }, remoteSessions: () => true, openSession: m.open, audit: () => {} }
    const box = new Box(ports, { viewerId: 'v1', label: 'p', scope: 'interact', userId: 'o', ownerUserId: 'o' }, (x) => sent.push(x))
    void box.handle(enc.encode(JSON.stringify({ t: 'sub', id: 's1', topic: 'fleet' })))
    push({ e: 'snapshot', d: JSON.stringify({ seq: 1, ...fleetBody() }) })
    push({ e: 'delta', d: JSON.stringify({ seq: 2, upsert: fleetBody() }) })
    expect(sent).toHaveLength(2)
    for (const s of sent) {
      const found = check(JSON.parse((s.data as { d: string }).d))
      expect(found.text).toBeGreaterThan(0)
      expect(found.ids).toBeGreaterThan(0)
    }
  })
  test('B1: identifier LISTS keep the raw id byte for byte, text beside them is neutralized', () => {
    const id = dirty('closed:proj/file')
    const out = neutralizeJson({ sessions: [{ id, title: dirty('t') }], view: { groups: [{ ids: [id], label: dirty('l') }] }, remove: [id], order: [id], liveSessionIds: [id], handoffTo: id, other: [dirty('o')] }) as Record<string, any>
    expect(out.sessions[0].id).toBe(id)
    expect(out.view.groups[0].ids).toEqual([id])
    expect(out.remove).toEqual([id])
    expect(out.order).toEqual([id])
    expect(out.liveSessionIds).toEqual([id])
    expect(out.handoffTo).toBe(id)
    expect(out.sessions[0].title).not.toContain(HOSTILE)
    expect(out.view.groups[0].label).not.toContain(HOSTILE)
    expect(out.other[0]).not.toContain(HOSTILE)
  })
  test('B1: a row keeps its raw parent ids, so "created by" still links to a parent whose id has a bidi char', () => {
    const id = dirty('closed:proj/file')
    const out = neutralizeJson({ rows: [{ id, conversationId: id, parentSessionId: id, parentConversationId: id, title: dirty('t') }] }) as Record<string, any>
    expect(out.rows[0].parentSessionId).toBe(id)
    expect(out.rows[0].parentConversationId).toBe(id)
    expect(out.rows[0].title).not.toContain(HOSTILE)
  })
  test('B2: the allowlist holds only names a viewer-facing payload carries', () => {
    expect([...IDENTIFIER_FIELDS].sort()).toEqual(['authorSessionId', 'before', 'conversationId', 'cursor', 'encodedDir', 'epoch', 'handoffTo', 'id', 'ids', 'key', 'leaderSessionId', 'liveSessionIds', 'order', 'parentConversationId', 'parentId', 'parentSessionId', 'qaSessionId', 'remove', 'sessionId', 'snapshot'])
  })
  test('nit: a __proto__ key from JSON survives as an own property and serializes identically', () => {
    const src = '{"__proto__":{"a":"x"},"b":"y"}'
    const out = neutralizeJson(JSON.parse(src)) as object
    expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype) // the prototype itself was not replaced
    expect(JSON.stringify(out)).toBe(src)
  })
  test('filterFleetVerbs leaves a body that is not a fleet untouched', () => {
    expect(filterFleetVerbs({ x: 1 })).toEqual({ x: 1 })
    expect(filterFleetVerbs(null)).toBeNull()
    expect([...REMOTE_FLEET_VERBS]).toEqual(['prompt', 'approve', 'interrupt'])
  })
})
