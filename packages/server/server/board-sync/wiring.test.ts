/**
 * U8 phase 3c · the wiring closed end to end: the host's reconcile over a fake MachineClient, the loop with `capture: true`
 * against a fake board (local door → Cloud, Cloud → local), the parent re-evaluation after a pull, and "flow off = no change".
 */
import { describe, expect, test } from 'bun:test'
import { PATHS } from '@agentistics/contract'
import type { TaskBook } from '../sessions/task-model'
import { saveCredential, type SealedStore } from '../cloud/identity'
import { FakeBoard, type FakeReply } from './fake-board.testing'
import { BoardSyncHost, type BoardHostDeps, type WorkspacePorts } from './host'
import { createBoardSyncLoop, type BoardTransport, type LoopEvent } from './loop'
import { newSidecar, type Sidecar } from './local'
import { pendingOps } from './outbox'
import { context, emptyBook, entityOf, opOf, seedSubtask, seedTask, state, SUB, TASK } from './world.testing'

const AT = '2026-12-09T09:00:00.000Z'
const json = (r: FakeReply): Response => (r.body === undefined ? new Response(null, { status: r.status }) : Response.json(r.body, { status: r.status }))

function transportOf(fake: FakeBoard): BoardTransport {
  return {
    async getBoard() { return fake.board() as never },
    async getChanges(q) { return fake.changes(q.cursor, q.full === 1, q.limit) as never },
    async postOps(req) { return fake.postOps(req) as never },
  }
}

/** A loop over an in-memory book + sidecar. `capture: true`, no adoption port: the machine is already adopted. */
function rig(fake: FakeBoard, over: { book?: TaskBook } = {}) {
  let book = over.book ?? emptyBook()
  let side: Sidecar | null = null
  const events: LoopEvent[] = []
  const ctx = context()
  const loop = createBoardSyncLoop({
    book: { async transactBook(fn) { const copy = structuredClone(book); const out = await fn(copy); book = copy; return out } },
    side: { async update(init, fn) { const copy = structuredClone(side ?? init()); const out = await fn(copy); side = copy; return out } },
    context: () => ctx,
    transport: transportOf(fake),
    capture: true,
    clock: { now: () => Date.parse('2026-12-09T10:00:00.000Z'), after: () => () => {} },
    onEvent: e => events.push(e),
  })
  return { loop, events, book: () => book, edit: (fn: (b: TaskBook) => void) => { const copy = structuredClone(book); fn(copy); book = copy }, side: () => side! }
}

describe('loop with capture: true, end to end', () => {
  test('a local create, edit and delete (any door) reach the Cloud; a change on the Cloud appears locally', async () => {
    const fake = new FakeBoard()
    const r = rig(fake)

    // create (a plain write to the book, as task-web / the MCP / the CLI do)
    r.edit(b => { b.tasks.push({ id: TASK, title: 'Sync do quadro', status: 'todo', createdAt: AT, updatedAt: AT }) })
    await r.loop.cycle()
    const created = [...fake.entities.values()].find(e => e.kind === 'task')
    expect(created?.fields.title?.v).toBe('Sync do quadro')
    const sentFirst = fake.batches.length

    // edit
    r.edit(b => { b.tasks[0]!.title = 'Sync do quadro (editado)'; b.tasks[0]!.updatedAt = '2026-12-09T10:00:00.000Z' })
    await r.loop.cycle()
    expect(fake.batches.length).toBe(sentFirst + 1)
    expect(fake.batches.at(-1)!.ops.map(o => o.op)).toEqual(['patch'])
    expect([...fake.entities.values()].find(e => e.kind === 'task')?.fields.title?.v).toBe('Sync do quadro (editado)')

    // a second cycle with nothing new sends nothing (the sync's own writes never echo)
    await r.loop.cycle()
    expect(fake.batches.length).toBe(sentFirst + 1)

    // from the Cloud: the title changes remotely and a subtask is born there
    const wireTask = created!.id
    fake.remote('task', wireTask, { title: 'Mudou na nuvem' })
    await r.loop.cycle()
    expect(r.book().tasks[0]!.title).toBe('Mudou na nuvem')
    expect(fake.batches.length).toBe(sentFirst + 1)

    // delete
    r.edit(b => { b.tasks = []; b.subtasks = [] })
    await r.loop.cycle()
    expect(fake.batches.at(-1)!.ops.map(o => o.op)).toEqual(['delete'])
    expect(fake.entities.get(`task:${wireTask}`)?.deleted).toBe(true)
    expect(r.side().outbox).toHaveLength(0)
  })
})

describe('parent re-evaluation after a pull (§11.4)', () => {
  test('two machines closed one subtask each: after the pull the parent advances to done as an ordinary patch', async () => {
    const fake = new FakeBoard()
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s, { status: 'done', done: true }, SUB)
    seedSubtask(s, { status: 'done', done: true }, 's-9f2c1a7e31')
    let rev = 0
    for (const [kind, lid] of [['task', TASK], ['subtask', SUB], ['subtask', 's-9f2c1a7e31']] as const) {
      const e = entityOf(opOf(ctx, s, kind, lid, { person: true }, AT), ++rev)
      fake.entities.set(`${kind}:${e.id}`, e)
    }
    fake.rev = rev

    const r = rig(fake)
    await r.loop.cycle()
    expect(r.book().tasks[0]!.status).toBe('done')
    const advanced = r.events.filter(e => e.type === 'pulled' && e.advanced.length)
    expect(advanced).toHaveLength(1)
    const sent = fake.batches.flatMap(b => b.ops)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ op: 'patch', kind: 'task', fields: { statusGroup: { status: 'done' } } })
    expect(pendingOps({ book: r.book(), side: r.side() }).length).toBe(0)
  })

  test('an open subtask keeps the parent where it is', async () => {
    const fake = new FakeBoard()
    const ctx = context()
    const s = state()
    seedTask(s)
    seedSubtask(s, { status: 'done', done: true }, SUB)
    seedSubtask(s, {}, 's-9f2c1a7e31')
    let rev = 0
    for (const [kind, lid] of [['task', TASK], ['subtask', SUB], ['subtask', 's-9f2c1a7e31']] as const) {
      const e = entityOf(opOf(ctx, s, kind, lid, { person: true }, AT), ++rev)
      fake.entities.set(`${kind}:${e.id}`, e)
    }
    fake.rev = rev
    const r = rig(fake)
    await r.loop.cycle()
    expect(r.book().tasks[0]!.status).toBe('todo')
    expect(fake.batches).toHaveLength(0)
  })
})

// ── the host over a fake MachineClient ──────────────────────────────────────────────────────────────────────────────────────

function memoryStore(): SealedStore {
  const files = new Map<string, Uint8Array>()
  return {
    dir: `mem-${Math.random()}`,
    async read(file) { const b = files.get(file); return b ? new Uint8Array(b) : null },
    async write(file, _p, bytes) { files.set(file, new Uint8Array(bytes)) },
    async remove(file) { files.delete(file) },
  }
}

const CLOUD = 'https://cloud.example.test'
const FLOWS = (boardSync: boolean) => ({ metrics: true, sessionTitles: false, sessionSync: true, remoteAccess: false, backup: false, boardSync })

/** A Cloud that answers token + machine + the three board routes. */
function fakeCloud(fake: FakeBoard, flows: { boardSync: boolean }) {
  const seen: string[] = []
  const fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    seen.push(`${req.method} ${url.pathname}`)
    if (url.pathname === PATHS.token) return Response.json({ access_token: 'tok', token_type: 'DPoP', expires_in: 900, machine_id: 'mch_ana01', workspace_id: 'ws_1', flows: FLOWS(flows.boardSync) })
    if (url.pathname === PATHS.machine) {
      return Response.json({ id: 'mch_ana01', name: 'box', kind: 'device', os: 'linux', ownerUserId: 'usr_ana', flows: FLOWS(flows.boardSync), workspaceId: 'ws_1' })
    }
    const r = fake.handle(req.method, url.pathname + url.search, req.method === 'POST' ? await req.text() : undefined)
    return r ? json(r) : new Response(null, { status: 404 })
  }
  return { fetch, seen }
}

function hostRig(fake: FakeBoard, flows: { boardSync: boolean }, opts: { paired?: boolean; book?: TaskBook; engineLinked?: () => ReadonlySet<string>; activeWorkspace?: string; revoked?: boolean; detached?: boolean } = {}) {
  const store = memoryStore()
  let book = opts.book ?? emptyBook()
  let side: Sidecar | null = opts.detached ? { ...newSidecar('mch_ana01'), detached: true } : null
  let activeWorkspace: string | null = opts.activeWorkspace ?? null
  const touched: string[] = []
  const activations: string[] = []
  const ports: WorkspacePorts = {
    book: { async transactBook(fn) { touched.push('book'); const copy = structuredClone(book); const out = await fn(copy); book = copy; return out } },
    side: { async update(init, fn) { touched.push('side'); const copy = structuredClone(side ?? init()); const out = await fn(copy); side = copy; return out } },
    adoption: { workspaceId: 'ws_1', registry: () => [], async prepareBook() { touched.push('prepareBook') } },
    async peek() { return side },
  }
  const cloud = fakeCloud(fake, flows)
  const deps: BoardHostDeps = {
    store,
    workspace: () => ports,
    activeWorkspace: () => activeWorkspace,
    activate: async (ws, why) => { activeWorkspace = ws; activations.push(`${ws ?? 'personal'}:${why}`) },
    sessions: () => [],
    ...(opts.engineLinked ? { engineLinked: opts.engineLinked } : {}),
    fetch: opts.revoked ? async () => Response.json({ error: 'invalid_grant' }, { status: 401 }) : cloud.fetch,
    now: () => Date.parse('2026-12-09T10:00:00.000Z'),
  }
  const host = new BoardSyncHost(deps)
  const paired = opts.paired ?? true
  return {
    host, cloud, touched, activations, book: () => book, side: () => side,
    setNotSent: (rows: Sidecar['notSent']) => { side = { ...(side ?? newSidecar('mch_ana01')), notSent: rows } },
    pair: () => saveCredential(store, { cloudUrl: CLOUD, machineId: 'mch_ana01', workspaceId: 'ws_1', refreshToken: 'r'.repeat(40) }),
    ready: paired,
  }
}

describe('BoardSyncHost.reconcile over a fake MachineClient', () => {
  test('re-pair into another workspace freezes the old active book while adoption is pending', async () => {
    const fake = new FakeBoard()
    fake.failBoard = { status: 409, body: { error: 'adoption_pending' } }
    const h = hostRig(fake, { boardSync: true }, { activeWorkspace: 'ws_old' })
    await h.pair()
    await h.host.reconcile()
    expect(h.activations).toEqual(['personal:denied'])
    for (let i = 0; i < 50 && h.host.summary().state !== 'waiting_adoption'; i++) await Bun.sleep(10)
    expect(h.host.summary().state).toBe('waiting_adoption')
    expect(h.activations).toEqual(['personal:denied'])
    h.host.stop()
  })

  test('pairing_required withdraws an active workspace book', async () => {
    const h = hostRig(new FakeBoard(), { boardSync: true }, { activeWorkspace: 'ws_1', revoked: true })
    await h.pair()
    await h.host.reconcile()
    expect(h.host.summary().why).toBe('pairing_required')
    expect(h.activations).toEqual(['personal:denied'])
    h.host.stop()
  })

  test('a detached sidecar withdraws the workspace immediately, before the first network board answer', async () => {
    const fake = new FakeBoard()
    fake.failBoard = { status: 409, body: { error: 'adoption_pending' } }
    const h = hostRig(fake, { boardSync: true }, { activeWorkspace: 'ws_1', detached: true })
    await h.pair()
    await h.host.reconcile()
    expect(h.activations[0]).toBe('personal:denied')
    h.host.stop()
  })
  test('B4: a stuck pull (a lone unreadable entity) shows in the summary, survives a reconcile, and clears when a pull completes', async () => {
    const fake = new FakeBoard()
    const h = hostRig(fake, { boardSync: true })
    await h.pair()
    await h.host.reconcile()
    const emit = (e: LoopEvent): void => (h.host as unknown as { onLoopEvent: (w: string, e: LoopEvent) => void }).onLoopEvent('ws_1', e)
    expect(h.host.summary().why).toBeNull()
    emit({ type: 'reply_too_large', what: 'pull', outcome: 'stuck', size: 1 })
    expect(h.host.summary().why).toBe('pull_stuck')
    await h.host.reconcile()
    expect(h.host.summary().why).toBe('pull_stuck')
    emit({ type: 'pulled', entities: 1, pruned: [], advanced: [], renumbered: [] })
    expect(h.host.summary().why).toBeNull()
    h.host.stop()
  })
  test('NIT: pull_stuck follows the LATEST pull: its own retry keeps it, a later pull failing (5xx) clears it', async () => {
    const fake = new FakeBoard()
    const h = hostRig(fake, { boardSync: true })
    await h.pair()
    await h.host.reconcile()
    const emit = (e: LoopEvent): void => (h.host as unknown as { onLoopEvent: (w: string, e: LoopEvent) => void }).onLoopEvent('ws_1', e)
    emit({ type: 'reply_too_large', what: 'pull', outcome: 'stuck', size: 1 })
    emit({ type: 'retry', what: 'pull', status: 0, delayMs: 1000 }) // the retry of that same stuck pull
    expect(h.host.summary().why).toBe('pull_stuck')
    emit({ type: 'retry', what: 'pull', status: 503, delayMs: 2000 }) // a later pull that fails for another reason
    expect(h.host.summary().why).toBeNull()
    h.host.stop()
  })
  test('paired + flow on: a loop is built, adopts the workspace, syncs through the DPoP client and activates the book', async () => {
    const fake = new FakeBoard()
    fake.remote('task', 't-remote0001', { title: 'Veio da nuvem', status: 'todo' })
    const h = hostRig(fake, { boardSync: true })
    await h.pair()
    await h.host.reconcile()
    expect(h.host.summary()).toMatchObject({ why: null, workspaceId: 'ws_1' })
    for (let i = 0; i < 50 && !h.side()?.adoption; i++) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 50))
    expect(h.cloud.seen).toContain(`GET ${PATHS.board}`)
    expect(h.cloud.seen.some(s => s.startsWith(`GET ${PATHS.boardChanges}`))).toBe(true)
    expect(h.activations).toContain('ws_1:adopted')
    expect(h.book().tasks.some(t => t.title === 'Veio da nuvem')).toBe(true)
    // a second reconcile with the same pairing keeps the same loop (no second adoption)
    const prepared = h.touched.filter(t => t === 'prepareBook').length
    await h.host.reconcile()
    expect(h.touched.filter(t => t === 'prepareBook').length).toBe(prepared)
    h.host.stop()
  })

  test('not paired: no loop, no network, the personal book is restored', async () => {
    const fake = new FakeBoard()
    const h = hostRig(fake, { boardSync: true })
    await h.host.reconcile()
    expect(h.host.summary()).toEqual({ state: 'off', why: 'not_paired', workspaceId: null })
    expect(h.cloud.seen).toEqual([])
    expect(h.activations).toEqual(['personal:unpaired'])
    expect(await h.host.notSent()).toBe(0)
  })

  test('the Cloud turned the boardSync flow off: the loop stops, nothing is read or written locally', async () => {
    const fake = new FakeBoard()
    const h = hostRig(fake, { boardSync: false })
    await h.pair()
    await h.host.reconcile()
    expect(h.host.summary()).toEqual({ state: 'off', why: 'flow_off', workspaceId: 'ws_1' })
    expect(h.cloud.seen.filter(s => !s.includes(PATHS.token) && !s.includes(PATHS.machine))).toEqual([])
    expect(h.touched).toEqual([])
    expect(h.activations).toEqual([])
    expect(fake.calls).toEqual([])
  })

  test('flow off: a local write wakes nothing and arms no timer', async () => {
    const fake = new FakeBoard()
    const h = hostRig(fake, { boardSync: false })
    await h.pair()
    await h.host.reconcile()
    const real = globalThis.setTimeout
    let armed = 0
    ;(globalThis as { setTimeout: unknown }).setTimeout = ((...a: unknown[]) => { armed++; return (real as (...x: unknown[]) => unknown)(...a) }) as never
    try {
      h.host.wake()
      h.host.wake(0)
    } finally { globalThis.setTimeout = real }
    expect(armed).toBe(0)
    expect(h.touched).toEqual([])
  })

  test('board_denied on the first state check: the personal book is restored and the host reports detached', async () => {
    const fake = new FakeBoard()
    fake.failBoard = { status: 403, body: { error: 'board_denied' } }
    const h = hostRig(fake, { boardSync: true })
    await h.pair()
    await h.host.reconcile()
    for (let i = 0; i < 50 && h.host.summary().state !== 'detached'; i++) await new Promise(r => setTimeout(r, 10))
    expect(h.host.summary().state).toBe('detached')
    expect(h.activations).toContain('personal:denied')
    h.host.stop()
  })

  test('a card the engine links to a pedido never leaves with its text (engineLinked reaches the projection)', async () => {
    const fake = new FakeBoard()
    const book = emptyBook()
    book.tasks.push({ id: TASK, title: 'segredo do pedido', status: 'todo', createdAt: AT, updatedAt: AT })
    const h = hostRig(fake, { boardSync: true }, { book, engineLinked: () => new Set([TASK]) })
    await h.pair()
    await h.host.reconcile()
    for (let i = 0; i < 100 && ![...fake.entities.values()].some(e => e.kind === 'task'); i++) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 50))
    const sent = JSON.stringify(fake.batches)
    expect(fake.batches.length).toBeGreaterThan(0)
    expect(sent).not.toContain('segredo do pedido')
    h.host.stop()
  })

  test('the "not sent" count comes from the stored sidecar', async () => {
    const fake = new FakeBoard()
    const h = hostRig(fake, { boardSync: true })
    await h.pair()
    await h.host.reconcile()
    for (let i = 0; i < 50 && !h.side(); i++) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 50))
    h.setNotSent([{ kind: 'task', id: TASK, op: 'patch', reason: 'board_denied', at: AT }])
    expect(await h.host.notSent()).toBe(1)
    h.host.stop()
  })
})
