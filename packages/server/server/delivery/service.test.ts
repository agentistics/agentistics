import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { REAL_STORE_TIMEOUT_MS } from './real-store-lifecycle.testing'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDeliveryService, type DeliveryDeps } from './service'
import { createDeliveryStore } from './store'
import { blockedPiecesOf, type BlockedSubtaskFact, type GateFacts, type SessionFact } from './gates'
import { PHASE_STATUS, type DeliveryCi, type DeliveryRecord, type Phase } from './machine'
import { deliveryHostOps } from './host-ops'
import { emitEvent } from './host'
import { GuardRefused } from './guard'
import { deliveryRequest } from './web'
import { unattributedContext } from './guard'
import { createGuaranteesStore, type ActivationFacts } from './activation'
import { readBookReadOnly } from '../sessions/task-store'

/** What a legacy piece's delivery declared: the commit that is the head of each of these PRs (the fakes' `head<n>000…`), the only way a batch PR proves anything. */
const DECLARED = (...prs: number[]) => async () => ({ branches: [], shas: [], heads: prs.map(n => ({ branch: `fix/p${n}`, sha: `head${n}`.padEnd(12, '0') })) })

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'delivery-')) })
// A real delivery store per test: Bun's 5 s default is passed under load, and the dir is then removed under the running body.
setDefaultTimeout(REAL_STORE_TIMEOUT_MS)
afterEach(() => rmSync(dir, { recursive: true, force: true }))

interface World {
  autonomous: boolean
  sessions: SessionFact[]
  releaseRuns: Array<{ databaseId: number; status: string; conclusion: string; headSha: string; updatedAt?: string }>
  tags: Array<{ name: string; commit: { sha: string } }>
  prFiles: Array<{ filename: string; status: string }>
  checkRuns: Array<{ name: string; conclusion: string | null }>
  /** What gh says about the PR (`pr view --json number,state,headRefOid,mergeCommit`). */
  pr: { number: number; state: string; headRefOid: string; mergeCommit: { oid: string } | null }
  /** `compare/<merge>...main` status. */
  onMain: string
  /** The branch tip as `ls-remote` answers (defaults to `head`). */
  remoteHead?: string
  /** The board status the subtask is found in. */
  status?: string
  /** Board subtasks held in `blocked` (BLOQUEIO.ORFAO). */
  blocked?: BlockedSubtaskFact[]
  /** Board pieces (subtasks or tasks) that are done. */
  finished?: string[]
  /** true = every board status write is refused. */
  boardWriteFails?: boolean
  /** The board refuses this phase's status with this message (FILIACAO.TOAST: publicado → done_needs_session). */
  boardRefuses?: { phase: Phase; message: string }
  /** Model the host's board projection, including publicado → done. */
  projectPhaseStatus?: boolean
  /** false = the leader cannot be reached. */
  wakeOk?: boolean
  /** gh failure for the check-runs read. */
  checksError?: boolean
  head: string
  memory: number
  /** `gh run list` only answers when it is pointed at THIS repository (`-R owner/name`); another one has no release.yml runs. */
  runsRepo?: string
  /** Commit shas the tag does NOT contain (`compare/<sha>...<tag>` answers diverged): later releases' runs. */
  notContained?: string[]
  /** short sha → the full one git resolves it to (`rev-parse --verify <sha>^{commit}`). */
  fullShas?: Record<string, string>
  /** `gh pr list --state merged …` (FLUXO.CICLO-COMPLETO merge detection); keyed by the `--head` / `--search` value, `*` = any. */
  prList?: Record<string, Array<Record<string, unknown>>>
  /** `gh api repos/…/commits/<sha>/pulls`, by sha. */
  commitPulls?: Record<string, Array<Record<string, unknown>>>
  /** CICLO.RECONCILE-2: merged PRs (title, body, mergeCommit…) per repository, as `pr list -R <repo> --limit 300` answers. */
  batchPrs?: Record<string, Array<Record<string, unknown>>>
  /** `gh pr list` fails (gh missing, no token, offline). */
  batchFail?: boolean
  /** The public tag → the engine commit its `engine.pin` names; and the pins that contain the engine commit under test. */
  pins?: Record<string, string>
  pinContains?: string[]
}

function harness(over: Partial<World> = {}, extra: Partial<DeliveryDeps> = {}) {
  const statuses = new Map<string, string>()
  const w: World = {
    autonomous: true,
    sessions: [
      { id: 'leader', harness: 'claude', model: 'claude-opus-5-5', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' },
      { id: 'author', harness: 'claude', model: 'claude-opus-5-5', role: 'worker', alive: true, cwd: '/r/.wt/a', worktree: true, rootPath: '/r', taskId: 't1', subtaskId: 's1', label: 'impl', createdAt: '2026-11-07T00:00:00Z' },
      { id: 'qa', harness: 'claude', model: 'claude-sonnet-5-5', role: 'worker', alive: true, cwd: '/r/.wt/q', worktree: true, rootPath: '/r', taskId: 't1', subtaskId: 's1', label: 'QA fluxo', createdAt: '2026-11-07T01:00:00Z' },
    ],
    releaseRuns: [], tags: [], prFiles: [{ filename: 'a.ts', status: 'modified' }], checkRuns: [{ name: 'ci', conclusion: 'success' }],
    pr: { number: 7, state: 'MERGED', headRefOid: 'abc123', mergeCommit: { oid: 'merge1' } }, onMain: 'ahead', head: 'abc123', memory: 8 * 1024 ** 3,
    ...over,
  }
  const facts: GateFacts = {
    blockedSubtasks: async () => w.blocked ?? [],
    subtask: async id => (id === 's1' || id === 's2' || id === 's3' ? { id, taskId: id === 's3' ? 't2' : 't1', title: id, status: statuses.get(id) ?? w.status ?? 'todo', groupMember: false, blockedBy: id === 's2' ? ['s1'] : [], staged: { prompt: 'do it', harness: 'claude', model: 'claude-opus-5-5', effort: 'high', account: 'acc_1', cwd: '/r' } } : null),
    sessions: async () => w.sessions,
    budgets: async () => [{ harness: 'claude', account: 'acc_1', fiveHourPct: 20, weekPct: 30, stale: false }],
    memoryBytes: async () => w.memory,
    topCap: async () => 2,
    git: async (_cwd, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--verify') { const full = w.fullShas?.[args[2]!.replace('^{commit}', '')]; if (full) return `${full}\n`; throw new Error('fatal: Needed a single revision') }
      if (args[0] === 'rev-parse') return `${w.head}\n`
      if (args[0] === 'status') return ''
      if (args[0] === 'symbolic-ref') return 'feat/x\n'
      if (args[0] === 'ls-remote') return `${w.remoteHead ?? w.head}\trefs/heads/feat/x\n`
      return ''
    },
    repoCwd: async () => '/r',
    gh: async (_cwd, args) => {
      const a = args.join(' ')
      calls.gh.push(a)
      calls.ghCwd.push(_cwd)
      // CICLO.RECONCILE-2: the batch read of a repository's merged PRs (title + body), one call per repository.
      if (a.startsWith('pr list') && a.includes('--limit 300') && w.batchFail) throw new Error('gh: not logged in')
      if (a.startsWith('pr list') && a.includes('--limit 300')) return JSON.stringify(w.batchPrs?.[args[args.indexOf('-R') + 1]!] ?? [])
      if (a.includes('contents/engine.pin?ref=')) { const pin = w.pins?.[/ref=(\S+)/.exec(a)![1]!]; if (!pin) throw new Error('gh: HTTP 404'); return Buffer.from(JSON.stringify({ ref: pin })).toString('base64') }
      if (a.includes('agentistics-engine/compare/')) return JSON.stringify({ status: w.pinContains?.includes(a.split('...')[1]!.split(' ')[0]!) ? 'ahead' : 'diverged' })
      if (a.startsWith('pr list')) {
        const key = args[args.indexOf('--head') + 1] && args.includes('--head') ? args[args.indexOf('--head') + 1]! : args.includes('--search') ? args[args.indexOf('--search') + 1]! : '*'
        return JSON.stringify(w.prList?.[key] ?? w.prList?.['*'] ?? [])
      }
      const pulls = /commits\/([^/]+)\/pulls$/.exec(a)
      if (pulls) return JSON.stringify(w.commitPulls?.[pulls[1]!] ?? [])
      if (a.includes('check-runs') && w.checksError) throw new Error('gh: HTTP 502')
      if (a.includes('check-runs')) return JSON.stringify({ check_runs: w.checkRuns })
      if (a.includes('/files')) return JSON.stringify(w.prFiles)
      if (a.startsWith('run list')) return JSON.stringify(w.runsRepo && !a.includes(`-R ${w.runsRepo}`) ? [] : w.releaseRuns)
      // gh api repos/<o>/<r>/git/ref/tags/<name>: the tag by its exact name (404 → gh exits non-zero).
      if (a.includes('/git/ref/tags/')) {
        if (w.runsRepo && !a.includes(`repos/${w.runsRepo}/`)) throw new Error('gh: HTTP 404')
        const t = w.tags.find(x => a.endsWith(`/git/ref/tags/${x.name}`))
        if (!t) throw new Error('gh: HTTP 404')
        return JSON.stringify({ ref: `refs/tags/${t.name}`, object: { sha: t.commit.sha, type: 'commit' } })
      }
      // gh api --paginate repos/<o>/<r>/git/matching-refs/tags/v: every release ref, in GitHub's own shape (QUADRO.ESTADO-REAL).
      if (a.includes('/git/matching-refs/tags/')) return JSON.stringify(w.tags.map(t => ({ ref: `refs/tags/${t.name}`, object: { sha: t.commit.sha, type: 'commit' } })))
      if (a.includes('/tags')) return JSON.stringify(w.tags)
      if (a.includes('/compare/') && a.includes('...main')) return JSON.stringify({ status: w.onMain })
      if (a.includes('/compare/')) return JSON.stringify({ status: w.notContained?.some(s => a.includes(`/compare/${s}...`)) ? 'diverged' : 'ahead' })
      if (a.startsWith('pr view')) return JSON.stringify(w.pr)
      return '{}'
    },
  }
  const calls = { gh: [] as string[], ghCwd: [] as string[], owner: [] as Array<{ text: string; kind: string }>, session: [] as Array<{ id: string; text: string }>, status: [] as Array<{ id: string; phase: Phase }>, ci: [] as Array<DeliveryCi | null>, steps: [] as number[], emits: [] as Array<{ type: string; payload: Record<string, unknown> }>, comments: [] as string[] }
  let now = Date.parse('2026-11-07T02:00:00Z')
  const svc = createDeliveryService({
    store: createDeliveryStore(join(dir, 'deliveries.json')),
    facts,
    board: {
      setPhaseStatus: async (id, phase) => { calls.status.push({ id, phase }); if (w.boardRefuses?.phase === phase) return { ok: false, message: w.boardRefuses.message }; if (w.projectPhaseStatus) statuses.set(id, PHASE_STATUS[phase].id); return w.boardWriteFails ? { ok: false, message: 'board write failed' } : { ok: true } },
      setCi: async (_id, ci) => { calls.ci.push(ci) },
      logStep: async (_t, _s, n) => { calls.steps.push(n) },
      comment: async (_t, _s, body) => { calls.comments.push(body) },
      subtaskFinished: async id => w.finished?.includes(id) ?? false,
      stage: async () => ({ ok: true }),
    },
    notify: {
      session: async (id, text) => { calls.session.push({ id, text }); return w.wakeOk !== false },
      owner: async (text, kind) => { calls.owner.push({ text, kind }) },
    },
    autonomous: async () => w.autonomous,
    emit: async (type, payload) => { calls.emits.push({ type, payload }) },
    merge: async () => ({ ok: true, mergeSha: 'merge1', pr: 7 }),
    now: () => now,
    ...extra,
  })
  return { svc, w, calls, facts, advance: (ms: number) => { now += ms } }
}

async function walkToQa(svc: ReturnType<typeof harness>['svc']) {
  await svc.configure('s1', { leaderSessionId: 'leader', versionTarget: '2.200.8' }, 'leader')
  expect((await svc.transition('s1', 'executando', {}, 'leader')).ok).toBe(true)
  const qa = await svc.transition('s1', 'qa', {}, 'author')
  expect(qa.ok).toBe(true)
}

describe('delivery service', () => {
  test('a delivery event does not deadlock the engine timer that is holding the serial event bus', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let emitted = false
    try {
      await emitEvent('subtarefa.preparada', { subtarefa: 'g1' }, { emit: async () => { emitted = true; await held } })
      expect(emitted).toBe(true)
    } finally { release() }
  }, 1000)
  test('extending an existing piece retains every explicit request link', async () => {
    const requests = ['p-1', 'p-2'].map(id => ({ id, taskId: 't1', sessionId: 'old', text: id, at: '2026-11-07T01:00:00Z', state: 'open', linkedSubtaskIds: [] as string[] }))
    const h = harness({}, { requests: async () => requests })
    await h.svc.stage('s1', {}, 'leader', { pedidoId: 'p-1' })
    await h.svc.stage('s1', {}, 'leader', { pedidoId: 'p-2' })
    expect((await h.svc.get('s1'))?.pedidoIds).toEqual(['p-1', 'p-2'])
    expect((await h.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
  })
  test('an unstaged request wakes a busy leader once at 10 minutes and retains that mark across restart', async () => {
    const request = { id: 'p-1', taskId: 't1', sessionId: 'retired', text: 'Fix the history column', at: '2026-11-07T02:00:00.000Z', state: 'open', linkedSubtaskIds: [] as string[] }
    const requests = async () => [request]
    const h = harness({}, { requests })
    h.advance(10 * 60_000 - 1)
    expect((await h.svc.tick()).actions).toEqual([])
    h.advance(1)
    expect((await h.svc.tick()).actions).toContain('request-wake leader:p-1')
    expect(h.calls.session[0]?.text).toContain('agentistics_task_stage')
    expect(h.calls.owner).toEqual([])
    h.w.sessions = [{ ...h.w.sessions[0]!, id: 'replacement' }]
    h.advance(1)
    // One successful nudge per PEDIDO, including after handoff.
    expect((await h.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
    h.advance(30 * 60_000)
    expect((await h.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
    const restarted = harness({ sessions: h.w.sessions }, { requests })
    restarted.advance(10 * 60_000 + 1)
    expect((await restarted.svc.tick()).actions).toEqual([])
    await restarted.svc.stage('s1', {}, 'replacement', { pedidoId: request.id })
    restarted.advance(31 * 60_000)
    expect((await restarted.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
  })

  test('failed request wakes retry; a linked member whose group is staged needs no reminder', async () => {
    const request = { id: 'p-1', taskId: 't1', sessionId: 'old', text: 'Fix the queue', at: '2026-11-07T01:00:00.000Z', state: 'linked', linkedSubtaskIds: ['s1'] }
    const h = harness({ wakeOk: false, sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] }, { requests: async () => [request] })
    const base = h.facts.subtask
    h.facts.subtask = async id => { const s = await base(id); return s ? { ...s, staged: undefined } : null }
    expect((await h.svc.tick()).actions).toContain('request-wake-failed leader:p-1')
    h.w.wakeOk = true
    expect((await h.svc.tick()).actions).toEqual([])
    h.advance(30 * 60_000)
    expect((await h.svc.tick()).actions).toContain('request-wake leader:p-1')
    const original = (await base('s1'))!
    h.facts.subtask = async id => id === 's1' ? { ...original, groupMember: true, parentGroupId: 'g1' } : id === 'g1' ? { ...original, id } : null
    h.advance(31 * 60_000)
    expect((await h.svc.tick()).actions).toEqual([])
    expect(h.calls.owner).toEqual([])
    const ops = deliveryHostOps(async () => h.svc, () => h.facts)
    expect(await ops['predispatch-completo']({ subtaskIds: ['s1'] })).toEqual({ ok: true, complete: ['s1'], incomplete: [] })
  })

  describe('FLUXO.AVISOS — the owner-request reminder', () => {
    const req = (over: Record<string, unknown> = {}) => ({ id: 'p-1', taskId: 't1', sessionId: 'old', text: 'Fix the queue', at: '2026-11-07T01:00:00.000Z', state: 'open', linkedSubtaskIds: [] as string[], ...over })

    test('a QUESTION is answered by the leader, never chased as a pending pre-dispatch', async () => {
      const h = harness({}, { requests: async () => [req({ text: 'e o deploy?' })] })
      expect((await h.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
      expect(h.calls.session).toEqual([])
    })

    // FLUXO.ALARMES (rows 23, 41): the pieces were dequeued by the leader to open by hand and had a live QA filed.
    const linked = () => req({ state: 'linked', linkedSubtaskIds: ['s1'] })
    const unstaged = (h: ReturnType<typeof harness>) => { const base = h.facts.subtask; h.facts.subtask = async id => { const s = await base(id); return s ? { ...s, staged: undefined } : null } }
    const wakes = (a: string[]) => a.filter(x => x.startsWith('request-wake'))

    test('rows 72–77: four real pedidos with obsolete automatic links stay attended for eight hours', async () => {
      const requests = [
        ['p-ad54ee703440', 's-c1325fea44'],
        ['p-1e0a73ba9818', 's-770666ca93'],
        ['p-b34a7954f0e6', 's-0ec27638a9'],
        ['p-b007d17fbe7d', 's-a6e0f2c051'],
      ].map(([id, old]) => ({ ...req(), id: id!, state: 'linked', linkedSubtaskIds: [old!] }))
      const h = harness({ sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] }, { requests: async () => requests })
      const links: Array<[string, Phase, string[]]> = [
        ['s-48d59499b6', 'executando', ['p-ad54ee703440', 'p-b34a7954f0e6', 'p-b007d17fbe7d']],
        ['s-1aecba58b9', 'executando', ['p-b007d17fbe7d']],
        ['s-7600e82a42', 'executando', ['p-b34a7954f0e6']],
        ['s-5a54b9e5dc', 'fila', ['p-1e0a73ba9818']],
      ]
      const base = (await h.facts.subtask('s1'))!
      h.facts.subtask = async id => ({ ...base, id, staged: links.some(([sub]) => sub === id) ? { ...base.staged!, harness: 'codex', model: 'gpt-6.1-sol' } : undefined })
      const store = createDeliveryStore(join(dir, 'deliveries.json'))
      await store.update(doc => {
        for (const [subtaskId, phase, pedidoIds] of links) doc.deliveries[subtaskId] = {
          subtaskId, taskId: 't1', phase, pedidoIds, revision: 2,
          gates: { predispatch: { ok: true, at: '2026-11-07T01:00:00Z', revision: 2 } },
          humanGates: [], approvals: {}, skips: [], history: [], createdAt: '2026-11-07T01:00:00Z', updatedAt: '2026-11-07T01:00:00Z',
          ...(phase === 'fila' ? { queueHold: { kind: 'nao', reason: 'opened by hand; do not duplicate', at: '2026-11-07T01:00:00Z', actor: 'leader' } } : {}),
        }
      }, { guard: unattributedContext() })
      for (let tick = 0; tick <= 48; tick++) {
        expect(wakes((await h.svc.tick()).actions)).toEqual([])
        h.advance(10 * 60_000)
      }
      expect(h.calls.session.filter(c => c.text.includes('[entrega pedidos]'))).toEqual([])
    })

    test.each(['gate', 'executando', 'held', 'closed', 'dequeued'] as const)('an attended %s delivery needs no surviving staged draft or worker', async shape => {
      const h = harness({ sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] }, { requests: async () => [linked()] })
      unstaged(h)
      const at = '2026-11-07T01:00:00Z'
      const record: DeliveryRecord = {
        subtaskId: 's1', taskId: 't1', phase: shape === 'executando' ? 'executando' : shape === 'closed' ? 'publicado' : 'fila', revision: 1,
        gates: shape === 'gate' ? { predispatch: { ok: true, at, revision: 1 } } : {},
        humanGates: [], approvals: {}, skips: [], history: [], createdAt: at, updatedAt: at,
        ...(shape === 'held' ? { queueHold: { kind: 'nao', reason: 'deliberate hold', at, actor: 'leader' } } : {}),
        ...(shape === 'dequeued' ? { dequeued: { at, reason: 'opened by hand', actor: 'leader' } } : {}),
      }
      await createDeliveryStore(join(dir, 'deliveries.json')).update(doc => { doc.deliveries.s1 = record }, { guard: unattributedContext() })
      expect(wakes((await h.svc.tick()).actions)).toEqual([])
    })

    test('one successful nudge per pedido survives eight hours, restart, leader switch and temporary read omission', async () => {
      let requests = [req()]
      const h = harness({}, { requests: async () => requests })
      expect(wakes((await h.svc.tick()).actions)).toEqual(['request-wake leader:p-1'])
      requests = []
      await h.svc.tick()
      requests = [req()]
      const restarted = harness({ sessions: [{ ...h.w.sessions[0]!, id: 'successor' }] }, { requests: async () => requests })
      for (let tick = 0; tick <= 48; tick++) {
        restarted.advance(10 * 60_000)
        expect(wakes((await restarted.svc.tick()).actions)).toEqual([])
      }
      expect(restarted.calls.session).toEqual([])
    })

    test.each(['wrong task', 'stale gate', 'expired schedule'] as const)('%s does not suppress a truly unattended request', async shape => {
      const h = harness({ sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] }, { requests: async () => [linked()] })
      unstaged(h)
      const at = '2026-11-07T01:00:00Z'
      await createDeliveryStore(join(dir, 'deliveries.json')).update(doc => {
        doc.deliveries.s1 = {
          subtaskId: 's1', taskId: shape === 'wrong task' ? 't2' : 't1', phase: 'fila', revision: 2,
          gates: { predispatch: { ok: shape !== 'expired schedule', at, revision: shape === 'stale gate' ? 1 : 2 } },
          humanGates: [], approvals: {}, skips: [], history: [], createdAt: at, updatedAt: at,
          ...(shape === 'expired schedule' ? { queueHold: { kind: 'agendar', until: at, reason: 'expired', at, actor: 'leader' } } : {}),
        }
      }, { guard: unattributedContext() })
      expect(wakes((await h.svc.tick()).actions)).toEqual(['request-wake leader:p-1'])
    })

    test('a dequeued piece with a LIVE session is not "unstaged": no reminder (rows 23, 41)', async () => {
      const h = harness({}, { requests: async () => [linked()] })
      await h.svc.stage('s1', {}, 'leader', { pedidoId: 'p-1' })
      expect((await h.svc.dequeue('s1', 'opened by hand', 'leader')).ok).toBe(true)
      unstaged(h)
      h.advance(60 * 60_000)
      expect(wakes((await h.svc.tick()).actions)).toEqual([])
      expect(h.calls.session).toEqual([])
    })

    test('a request whose piece has a live session and no draft is not chased either', async () => {
      const h = harness({}, { requests: async () => [linked()] })
      unstaged(h)
      expect(wakes((await h.svc.tick()).actions)).toEqual([])
    })

    test('a real unstaged request still warns', async () => {
      const h = harness({ sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] }, { requests: async () => [linked()] })
      unstaged(h)
      expect(wakes((await h.svc.tick()).actions)).toContain('request-wake leader:p-1')
    })

    test('a deliberately dequeued piece remains attended after its worker and draft are gone', async () => {
      const h = harness({ sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] }, { requests: async () => [linked()] })
      await h.svc.stage('s1', {}, 'leader', { pedidoId: 'p-1' })
      expect((await h.svc.dequeue('s1', 'opened by hand', 'leader')).ok).toBe(true)
      unstaged(h)
      h.advance(5 * 60_000)
      expect(wakes((await h.svc.tick()).actions)).toEqual([])
      h.advance(6 * 60_000)
      expect(wakes((await h.svc.tick()).actions)).toEqual([])
      h.advance(2 * 60 * 60_000)
      expect(wakes((await h.svc.tick()).actions)).toEqual([])
      expect(h.calls.session).toHaveLength(0)
    })

    test('a live session that appears between the loop and the send cancels the reminder', async () => {
      const h = harness({ sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] }, { requests: async () => [linked()] })
      unstaged(h)
      let calls = 0
      const sessions = h.facts.sessions
      h.facts.sessions = async () => { calls++; const all = await sessions(); return calls > 1 ? [...all, { id: 'qa', harness: 'claude', role: 'worker', alive: true, cwd: '/r', worktree: false, taskId: 't1', subtaskId: 's1' }] : all }
      const out = await h.svc.tick()
      expect(h.calls.session).toEqual([])
      expect(out.actions.some(a => a.startsWith('request-wake-skipped'))).toBe(true)
    })

    test('completeness is judged AGAIN right before the send: a piece staged in between cancels the reminder (item 3)', async () => {
      const request = req({ state: 'linked', linkedSubtaskIds: ['s1'] })
      const h = harness({ sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] }, { requests: async () => [request] })
      const base = h.facts.subtask
      // The loop's read says "no staging"; by the time the reminder would be typed, the leader has staged it.
      let reads = 0
      h.facts.subtask = async id => { const s = await base(id); reads++; return s && reads <= 1 ? { ...s, staged: undefined } : s }
      const out = await h.svc.tick()
      expect(h.calls.session).toEqual([])
      expect(out.actions.some(a => a.startsWith('request-wake-skipped leader:p-1'))).toBe(true)
      // The reservation was released: the clock holds no pending mark and no delivered mark.
      const clock = (await createDeliveryStore(join(dir, 'deliveries.json')).read()).requestReminders?.['p-1']
      expect(clock?.pendingAt).toBeUndefined()
      expect(clock?.at).toBeUndefined()
    })

    test('a leader that died between the loop and the send is not typed into', async () => {
      const h = harness({}, { requests: async () => [req()] })
      let calls = 0
      const sessions = h.facts.sessions
      h.facts.sessions = async () => { calls++; const all = await sessions(); return calls > 1 ? all.map(s => (s.id === 'leader' ? { ...s, alive: false } : s)) : all }
      const out = await h.svc.tick()
      expect(h.calls.session).toEqual([])
      expect(out.actions.some(a => a.startsWith('request-wake-skipped'))).toBe(true)
    })

    test('one successful nudge per pedido: a newer leader never receives the same alarm again', async () => {
      const h = harness({}, { requests: async () => [req()] })
      expect((await h.svc.tick()).actions).toContain('request-wake leader:p-1')
      h.w.sessions = [...h.w.sessions, { id: 'leader-b', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1', createdAt: '2026-11-07T03:00:00Z' }]
      h.advance(60_000)
      expect((await h.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
      h.w.sessions = h.w.sessions.map(s => (s.id === 'leader' ? { ...s, alive: false } : s))
      h.advance(60_000)
      expect((await h.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
      h.advance(30 * 60_000)
      expect((await h.svc.tick()).actions).toEqual([])
      expect(h.calls.session.map(c => c.id)).toEqual(['leader'])
    })

    test('the reminder quotes the id and the first ~80 characters, never the whole owner message (item 11)', async () => {
      const text = `Fix the queue /home/me/.agentistics/attachments/158e1f81-image.png ${'very long pasted log line '.repeat(60)}`
      const h = harness({}, { requests: async () => [req({ text })] })
      await h.svc.tick()
      const body = h.calls.session[0]!.text
      expect(body).toContain('p-1')
      expect(body).toContain('Fix the queue')
      expect(body).not.toContain('attachments')
      expect(body.length).toBeLessThan(500)
    })

    // QA 2.202.1 FINDING F3 — the "already nudged" record does not survive the NORMAL hand-off: the successor kills the
    // predecessor minutes after taking over, and from that moment `lastAlive` is false, so the successor is nudged at
    // once for the same pedido the predecessor was nudged about 3 minutes earlier (2 nudges in 3 min, one per leader).
    test('QA F3: the 30-minute cadence per pedido survives a completed leader switch (predecessor closed)', async () => {
      const h = harness({}, { requests: async () => [req()] })
      expect((await h.svc.tick()).actions).toContain('request-wake leader:p-1')
      h.w.sessions = [...h.w.sessions, { id: 'leader-b', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1', createdAt: '2026-11-07T03:00:00Z' }]
      h.advance(60_000)
      await h.svc.tick()
      h.w.sessions = h.w.sessions.map(s => (s.id === 'leader' ? { ...s, alive: false } : s)) // successor closes the old leader
      h.advance(2 * 60_000)
      expect((await h.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
    })

    // Failed/aborted sends never consume the one successful reminder. Actual failures back off; aborted sends release immediately.
    const successor = { id: 'leader-b', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1', createdAt: '2026-11-07T03:00:00Z' } as const

    test('a failed send backs off across handoff and restart, then retries once successfully', async () => {
      const h = harness({ wakeOk: false }, { requests: async () => [req()] })
      expect((await h.svc.tick()).actions).toContain('request-wake-failed leader:p-1')
      h.w.wakeOk = true
      h.w.sessions = [...h.w.sessions.map(s => (s.id === 'leader' ? { ...s, alive: false } : s)), successor]
      expect((await h.svc.tick()).actions).toEqual([])
      const restarted = harness({ sessions: h.w.sessions }, { requests: async () => [req()] })
      restarted.advance(30 * 60_000 - 1)
      expect((await restarted.svc.tick()).actions).toEqual([])
      restarted.advance(1)
      expect((await restarted.svc.tick()).actions).toContain('request-wake leader-b:p-1')
      restarted.advance(8 * 60 * 60_000)
      expect((await restarted.svc.tick()).actions).toEqual([])
    })

    test('QA r2: a leader that died BEFORE the send records nothing, so the successor hears it on the next tick', async () => {
      const h = harness({}, { requests: async () => [req()] })
      let calls = 0
      const sessions = h.facts.sessions
      h.facts.sessions = async () => { calls++; const all = await sessions(); return calls > 1 ? all.map(s => (s.id === 'leader' ? { ...s, alive: false } : s)) : all }
      expect((await h.svc.tick()).actions.some(a => a.startsWith('request-wake-skipped'))).toBe(true)
      h.facts.sessions = sessions
      h.w.sessions = [...h.w.sessions.map(s => (s.id === 'leader' ? { ...s, alive: false } : s)), successor]
      expect((await h.svc.tick()).actions).toContain('request-wake leader-b:p-1')
    })

    test('QA r2: a reservation orphaned by a crash (pendingAt, no send) does not hold the 30-minute window', async () => {
      const h = harness({}, { requests: async () => [req()] })
      const store = createDeliveryStore(join(dir, 'deliveries.json'))
      await store.update(x => { (x.requestReminders ??= {})['p-1'] = { pendingAt: new Date(Date.parse('2026-11-07T01:00:00Z')).toISOString(), leaderSessionId: 'leader' } }, { guard: unattributedContext() })
      h.w.sessions = [...h.w.sessions.map(s => (s.id === 'leader' ? { ...s, alive: false } : s)), successor]
      expect((await h.svc.tick()).actions).toContain('request-wake leader-b:p-1')
    })

    test('the delivered record survives a RESTART and does not expire after 30 minutes', async () => {
      const requests = async () => [req()]
      const h = harness({}, { requests })
      expect((await h.svc.tick()).actions).toContain('request-wake leader:p-1')
      const restarted = harness({ sessions: [...h.w.sessions.map(s => (s.id === 'leader' ? { ...s, alive: false } : s)), successor] }, { requests })
      restarted.advance(5 * 60_000)
      expect((await restarted.svc.tick()).actions.filter(a => a.startsWith('request-wake'))).toEqual([])
      restarted.advance(25 * 60_000)
      expect((await restarted.svc.tick()).actions).toEqual([])
    })
  })

  test('a staged member joining a group is folded into that group once', async () => {
    const h = harness()
    await h.svc.stage('s1', {}, 'leader')
    const original = await h.facts.subtask('s1')
    let groupDraft = { prompt: 'Group work', harness: 'claude', model: 'claude-opus-5-5', effort: 'high', account: 'acc_1' }
    h.facts.subtask = async id => id === 's1' ? { ...original!, groupMember: true, parentGroupId: 'g1' }
      : id === 'g1' ? { ...original!, id, title: 'Group', staged: groupDraft } : null
    const tick = await h.svc.tick()
    expect(tick.actions).toContain('fold s1:g1')
    expect((await h.svc.get('s1'))?.dequeued?.reason).toContain('g1')
    expect((await h.svc.get('g1'))?.phase).toBe('fila')
    expect((await h.svc.list()).filter(r => r.phase === 'fila' && !r.dequeued).map(r => r.subtaskId)).toEqual(['g1'])
    expect((await h.svc.tick()).actions).not.toContain('fold s1:g1')
  })

  test('staging proposes extending queued work in the same area, excluding withdrawn pieces', async () => {
    const h = harness()
    const base = h.facts.subtask
    h.facts.subtask = async id => {
      const sub = await base(id)
      return sub ? { ...sub, staged: { ...sub.staged, prompt: `Fix packages/web/src/pages/LivePage.tsx for ${id}` } } : null
    }
    await h.svc.stage('s1', {}, 'leader')
    const second = await h.svc.stage('s2', {}, 'leader')
    expect(second.ok && second.warnings.join(' ')).toContain('encaixe: s1')
    await h.svc.dequeue('s1', 'superseded', 'leader')
    const again = await h.svc.stage('s2', {}, 'leader')
    expect(again.ok && again.warnings.join(' ')).not.toContain('encaixe: s1')
  })

  test.each(['in_review', 'done', 'abandoned'])('tick removes stale queued work when the board says %s, once with an audit comment', async status => {
    const h = harness()
    await h.svc.stage('s1', {}, 'leader')
    h.w.status = status
    expect((await h.svc.transition('s1', 'executando', {}, 'leader')).ok).toBe(false)
    expect((await h.svc.stageRun('s1', 'leader')).ok).toBe(false)
    expect((await h.svc.tick()).actions).toContain('dequeue s1')
    expect((await h.svc.get('s1'))!.dequeued?.reason).toContain(status)
    expect(h.calls.comments).toHaveLength(1)
    expect(h.calls.status).toHaveLength(1) // staging only; cleanup never rewrites the board
    expect((await h.svc.tick()).actions).not.toContain('dequeue s1')
    expect(h.calls.comments).toHaveLength(1)
    expect(h.calls.owner).toHaveLength(0)
  })

  test('dequeue requires the task leader and a reason; preserves the record and refuses dispatch until restaged', async () => {
    const h = harness()
    await h.svc.stage('s1', {}, 'leader')
    expect((await h.svc.dequeue('s1', 'superseded', 'author')).ok).toBe(false)
    expect((await h.svc.dequeue('s1', '', 'leader')).ok).toBe(false)
    expect((await h.svc.dequeue('s1', 'superseded by another piece', 'leader')).ok).toBe(true)
    expect((await h.svc.get('s1'))!.dequeued).toMatchObject({ actor: 'leader', reason: 'superseded by another piece' })
    expect(h.calls.comments).toHaveLength(1)
    expect((await h.svc.stageRun('s1', 'leader')).ok).toBe(false)
    expect((await h.svc.transition('s1', 'executando', {}, 'leader')).ok).toBe(false)
    expect((await h.svc.dequeue('s1', 'superseded by another piece', 'leader')).ok).toBe(true)
    expect(h.calls.comments).toHaveLength(1)
    expect((await h.svc.stage('s1', {}, 'leader')).ok).toBe(true)
    expect((await h.svc.get('s1'))!.dequeued).toBeUndefined()
  })

  test('dequeue refuses work that has started', async () => {
    const h = harness()
    await h.svc.transition('s1', 'executando', {}, 'leader')
    expect((await h.svc.dequeue('s1', 'stop', 'leader')).ok).toBe(false)
  })

  test('happy path end to end, gates run by the transition itself, every phase visited', async () => {
    const { svc, w, calls, advance } = harness()
    await walkToQa(svc)
    expect((await svc.get('s1'))!.headSha).toBe('abc123')
    expect((await svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: '12 tests green' }, 'qa')).ok).toBe(true)
    const rec = (await svc.get('s1'))!
    expect(rec.qaSha).toBe('abc123')
    expect(rec.gates['qa-modelo']!.evidence).toMatchObject({ authorModel: 'claude-opus-5-5', qaModel: 'claude-sonnet-5-5' })
    expect((await svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123', detail: 'ok' }, 'leader')).ok).toBe(true)
    const merged = await svc.merge('s1', 'leader')
    expect(merged.ok && merged.record.phase).toBe('ci')
    expect((await svc.tick()).actions).toEqual([])
    advance(61_000) // the ci poll backs off between reads
    w.releaseRuns = [{ databaseId: 1, status: 'completed', conclusion: 'success', headSha: 'merge1' }]
    w.tags = [{ name: 'v2.200.8', commit: { sha: 'tagsha' } }]
    const t = await svc.tick()
    expect(t.actions[0]).toBe('publish s1:true')
    const final = (await svc.get('s1'))!
    expect(final.phase).toBe('publicado')
    expect(final.history.map(h => h.to)).toEqual(['executando', 'qa', 'revisao_lider', 'pr_merge', 'ci', 'publicado'])
    expect(calls.status.map(s => s.phase)).toEqual(['executando', 'qa', 'revisao_lider', 'pr_merge', 'ci', 'publicado'])
    expect(calls.emits.filter(e => e.type === 'entrega.etapa').map(e => e.payload.fase)).toEqual(['executando', 'qa', 'revisao_lider', 'pr_merge', 'ci', 'publicado'])
    expect(calls.ci.at(-1)).toEqual({ mergedMain: true, releaseGreen: true, tagPublished: true, tag: 'v2.200.8', pr: 7 })
    expect(calls.steps).toContain(1)
    // The owner hears ONE informational notice (published), never a decision.
    expect(calls.owner).toEqual([expect.objectContaining({ kind: 'aviso' })])
  })

  test('a step report on a piece with NO delivery record writes only the board event — nothing is adopted into the flow', async () => {
    const { svc, calls } = harness()
    expect(await svc.get('s1')).toBeNull()
    expect(await svc.stepEvent('s1', 3, 'worker')).toEqual({ ok: true, status: 200, step: 3, recorded: 'event' })
    expect(calls.steps).toEqual([3])
    expect(await svc.get('s1')).toBeNull()
  })
  test('the record-less step report refuses a bad number and an unknown subtask', async () => {
    const { svc, calls } = harness()
    expect(await svc.stepEvent('s1', 0, 'worker')).toMatchObject({ ok: false, status: 400, code: 'bad_step' })
    expect(await svc.stepEvent('s1', 2.5, 'worker')).toMatchObject({ ok: false, code: 'bad_step' })
    expect(await svc.stepEvent('nope', 2, 'worker')).toMatchObject({ ok: false, status: 404, code: 'no_such_subtask' })
    expect(calls.steps).toEqual([])
  })

  test('QA with the same model as the author is refused', async () => {
    const { svc, w } = harness()
    await walkToQa(svc)
    w.sessions[2]!.model = 'claude-opus-5-5'
    const r = await svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'x' }, 'qa')
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.status).toBe(422); expect(r.sentence).toContain('same model') }
  })

  test('never Sonnet over Sonnet', async () => {
    const { svc, w } = harness()
    w.sessions[1]!.model = 'claude-sonnet-5-5'
    w.sessions[2]!.model = 'claude-sonnet-4-6'
    await walkToQa(svc)
    const r = await svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'x' }, 'qa')
    expect(!r.ok && r.sentence).toContain('Sonnet')
  })

  test('the owner print case through the service: 422 fase_pulada', async () => {
    const { svc } = harness()
    await svc.configure('s1', { leaderSessionId: 'leader' }, 'leader')
    await svc.transition('s1', 'executando', {}, 'leader')
    const r = await svc.transition('s1', 'revisao_lider', {}, 'leader')
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.status).toBe(422); expect(r.code).toBe('fase_pulada') }
  })

  test('QA failure wakes the author with the findings; ajuste must go back through QA', async () => {
    const { svc, calls } = harness()
    await walkToQa(svc)
    expect((await svc.transition('s1', 'ajuste', { verdict: 'REPROVADO', findings: 'button misaligned' }, 'qa')).ok).toBe(true)
    expect(calls.session.at(-1)).toMatchObject({ id: 'author' })
    expect(calls.session.at(-1)!.text).toContain('button misaligned')
    expect((await svc.transition('s1', 'revisao_lider', {}, 'author')).ok).toBe(false)
    expect((await svc.transition('s1', 'qa', {}, 'author')).ok).toBe(true)
  })

  test('a merge that fails goes back to the leader review with the reason', async () => {
    const { svc, calls } = harness({}, { merge: async () => ({ ok: false, message: 'merge conflict in a.ts' }) })
    await walkToQa(svc)
    await svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')
    await svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    const r = await svc.merge('s1', 'leader')
    expect(r.ok && r.record.phase).toBe('revisao_lider')
    expect(calls.session.at(-1)!.text).toContain('merge conflict')
  })

  test('a PR deleting a file outright never merges', async () => {
    const { svc, w } = harness({ prFiles: [{ filename: 'keep.ts', status: 'removed' }] })
    await walkToQa(svc)
    await svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')
    await svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    const r = await svc.merge('s1', 'leader')
    expect(r.ok && r.record.phase).toBe('revisao_lider')
    expect(r.ok && r.record.history.at(-1)!.detail).toContain('keep.ts')
    void w
  })

  test('release that fails goes back to the leader review', async () => {
    const { svc, w } = harness()
    await walkToQa(svc)
    await svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')
    await svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    await svc.merge('s1', 'leader')
    w.releaseRuns = [{ databaseId: 2, status: 'completed', conclusion: 'failure', headSha: 'merge1' }]
    await svc.tick()
    expect((await svc.get('s1'))!.phase).toBe('revisao_lider')
  })

  test('the vaga gate refuses past the 4-worker machine ceiling and below 3 GB', async () => {
    const extra: SessionFact[] = [1, 2, 3, 4].map(i => ({ id: `w${i}`, harness: 'codex', role: 'worker', alive: true, cwd: '/x', worktree: true }))
    const { svc, w } = harness()
    w.sessions = [...w.sessions.filter(s => s.role === 'leader'), ...extra]
    const r = await svc.transition('s1', 'executando', {}, 'leader')
    expect(!r.ok && r.sentence).toContain('machine ceiling')
    w.sessions = w.sessions.filter(s => s.role === 'leader'); w.memory = 1024 ** 3
    const m = await svc.transition('s1', 'executando', {}, 'leader')
    expect(!m.ok && m.sentence).toContain('3 GB')
  })

  test('block returns to the origin phase; the leader is woken, the owner never in autonomous mode', async () => {
    const { svc, calls, advance } = harness()
    await walkToQa(svc)
    const b = await svc.block('s1', 'externo', 'GitHub Actions down', 'leader')
    expect(b.ok && b.record.phase).toBe('bloqueado')
    expect(calls.session.at(-1)!.id).toBe('leader')
    advance(31 * 60_000)
    expect((await svc.tick()).actions).toEqual(['wake s1'])
    advance(2 * 3600_000)
    expect((await svc.tick()).actions).toEqual(['defer s1'])
    expect((await svc.get('s1'))!.versionTarget).toBe('next')
    // A deferral takes the piece OUT of Bloqueado (r2): it is in the queue of the next batch, so there is nothing left to unblock.
    expect((await svc.get('s1'))!.phase).toBe('fila')
    expect((await svc.get('s1'))!.history.at(-1)!.detail).toContain('estava em qa')
    expect((await svc.unblock('s1', 'leader', 'GitHub back')).ok).toBe(false)
    expect(calls.owner).toEqual([])
  })

  test('autonomous ON: an owner decision request becomes the leader\'s safe path; nothing reaches the owner', async () => {
    const { svc, calls } = harness()
    await walkToQa(svc)
    const b = await svc.block('s1', 'decisao_do_dono', 'needs the Apple subscription', 'leader')
    expect(b.ok && b.record.block!.reason).toBe('fora_das_autorizacoes')
    expect(b.ok && b.record.block!.deferredAt).toBeTruthy()
    expect(calls.owner).toEqual([])
  })

  test('autonomous ON: an out-of-authorisation block is never parked in Bloqueado — fila, next batch, board todo, one comment, one wake', async () => {
    const { svc, calls, advance } = harness()
    await walkToQa(svc)
    const woken = calls.session.length
    const comments = calls.comments.length
    const b = await svc.block('s1', 'fora_das_autorizacoes', 'spend money', 'leader')
    expect(b.ok && b.record).toMatchObject({ phase: 'fila', versionTarget: 'next', block: { reason: 'fora_das_autorizacoes', text: 'spend money', deferredAt: expect.any(String) } })
    expect((await svc.get('s1'))!.origin).toBeUndefined()
    expect(calls.status.at(-1)).toEqual({ id: 's1', phase: 'fila' })
    expect(calls.comments.slice(comments).filter(c => c.includes('adiada para o próximo lote'))).toHaveLength(1)
    expect(calls.session.slice(woken).filter(c => c.id === 'leader' && c.text.includes('adiada'))).toHaveLength(1)
    expect(calls.owner).toEqual([])
    // Nothing chases it afterwards.
    advance(3 * 3600_000)
    expect((await svc.tick()).actions).toEqual([])
  })

  test('autonomous OFF: an owner decision reaches the owner as a decision', async () => {
    const { svc, calls } = harness({ autonomous: false })
    await walkToQa(svc)
    const b = await svc.block('s1', 'fora_das_autorizacoes', 'spend money', 'leader')
    expect(b.ok && b.record.block!.reason).toBe('decisao_do_dono')
    expect(calls.owner).toEqual([expect.objectContaining({ kind: 'decisao' })])
  })

  describe('human gates', () => {
    async function toReview(autonomous: boolean) {
      const h = harness({ autonomous })
      await h.svc.configure('s1', { humanGates: ['pr_merge'] }, 'leader')
      await walkToQa(h.svc)
      await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')
      return h
    }
    test('autonomous ON skips and records "pulado: modo autônomo"', async () => {
      const { svc, calls } = await toReview(true)
      const r = await svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
      expect(r.ok && r.record.skips).toEqual([expect.objectContaining({ phase: 'pr_merge', outcome: 'pulado: modo autônomo' })])
      expect(calls.comments.at(-1)).toContain('pulado: modo autônomo')
      expect(calls.owner.filter(o => o.kind === 'decisao')).toEqual([])
    })
    test('autonomous OFF asks the owner, waits (409), proceeds on approval; a session cannot approve', async () => {
      const { svc, calls } = await toReview(false)
      const waiting = await svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
      expect(!waiting.ok && waiting.status).toBe(409)
      expect(calls.owner.at(-1)!.kind).toBe('decisao')
      expect((await svc.approve('s1', 'pr_merge', 'approve', undefined, false)).ok).toBe(false)
      expect((await svc.approve('s1', 'pr_merge', 'approve', 'go', true)).ok).toBe(true)
      expect((await svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')).ok).toBe(true)
    })
  })

  test('a dependency unblocks itself once its sibling is published', async () => {
    const { svc, w } = harness()
    expect((await svc.block('s2', 'dependencia', 'waits for s1', 'leader')).ok).toBe(true)
    expect((await svc.tick()).actions).toEqual([])
    await walkToQa(svc)
    await svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')
    await svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    await svc.merge('s1', 'leader')
    w.releaseRuns = [{ databaseId: 1, status: 'completed', conclusion: 'success', headSha: 'merge1' }]
    w.tags = [{ name: 'v2.200.8', commit: { sha: 'merge1' } }]
    await svc.tick()
    expect((await svc.tick()).actions).toEqual(['unblock s2'])
    expect((await svc.get('s2'))!.phase).toBe('fila')
  })

  test('stage writes the pre-dispatch and records the predispatch gate', async () => {
    const { svc, calls } = harness()
    const r = await svc.stage('s1', { prompt: 'x', harness: 'claude', model: 'claude-opus-5-5', effort: 'high', account: 'acc_1' }, 'leader', { leaderSessionId: 'leader', pedidoId: 'p-1' })
    expect(r.ok && r.record.gates.predispatch!.ok).toBe(true)
    expect(calls.emits.find(e => e.type === 'subtarefa.preparada')!.payload).toMatchObject({ subtarefa: 's1', pedido: 'p-1' })
  })
})

test('two concurrent ticks wake the leader once (the tick is serialised)', async () => {
  const { svc, calls, advance } = harness()
  await walkToQa(svc)
  await svc.block('s1', 'limite', 'conta em 90%', 'leader')
  const wakesBefore = calls.session.length
  advance(31 * 60_000)
  const [a, b] = await Promise.all([svc.tick(), svc.tick()])
  expect([...a.actions, ...b.actions]).toEqual(['wake s1'])
  expect(calls.session.length - wakesBefore).toBe(1)
})


// ------------------------------------------------------------------------------------- QA fix round (07/11)

async function toPrMerge(h: ReturnType<typeof harness>) {
  await walkToQa(h.svc)
  expect((await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')).ok).toBe(true)
  await h.svc.configure('s1', { pr: 7 }, 'leader')
  expect((await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')).ok).toBe(true)
}

describe('H1 — the merge is verified on the host', () => {
  test('a caller-supplied merge sha with no merged PR does not reach ci', async () => {
    const h = harness({ pr: { number: 7, state: 'OPEN', headRefOid: 'abc123', mergeCommit: null } })
    await toPrMerge(h)
    const r = await h.svc.transition('s1', 'ci', { mergeSha: 'deadbeef-never-merged' }, 'worker')
    expect(r.ok).toBe(false)
    if (!r.ok) { expect(r.sentence).toContain('mergeado'); expect(r.sentence).toContain('not merged') }
    expect((await h.svc.get('s1'))!.phase).toBe('pr_merge')
  })
  test('a merged PR whose merge commit is not on origin/main is refused', async () => {
    const h = harness({ onMain: 'behind' })
    await toPrMerge(h)
    const r = await h.svc.transition('s1', 'ci', {}, 'leader')
    expect(!r.ok && r.sentence).toContain('not on origin/main')
  })
  test('a PR merged from a head other than the sha QA approved is refused', async () => {
    const h = harness({ pr: { number: 7, state: 'MERGED', headRefOid: 'other999', mergeCommit: { oid: 'merge1' } } })
    await toPrMerge(h)
    const r = await h.svc.transition('s1', 'ci', {}, 'leader')
    expect(!r.ok && r.sentence).toContain('not the sha QA approved')
  })
  test('the merge sha is the PR\'s, whatever the caller states', async () => {
    const h = harness()
    await toPrMerge(h)
    const r = await h.svc.transition('s1', 'ci', { mergeSha: 'caller-made-up' }, 'worker')
    expect(r.ok && r.record.mergeSha).toBe('merge1')
  })
})

describe('H2 — the QA and the author come from the registry, not from a caller', () => {
  const world = () => ({
    sessions: [
      { id: 'leader', harness: 'claude', model: 'claude-opus-5-5', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' },
      { id: 'author', harness: 'claude', model: 'claude-sonnet-5-5', role: 'worker', alive: true, cwd: '/r/.wt/a', worktree: true, rootPath: '/r', taskId: 't1', subtaskId: 's1', label: 'impl' },
      { id: 'qa', harness: 'claude', model: 'claude-sonnet-4-6', role: 'worker', alive: true, cwd: '/r/.wt/q', worktree: true, rootPath: '/r', taskId: 't1', subtaskId: 's1', label: 'QA x' },
      { id: 'rand', harness: 'claude', model: 'claude-haiku-5-5', role: 'worker', alive: true, cwd: '/x', worktree: true, rootPath: '/x', taskId: 't2', subtaskId: 'other', label: 'whatever' },
    ] as SessionFact[],
  })
  test('configure ignores qaSessionId / authorSessionId (Sonnet over Sonnet still refused)', async () => {
    const h = harness(world())
    await walkToQa(h.svc)
    await h.svc.configure('s1', { qaSessionId: 'rand', authorSessionId: 'rand' }, 'leader')
    const rec = (await h.svc.get('s1'))!
    expect(rec.qaSessionId).toBeUndefined()
    expect(rec.authorSessionId).toBe('author')
    const r = await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'x' }, 'qa')
    expect(!r.ok && r.sentence).toContain('Sonnet')
  })
  test('a session of another subtask never stands for the QA, even when recorded', async () => {
    const { qaOf, authorOf } = await import('./gates')
    const { newDelivery } = await import('./machine')
    const r = { ...newDelivery({ subtaskId: 's1', taskId: 't1', at: 'x' }), qaSessionId: 'rand', authorSessionId: 'rand' }
    expect(qaOf(r, world().sessions)).toBeNull()
    expect(authorOf(r, world().sessions)).toBeNull()
  })
  test('the leader is neither author nor QA', async () => {
    const { qaOf } = await import('./gates')
    const { newDelivery } = await import('./machine')
    const s = world().sessions.map(x => (x.id === 'leader' ? { ...x, subtaskId: 's1', label: 'QA lead' } : x))
    expect(qaOf(newDelivery({ subtaskId: 's1', taskId: 't1', at: 'x' }), s)!.id).toBe('qa')
  })
  test('a worker session cannot configure; the leader of the task and the owner can', async () => {
    const h = harness()
    const worker = await h.svc.configure('s1', { versionTarget: '9.9.9' }, 'author')
    expect(!worker.ok && worker.status).toBe(403)
    expect((await h.svc.configure('s1', { versionTarget: '2.200.8' }, 'leader')).ok).toBe(true)
    expect((await h.svc.configure('s1', { versionTarget: '2.200.9' }, 'owner')).ok).toBe(true)
  })
})

describe('H3 — salvo reads the real check runs', () => {
  test('pending check runs refuse', async () => {
    const h = harness({ checkRuns: [{ name: 'ci', conclusion: 'success' }, { name: 'e2e', conclusion: null }] })
    await h.svc.configure('s1', { leaderSessionId: 'leader' }, 'leader')
    await h.svc.transition('s1', 'executando', {}, 'leader')
    const r = await h.svc.transition('s1', 'qa', {}, 'author')
    expect(!r.ok && r.sentence).toContain('pending')
  })
  test('no check run at all refuses', async () => {
    const h = harness({ checkRuns: [] })
    await h.svc.configure('s1', { leaderSessionId: 'leader' }, 'leader')
    await h.svc.transition('s1', 'executando', {}, 'leader')
    const r = await h.svc.transition('s1', 'qa', {}, 'author')
    expect(!r.ok && r.sentence).toContain('no check run')
  })
  test('an unreadable check-runs source refuses (fail closed)', async () => {
    const h = harness({ checksError: true })
    await h.svc.configure('s1', { leaderSessionId: 'leader' }, 'leader')
    await h.svc.transition('s1', 'executando', {}, 'leader')
    const r = await h.svc.transition('s1', 'qa', {}, 'author')
    expect(!r.ok && r.sentence).toContain('could not be read')
  })
  test('green runs pass and the evidence no longer claims a hook was checked', async () => {
    const h = harness()
    await walkToQa(h.svc)
    const ev = (await h.svc.get('s1'))!.gates.salvo!.evidence!
    expect(ev.checks).toBe('passed')
    expect(JSON.stringify(ev)).not.toContain('pre-commit')
  })
})

describe('M1 — HEAD must not have moved since QA', () => {
  test('a push after QA blocks revisao_lider → pr_merge', async () => {
    const h = harness()
    await walkToQa(h.svc)
    await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')
    h.w.remoteHead = 'pushed-after-qa'
    const r = await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    expect(!r.ok && r.sentence).toContain('cabeca')
    h.w.remoteHead = undefined
    expect((await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')).ok).toBe(true)
  })
})

describe('M2 — who may unblock', () => {
  test('a worker cannot lift a leader block; the leader can', async () => {
    const h = harness()
    await walkToQa(h.svc)
    await h.svc.block('s1', 'externo', 'gh down', 'leader')
    const w = await h.svc.unblock('s1', 'author', 'trust me')
    expect(!w.ok && w.status).toBe(403)
    expect((await h.svc.unblock('s1', 'leader', 'back')).ok).toBe(true)
  })
  test('an owner-decision block is lifted only by the owner (autonomous OFF)', async () => {
    const h = harness({ autonomous: false })
    await walkToQa(h.svc)
    await h.svc.block('s1', 'decisao_do_dono', 'pick one', 'leader')
    const l = await h.svc.unblock('s1', 'leader')
    expect(!l.ok && l.code).toBe('so_o_dono')
    const w = await h.svc.unblock('s1', 'author')
    expect(!w.ok && w.status).toBe(403)
    expect((await h.svc.unblock('s1', 'owner', 'chose B')).ok).toBe(true)
  })
})

describe('M5 — the human gate asks the owner ONCE and is answerable', () => {
  async function toReview() {
    const h = harness({ autonomous: false })
    await h.svc.configure('s1', { humanGates: ['pr_merge'] }, 'leader')
    await walkToQa(h.svc)
    await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')
    return h
  }
  test('three refused retries ring ONE bell', async () => {
    const h = await toReview()
    for (let i = 0; i < 3; i++) await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    expect(h.calls.owner.filter(o => o.kind === 'decisao')).toHaveLength(1)
    expect(h.calls.owner.at(-1)!.text).toContain('agentop flow approve')
  })
  test('an answer to a question nobody asked is refused; after the ask it is accepted', async () => {
    const h = await toReview()
    const early = await h.svc.approve('s1', 'pr_merge', 'approve', undefined, true)
    expect(!early.ok && early.code).toBe('nao_perguntado')
    await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    expect((await h.svc.approve('s1', 'pr_merge', 'approve', 'go', true)).ok).toBe(true)
    expect((await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')).ok).toBe(true)
  })
})

describe('L1/L5/L6/L7', () => {
  test('L1: an unreadable autonomous mode is said, not silently assumed', async () => {
    const h = harness({}, { autonomous: async () => { throw new Error('prefs unreadable') } })
    await h.svc.configure('s1', { leaderSessionId: 'leader' }, 'leader')
    const r = await h.svc.transition('s1', 'executando', {}, 'leader')
    expect(r.ok && r.warnings.join(' ')).toContain('autonomous mode could not be read')
  })
  test('L6: a subtask already in progress on the board is adopted at executando, not re-queued', async () => {
    const h = harness({ status: 'in_progress' })
    const r = await h.svc.ensure('s1')
    expect('phase' in r && r.phase).toBe('executando')
  })
  test('L7: a wake that did not reach the leader is not stamped as a wake', async () => {
    const h = harness({ wakeOk: false })
    await walkToQa(h.svc)
    await h.svc.block('s1', 'externo', 'gh down', 'leader')
    const b = (await h.svc.get('s1'))!.block!
    expect(b.lastWakeAt).toBeUndefined()
    expect(b.wakes).toBe(0)
  })
  test('L5: the ci poll backs off and publishes on ONE release read', async () => {
    const h = harness()
    await toPrMerge(h)
    await h.svc.transition('s1', 'ci', {}, 'leader')
    h.calls.gh.length = 0
    await h.svc.tick()
    expect(h.calls.gh.filter(c => c.startsWith('run list'))).toHaveLength(1)
    await h.svc.tick()
    expect(h.calls.gh.filter(c => c.startsWith('run list'))).toHaveLength(1)
    h.advance(61_000)
    h.w.releaseRuns = [{ databaseId: 1, status: 'completed', conclusion: 'success', headSha: 'merge1' }]
    h.w.tags = [{ name: 'v2.200.8', commit: { sha: 'tagsha' } }]
    h.calls.gh.length = 0
    expect((await h.svc.tick()).actions[0]).toBe('publish s1:true')
    expect(h.calls.gh.filter(c => c.startsWith('run list'))).toHaveLength(1)
  })
})

describe('M6 — the queue shows its expected slot', () => {
  test('stage reads the vaga gate at once (no more "not checked yet")', async () => {
    const h = harness()
    const r = await h.svc.stage('s1', { prompt: 'x', harness: 'claude', model: 'claude-opus-5-5', effort: 'high', account: 'acc_1' }, 'leader', { leaderSessionId: 'leader' })
    expect(r.ok && r.record.gates.vaga).toMatchObject({ ok: true })
  })
  test('the minute tick re-reads the slot of a queued piece every few minutes, and not every minute', async () => {
    const h = harness()
    await h.svc.stage('s1', { prompt: 'x', harness: 'claude', model: 'claude-opus-5-5', effort: 'high', account: 'acc_1' }, 'leader', { leaderSessionId: 'leader' })
    h.w.memory = 1024 ** 3 // the machine got tight
    await h.svc.tick()
    expect((await h.svc.get('s1'))!.gates.vaga!.ok).toBe(true) // inside the refresh window: untouched
    h.advance(6 * 60_000)
    await h.svc.tick()
    const vaga = (await h.svc.get('s1'))!.gates.vaga!
    expect(vaga.ok).toBe(false)
    expect(vaga.reason).toContain('3 GB')
  })
})

describe('BLOQUEIO.ORFAO — a board-blocked piece with no delivery record is chased like any other', () => {
  const orphan = (over: Partial<BlockedSubtaskFact> = {}): BlockedSubtaskFact => ({ id: 's9', taskId: 't1', title: 'peça antiga', blockedBy: [], groupMember: false, since: '2026-11-07T01:50:00Z', ...over })

  test('QA: 60 legacy pieces do not send 60 wakes to one leader', async () => {
    const h = harness({ blocked: Array.from({ length: 60 }, (_, i) => orphan({ id: `s${100 + i}` })) })
    await h.svc.tick()
    expect(h.calls.session.length).toBeLessThanOrEqual(1)
  })

  test('QA: a finished sibling unblocks the adopted piece', async () => {
    let finished = false
    const h = harness({ blocked: [orphan({ id: 's2', blockedBy: ['s1'] })] })
    // Use the real service and disk store, with a board dependency that later completes.
    const base = h.svc
    await base.tick()
    const facts: GateFacts = {
      subtask: async id => ({ id, taskId: 't1', title: id, status: 'blocked', groupMember: false, blockedBy: ['s1'] }),
      sessions: async () => h.w.sessions, budgets: async () => [], memoryBytes: async () => null, topCap: async () => 2,
      git: async () => '', gh: async () => '{}',
    }
    const restarted = createDeliveryService({
      store: createDeliveryStore(join(dir, 'deliveries.json')), facts,
      board: { setPhaseStatus: async () => ({ ok: true }), setCi: async () => {}, logStep: async () => {}, comment: async () => {}, subtaskFinished: async () => finished, stage: async () => ({ ok: true }) },
      notify: { session: async () => true, owner: async () => {} }, autonomous: async () => true,
      emit: async () => {}, merge: async () => ({ ok: true, mergeSha: 'merge1', pr: 7 }), now: () => Date.parse('2026-11-07T02:01:00Z'),
    })
    finished = true
    await restarted.tick()
    expect((await restarted.get('s2'))!.phase).toBe('fila')
  })

  test('QA: a leader dying after adoption is replaced by the live leader', async () => {
    const h = harness({ blocked: [orphan()] })
    await h.svc.tick()
    h.w.sessions = [{ id: 'replacement', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }]
    h.w.wakeOk = false
    h.advance(31 * 60_000)
    await h.svc.tick()
    expect(h.calls.session.at(-1)!.id).toBe('replacement')
  })

  // The QA's original expectation here was that a group member IS adopted and stays parked in Bloqueado after its deferral. Both
  // halves are the defects the r2 brief fixes (6: a member is never a delivery of its own; 5: a deferral leaves Bloqueado).
  test('QA (r2 contract): a group member is never adopted; its block is chased through the group', async () => {
    const h = harness({ blocked: [orphan({ groupMember: true, since: '2026-10-25T12:00:00Z' })] })
    expect((await h.svc.tick()).actions).toEqual([])
    expect(await h.svc.get('s9')).toBeNull()
    expect(h.calls.session).toEqual([])
    expect(h.calls.comments).toEqual([])
  })

  test('QA: restart does not duplicate adoption comments or leader wakes', async () => {
    const h = harness({ blocked: [orphan()] })
    await h.svc.tick()
    const restart = harness({ blocked: [orphan()] })
    expect((await restart.svc.tick()).actions).toEqual([])
    expect(restart.calls.comments).toEqual([])
    expect(restart.calls.session).toEqual([])
  })

  test.each(['done', 'abandoned'])('QA: an adopted piece later marked %s is never chased', async status => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    h.w.blocked = []
    h.w.status = status
    h.advance(31 * 60_000)
    expect((await h.svc.tick()).actions).toEqual([])
  })

  test('adopted at bloqueado, the leader woken, then deferred after 2 h; a second tick is a no-op', async () => {
    const h = harness({ blocked: [orphan()] })
    const first = await h.svc.tick()
    expect(first.actions).toContain('adopt s9')
    const rec = (await h.svc.get('s9'))!
    expect(rec).toMatchObject({ phase: 'bloqueado', leaderSessionId: 'leader', block: { reason: 'pedido_de_bloqueio', unlocker: 'leader', since: '2026-11-07T01:50:00Z' } })
    // Woken on the adopting tick (no lastWakeAt yet), and told in a comment.
    expect(first.actions).toContain('wake s9')
    expect(h.calls.session.filter(c => c.id === 'leader' && c.text.includes('[entrega s9]'))).toHaveLength(1)
    const commentsAfterFirst = h.calls.comments.length
    // The same minute again: nothing adopted, nobody woken, no new comment.
    const second = await h.svc.tick()
    expect(second.actions).toEqual([])
    expect(h.calls.comments.length).toBe(commentsAfterFirst)
    expect(h.calls.session.filter(c => c.text.includes('[entrega s9]'))).toHaveLength(1)
    // Past 30 min the leader is woken again; past 2 h the piece is deferred (once).
    h.advance(31 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['wake s9'])
    h.advance(95 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['defer s9'])
    expect((await h.svc.get('s9'))!.block!.deferredAt).toBeTruthy()
    expect((await h.svc.tick()).actions).toEqual([])
    expect(h.calls.emits.filter(e => e.type === 'entrega.adiada')).toHaveLength(1)
    // The owner is never called, in autonomous mode or any other.
    expect(h.calls.owner).toEqual([])
  })

  test('a thirteen-day-old block is deferred on the very tick that adopts it', async () => {
    const h = harness({ blocked: [orphan({ since: '2026-10-25T12:00:00Z' })] })
    const t = await h.svc.tick()
    expect(t.actions).toEqual(['adopt s9', 'defer s9'])
    expect(h.calls.comments.some(c => c.includes('ADIADA'))).toBe(true)
  })

  test('a leaderless task gets one comment and one warning, never a loop', async () => {
    const h = harness({ blocked: [orphan()], sessions: [{ id: 'worker', harness: 'claude', role: 'worker', alive: true, cwd: '/r', worktree: false, taskId: 't1' }] })
    expect((await h.svc.tick()).actions).toEqual(['adopt s9', 'no-leader s9', 'wake-failed s9'])
    expect(h.calls.comments.filter(c => c.includes('não tem líder vivo'))).toHaveLength(1)
    expect(h.calls.owner).toEqual([expect.objectContaining({ kind: 'aviso' })])
    expect(h.calls.session).toEqual([])
    // Every later tick stays silent: no comment, no bell.
    const again = await h.svc.tick()
    expect(again.actions.every(a => a.startsWith('wake-failed'))).toBe(true)
    expect(h.calls.comments.filter(c => c.includes('não tem líder vivo'))).toHaveLength(1)
    expect(h.calls.owner).toHaveLength(1)
  })

  test('a leader that shows up later is picked up by the next tick', async () => {
    const h = harness({ blocked: [orphan()], sessions: [] })
    await h.svc.tick()
    expect((await h.svc.get('s9'))!.leaderSessionId).toBeUndefined()
    h.w.sessions = [{ id: 'leader2', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1', createdAt: '2026-11-07T02:00:00Z' }]
    h.advance(31 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['wake s9'])
    expect(h.calls.session.at(-1)!.id).toBe('leader2')
  })

  test('the leader filed on the piece wins over the task\'s newest leader', async () => {
    const h = harness({ blocked: [orphan()], sessions: [
      { id: 'newest', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1', createdAt: '2026-11-07T01:59:00Z' },
      { id: 'filed', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1', subtaskId: 's9', createdAt: '2026-11-07T01:00:00Z' },
      { id: 'dead', harness: 'claude', role: 'leader', alive: false, cwd: '/r', worktree: false, taskId: 't1', subtaskId: 's9', createdAt: '2026-11-07T01:58:00Z' },
    ] })
    await h.svc.tick()
    expect((await h.svc.get('s9'))!.leaderSessionId).toBe('filed')
  })

  test('a piece that already has a record is never re-adopted or touched', async () => {
    const h = harness({ blocked: [orphan({ id: 's1', since: '2026-10-25T12:00:00Z' })] })
    await h.svc.ensure('s1')
    const before = (await h.svc.get('s1'))!
    expect((await h.svc.tick()).actions).toEqual([])
    expect(await h.svc.get('s1')).toEqual(before)
  })

  test('an unfinished dependency is adopted as dependencia: the leader is not nagged, and it unblocks by itself', async () => {
    const h = harness({ blocked: [orphan({ id: 's2', blockedBy: ['s1'] })], status: 'todo' })
    const t = await h.svc.tick()
    expect(t.actions).toEqual(['adopt s2'])
    expect((await h.svc.get('s2'))!.block).toMatchObject({ reason: 'dependencia', unlocker: 'self' })
    expect(h.calls.session).toEqual([])
  })

  // ------------------------------------------------------------------------------------------------ r2 (QA findings)

  test('1 · a blocked TASK with no subtasks is a piece of its own, keyed by the task id, chased and deferred like the rest', async () => {
    const h = harness({ blocked: [orphan({ id: 't7', taskId: 't7', title: 'tarefa sozinha', since: '2026-11-07T01:00:00Z' })], sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't7' }] })
    expect((await h.svc.tick()).actions).toEqual(['adopt t7', 'wake t7'])
    expect(await h.svc.get('t7')).toMatchObject({ subtaskId: 't7', taskId: 't7', phase: 'bloqueado', adopted: 'board' })
    h.advance(2 * 3600_000)
    expect((await h.svc.tick()).actions).toEqual(['defer t7'])
    expect(h.calls.status).toContainEqual({ id: 't7', phase: 'fila' })
  })

  test('1 · blockedPiecesOf lists a task only when it has no subtasks of its own, and never a closed piece', () => {
    const t = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, title: id, status, updatedAt: '2026-11-01T00:00:00Z', ...over })
    const s = (id: string, taskId: string, status: string, over: Record<string, unknown> = {}) => ({ id, taskId, title: id, status, updatedAt: '2026-11-02T00:00:00Z', ...over })
    const out = blockedPiecesOf({
      tasks: [t('t1', 'blocked', { blockedReason: 'esperando a chave' }), t('t2', 'blocked'), t('t3', 'done'), t('t4', 'blocked')],
      subtasks: [s('s1', 't2', 'in_progress'), s('s2', 't3', 'blocked')],
    })
    expect(out.map(p => p.id)).toEqual(['t1', 't4', 's2'])
    expect(out.find(p => p.id === 't1')).toMatchObject({ taskId: 't1', reason: 'esperando a chave', groupMember: false })
  })

  test('2 · sixty blocked pieces are ONE message to the leader per tick, adoption is capped and the rest comes on the next ticks', async () => {
    const h = harness({ blocked: Array.from({ length: 60 }, (_, i) => orphan({ id: `s${100 + i}`, title: `peça ${i}` })) })
    const first = await h.svc.tick()
    expect(first.actions.filter(a => a.startsWith('adopt '))).toHaveLength(20)
    expect(h.calls.session).toHaveLength(1)
    expect(h.calls.session[0]!.text).toContain('20 peças bloqueadas')
    expect(h.calls.session[0]!.text).toContain('e mais 15')
    expect(h.calls.owner).toEqual([])
    // The next tick adopts the next batch and sends one more message — the first batch is not woken again inside 30 min.
    const second = await h.svc.tick()
    expect(second.actions.filter(a => a.startsWith('adopt '))).toHaveLength(20)
    expect(h.calls.session).toHaveLength(2)
    expect((await h.svc.list()).length).toBe(40)
  })

  test('2 · no leader for a whole batch is ONE bell, not one per piece', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' }), orphan({ id: 's2' }), orphan({ id: 's3' })], sessions: [] })
    await h.svc.tick()
    expect(h.calls.owner).toHaveLength(1)
    expect(h.calls.owner[0]!.text).toContain('3 peças')
  })

  test('3 · an adopted piece the board moved to done/abandoned leaves the flow quietly: record dropped, nothing said, nothing woken', async () => {
    for (const status of ['done', 'abandoned']) {
      const h = harness({ blocked: [orphan({ id: 's1' })] })
      await h.svc.tick()
      const said = { comments: h.calls.comments.length, session: h.calls.session.length }
      h.w.blocked = []
      h.w.status = status
      h.advance(31 * 60_000)
      expect((await h.svc.tick()).actions).toEqual([])
      expect(await h.svc.get('s1')).toBeNull()
      expect({ comments: h.calls.comments.length, session: h.calls.session.length }).toEqual(said)
    }
  })

  test('3 · an adopted piece unblocked on the board is dropped (no leftover record) and the board status is left as the person set it', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    h.w.blocked = []
    h.w.status = 'in_progress'
    h.advance(31 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['released s1'])
    expect(await h.svc.get('s1')).toBeNull()
    expect(h.calls.status).toEqual([])
    expect(h.calls.session).toHaveLength(1)
  })

  test('3 · a board that cannot be read never drops or releases an adopted piece', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    h.w.status = 'done'
    const down = createDeliveryService({
      store: createDeliveryStore(join(dir, 'deliveries.json')),
      facts: { blockedSubtasks: async () => { throw new Error('board down') }, pieceStatus: async () => 'done', subtask: async () => null, sessions: async () => h.w.sessions, budgets: async () => [], memoryBytes: async () => null, topCap: async () => 2, git: async () => '', gh: async () => '{}' },
      board: { setPhaseStatus: async () => ({ ok: true }), setCi: async () => {}, logStep: async () => {}, comment: async () => {}, subtaskFinished: async () => false, stage: async () => ({ ok: true }) },
      notify: { session: async () => true, owner: async () => {} }, autonomous: async () => true, emit: async () => {},
      now: () => Date.parse('2026-11-07T02:05:00Z'),
    })
    await down.tick()
    expect(await down.get('s1')).toMatchObject({ phase: 'bloqueado' })
  })

  test('4 · a leader that died after adoption is replaced before the wake, and a failed wake waits its 30 minutes instead of repeating every minute', async () => {
    const h = harness({ blocked: [orphan()] })
    await h.svc.tick()
    h.w.sessions = [{ id: 'replacement', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }]
    h.w.wakeOk = false
    h.advance(31 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['wake-failed s9'])
    expect(h.calls.session.at(-1)!.id).toBe('replacement')
    expect((await h.svc.get('s9'))!.leaderSessionId).toBe('replacement')
    const tried = h.calls.session.length
    for (let i = 0; i < 5; i++) { h.advance(60_000); expect((await h.svc.tick()).actions).toEqual([]) }
    expect(h.calls.session).toHaveLength(tried)
    h.w.wakeOk = true
    h.advance(30 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['wake s9'])
  })

  test('4 · with a dead leader and no replacement the wake is still tried (once per cadence)', async () => {
    const h = harness({ blocked: [orphan()] })
    await h.svc.tick()
    h.w.sessions = []
    h.w.wakeOk = false
    h.advance(31 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['wake-failed s9'])
    h.advance(60_000)
    expect((await h.svc.tick()).actions).toEqual([])
  })

  test('5 · a deferral takes the piece OUT of Bloqueado: back to fila, next batch, the block kept as history, the board follows, one wake', async () => {
    const h = harness({ blocked: [orphan({ title: 'peça antiga', reason: 'esperando o token' })] })
    await h.svc.tick()
    const woken = h.calls.session.length
    h.advance(121 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['defer s9'])
    expect(await h.svc.get('s9')).toMatchObject({ phase: 'fila', versionTarget: 'next', block: { text: 'esperando o token', deferredAt: expect.any(String) } })
    expect((await h.svc.get('s9'))!.origin).toBeUndefined()
    expect(h.calls.status).toContainEqual({ id: 's9', phase: 'fila' })
    expect(h.calls.comments.some(c => /adiada para o próximo lote \(bloqueio de 2 h: esperando o token\)/.test(c))).toBe(true)
    expect(h.calls.session).toHaveLength(woken + 1)
    // Out of Bloqueado, nobody chases it again, and the board still listing it blocked does not re-adopt it.
    h.advance(3 * 3600_000)
    expect((await h.svc.tick()).actions).toEqual([])
    expect(h.calls.session).toHaveLength(woken + 1)
  })

  test('5 · the same rule holds for a FLOW piece blocked inside the flow', async () => {
    const h = harness()
    await h.svc.configure('s1', { leaderSessionId: 'leader' }, 'owner')
    expect((await h.svc.transition('s1', 'executando', {}, 'leader')).ok).toBe(true)
    expect((await h.svc.block('s1', 'externo', 'o CI está fora do ar', 'leader')).ok).toBe(true)
    h.advance(121 * 60_000)
    const t = await h.svc.tick()
    expect(t.actions).toContain('defer s1')
    expect(await h.svc.get('s1')).toMatchObject({ phase: 'fila', versionTarget: 'next' })
    expect(h.calls.status.at(-1)).toEqual({ id: 's1', phase: 'fila' })
  })

  test('5 · a deferred adopted piece the board blocks AGAIN later is chased afresh', async () => {
    const h = harness({ blocked: [orphan({ since: '2026-11-07T01:00:00Z' })] })
    await h.svc.tick()
    h.advance(3 * 3600_000)
    await h.svc.tick()
    expect((await h.svc.get('s9'))!.phase).toBe('fila')
    h.w.blocked = [orphan({ since: new Date(Date.parse('2026-11-07T02:00:00Z') + 3.5 * 3600_000).toISOString() })]
    h.advance(3600_000)
    expect((await h.svc.tick()).actions).toContain('adopt s9')
    expect((await h.svc.get('s9'))!.phase).toBe('bloqueado')
  })

  test('6 · a group member is never adopted as its own delivery', async () => {
    const h = harness({ blocked: [orphan({ id: 's5', groupMember: true }), orphan({ id: 's6' })] })
    const t = await h.svc.tick()
    expect(t.actions.filter(a => a.startsWith('adopt'))).toEqual(['adopt s6'])
    expect(await h.svc.get('s5')).toBeNull()
  })

  test('6 · a blocked member counts for its GROUP piece (the Live card), and a closed group is not chased', () => {
    const s = (id: string, status: string, over: Record<string, unknown> = {}) => ({ id, taskId: 't1', title: id, status, updatedAt: '2026-11-02T00:00:00Z', ...over })
    const out = blockedPiecesOf({
      tasks: [],
      subtasks: [
        s('g1', 'in_progress', { isGroup: true }), s('m1', 'blocked', { parentGroupId: 'g1', updatedAt: '2026-11-03T00:00:00Z' }), s('m2', 'blocked', { parentGroupId: 'g1', updatedAt: '2026-11-01T00:00:00Z' }),
        s('g2', 'done', { isGroup: true }), s('m3', 'blocked', { parentGroupId: 'g2' }),
      ],
    })
    expect(out.map(p => p.id)).toEqual(['g1'])
    expect(out[0]).toMatchObject({ groupMember: false, since: '2026-11-01T00:00:00Z' })
  })

  // ------------------------------------------------------------------------------------------------ r3 (re-QA findings)

  test('r3 · 1 · an adopted piece that entered the real flow keeps its record when the board later reads done', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    expect((await h.svc.get('s1'))!.adopted).toBe('board')
    expect((await h.svc.unblock('s1', 'leader')).ok).toBe(true)
    await walkToQa(h.svc) // fila → executando → qa: head sha + gate evidence
    expect((await h.svc.block('s1', 'externo', 'o CI está fora do ar', 'leader')).ok).toBe(true)
    h.w.blocked = []
    h.w.status = 'done'
    await h.svc.tick()
    const rec = (await h.svc.get('s1'))!
    expect(rec).not.toBeNull()
    expect(rec.headSha).toBe('abc123')
    expect(rec.adopted).toBeUndefined()
    expect(rec.history.map(x => x.to)).toContain('qa')
    expect(rec.phase).toBe('bloqueado')
  })

  test('r3 · 1 · a record that still carries the adoption marker but has real history is never dropped, and loses the marker', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    expect((await h.svc.unblock('s1', 'leader')).ok).toBe(true)
    await walkToQa(h.svc)
    expect((await h.svc.block('s1', 'externo', 'preso', 'leader')).ok).toBe(true)
    // a record written by an older build: the flow history is real, the marker was never cleared
    await createDeliveryStore(join(dir, 'deliveries.json')).update(d => { d.deliveries.s1!.adopted = 'board' }, { guard: unattributedContext() })
    h.w.blocked = []
    h.w.status = 'abandoned'
    await h.svc.tick()
    const rec = (await h.svc.get('s1'))!
    expect(rec).not.toBeNull()
    expect(rec.headSha).toBe('abc123')
    expect(rec.adopted).toBeUndefined()
  })

  test('r3 · 2 · a failed board write on a deferral is retried on the next tick — silently, once per tick — until it lands', async () => {
    const h = harness({ blocked: [orphan({ id: 't7', taskId: 't7', title: 'tarefa sozinha', since: '2026-11-07T01:00:00Z' })], sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't7' }] })
    await h.svc.tick()
    h.w.boardWriteFails = true
    h.advance(2 * 3600_000)
    expect((await h.svc.tick()).actions).toEqual(['defer t7'])
    expect((await h.svc.get('t7'))!.phase).toBe('fila')
    const writes = h.calls.status.length, comments = h.calls.comments.length, wakes = h.calls.session.length
    h.advance(60_000)
    expect((await h.svc.tick()).actions).toEqual([]) // refused again: still pending, nothing said
    expect(h.calls.status.length).toBe(writes + 1)
    expect(h.calls.comments.length).toBe(comments)
    expect(h.calls.session.length).toBe(wakes)
    h.w.boardWriteFails = false
    h.advance(60_000)
    expect((await h.svc.tick()).actions).toEqual(['requeue t7'])
    expect(h.calls.status.at(-1)).toEqual({ id: 't7', phase: 'fila' })
    const after = h.calls.status.length
    h.advance(60_000)
    expect((await h.svc.tick()).actions).toEqual([])
    expect(h.calls.status.length).toBe(after) // landed: no more writes
    expect(h.calls.comments.length).toBe(comments)
    expect(h.calls.session.length).toBe(wakes)
  })

  test('r4 · a board move the board keeps refusing is retried a capped number of ticks, then dropped with ONE notice (no loop)', async () => {
    const h = harness({ blocked: [orphan({ id: 't7', taskId: 't7', title: 'tarefa sozinha', since: '2026-11-07T01:00:00Z' })], sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't7' }] })
    await h.svc.tick()
    h.w.boardWriteFails = true
    h.advance(2 * 3600_000)
    expect((await h.svc.tick()).actions).toEqual(['defer t7'])
    const wakes = h.calls.session.length, comments = h.calls.comments.length
    let gaveUp = 0
    for (let i = 0; i < 30; i++) {
      h.advance(60_000)
      gaveUp += (await h.svc.tick()).actions.filter(a => a === 'requeue-gave-up t7').length
    }
    expect(gaveUp).toBe(1)
    expect((await h.svc.get('t7'))!.block!.boardMovePending).toBeUndefined()
    expect(h.calls.session.length).toBe(wakes + 1) // exactly one notice to the leader
    expect(h.calls.comments.length).toBe(comments)
    const writes = h.calls.status.length
    h.advance(60_000)
    await h.svc.tick()
    expect(h.calls.status.length).toBe(writes) // no more writes after the cap
  })

  test('r4 · a pure adoption the board releases to In review is dropped, and a later board block is adopted afresh', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    h.w.blocked = []
    h.w.status = 'in_review'
    h.advance(60_000)
    expect((await h.svc.tick()).actions).toEqual(['released s1'])
    expect(await h.svc.get('s1')).toBeNull()
  })

  test('r3 · 3 · a blocked task keeps its blockedBy: discovery carries it, and adoption waits for the dependency instead of waking the leader', async () => {
    const t = { id: 't7', title: 't7', status: 'blocked', updatedAt: '2026-11-07T01:50:00Z', blockedBy: ['t0'] }
    const [piece] = blockedPiecesOf({ tasks: [t], subtasks: [] })
    expect(piece).toMatchObject({ id: 't7', blockedBy: ['t0'] })
    const h = harness({ blocked: [piece!], sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't7' }] })
    expect((await h.svc.tick()).actions).toEqual(['adopt t7'])
    expect((await h.svc.get('t7'))!.block).toMatchObject({ reason: 'dependencia', unlocker: 'self' })
    expect(h.calls.session).toEqual([])
    // the dependency finishes: the completed-dependency reconciliation unblocks the task-level record by itself
    h.w.finished = ['t0']
    h.advance(60_000)
    expect((await h.svc.tick()).actions).toContain('unblock t7')
    expect((await h.svc.get('t7'))!.phase).toBe('fila')
  })
})

describe('HOSTILE r3 re-QA (Opus) — BLOQUEIO.ORFAO', () => {
  const orphan = (over: Partial<BlockedSubtaskFact> = {}): BlockedSubtaskFact => ({ id: 's9', taskId: 't1', title: 'peça antiga', blockedBy: [], groupMember: false, since: '2026-11-07T01:50:00Z', ...over })

  test('HQ1 · a real flow block whose board piece the person CLOSED is never reopened on the board by the 2 h deferral', async () => {
    const h = harness()
    await walkToQa(h.svc)
    expect((await h.svc.block('s1', 'externo', 'CI fora do ar', 'leader')).ok).toBe(true)
    h.w.status = 'done' // the person closed it on the board
    const before = h.calls.status.length
    h.advance(2 * 3600_000 + 60_000)
    await h.svc.tick()
    expect(h.calls.status.slice(before).filter(s => s.id === 's1')).toEqual([])
  })

  test('HQ1b · same through adoption: adopt → unblock → real flow → block → board done → deferral must not reopen it', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    expect((await h.svc.unblock('s1', 'leader')).ok).toBe(true)
    await walkToQa(h.svc)
    expect((await h.svc.block('s1', 'externo', 'preso', 'leader')).ok).toBe(true)
    h.w.blocked = []
    h.w.status = 'done'
    await h.svc.tick()
    expect(await h.svc.get('s1')).not.toBeNull() // r3 fix holds: real history kept
    const before = h.calls.status.length
    h.advance(2 * 3600_000 + 60_000)
    await h.svc.tick()
    expect((await h.svc.get('s1'))!.headSha).toBe('abc123')
    expect(h.calls.status.slice(before).filter(s => s.id === 's1')).toEqual([])
  })

  test('HQ2 · a pure adoption released by the board, then blocked on the board AGAIN, is chased afresh', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    h.w.blocked = []
    h.w.status = 'todo'
    h.advance(60_000)
    expect((await h.svc.tick()).actions).toEqual(['released s1'])
    h.advance(3600_000) // 03:01
    h.w.status = 'blocked'
    h.w.blocked = [orphan({ id: 's1', since: '2026-11-07T03:00:00Z' })]
    const t = await h.svc.tick()
    expect(t.actions).toContain('adopt s1')
    expect((await h.svc.get('s1'))!.phase).toBe('bloqueado')
  })

  test('HQ3 · boardMovePending: the board piece goes done meanwhile → the flag clears, no write, nothing said (expected to pass)', async () => {
    const h = harness({ blocked: [orphan({ id: 't7', taskId: 't7', title: 'tarefa sozinha', since: '2026-11-07T01:00:00Z' })], sessions: [{ id: 'leader', harness: 'claude', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't7' }] })
    await h.svc.tick()
    h.w.boardWriteFails = true
    h.advance(2 * 3600_000)
    expect((await h.svc.tick()).actions).toEqual(['defer t7'])
    expect((await h.svc.get('t7'))!.block!.boardMovePending).toBe(true)
    const writes = h.calls.status.length, comments = h.calls.comments.length, wakes = h.calls.session.length
    h.w.blocked = [] // closed on the board
    h.advance(60_000)
    expect((await h.svc.tick()).actions).toEqual([])
    expect((await h.svc.get('t7'))!.block!.boardMovePending).toBeUndefined()
    expect(h.calls.status.length).toBe(writes)
    expect(h.calls.comments.length).toBe(comments)
    expect(h.calls.session.length).toBe(wakes)
  })

  test('HQ4 · pure → real → defers again → board done: record kept, no adoption marker, never dropped (expected to pass)', async () => {
    const h = harness({ blocked: [orphan({ id: 's1' })] })
    await h.svc.tick()
    expect((await h.svc.unblock('s1', 'leader')).ok).toBe(true)
    await walkToQa(h.svc)
    expect((await h.svc.block('s1', 'externo', 'preso', 'leader')).ok).toBe(true)
    h.w.blocked = []
    h.advance(2 * 3600_000 + 60_000)
    expect((await h.svc.tick()).actions).toContain('defer s1')
    const r = (await h.svc.get('s1'))!
    expect(r).toMatchObject({ phase: 'fila', versionTarget: 'next', headSha: 'abc123' })
    expect(r.adopted).toBeUndefined()
    h.w.status = 'done'
    h.advance(60_000)
    await h.svc.tick()
    expect(await h.svc.get('s1')).not.toBeNull()
  })

  // LOW-2 (r3 re-QA): a dependency-blocked adoption deferred after 2 h. Leader decision r4: leave as is (the deferral rule predates
  // this branch); the pre-dispatch gap is documented, not fixed here.
  test.skip('HQ5 · a piece adopted on an UNFINISHED dependency is not put back in the queue (board To do) while that dependency is open', async () => {
    const h = harness({ blocked: [orphan({ id: 's2', blockedBy: ['s1'], since: '2026-10-25T12:00:00Z' })] })
    await h.svc.tick()
    expect(h.calls.status.filter(s => s.id === 's2')).toEqual([])
    expect((await h.svc.get('s2'))!.phase).toBe('bloqueado')
  })
})

describe('PUBLICADO.MANIFESTO — the release says what it published', () => {
  const RELEASE = { version: '2.201.0', mergeSha: 'a201a201a201a201a201a201a201a201a201a201' }
  const GREEN = { databaseId: 9, status: 'completed', conclusion: 'success', headSha: 'a201a201a201a201a201a201a201a201a201a201', updatedAt: '2026-11-07T00:10:00Z' }
  const TAG = [{ name: 'v2.201.0', commit: { sha: 'tag201' } }]

  test('a legacy in_review piece → release → ci, then publicado on tag evidence (tick), stamped with the release time', async () => {
    const h = harness({ status: 'in_review' })
    expect(await h.svc.get('s1')).toBeNull()
    const r = await h.svc.release({ ...RELEASE, subtaskIds: ['s1', 's2'] }, 'leader')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // No green run and no tag yet: both pieces wait in ci, adopted from the board and declared in the release.
    expect(r.pieces).toEqual([{ subtaskId: 's1', phase: 'ci', changed: true }, { subtaskId: 's2', phase: 'ci', changed: true }])
    expect(r.warnings.join(' ')).toContain('not published yet')
    const rec = (await h.svc.get('s1'))!
    expect(rec).toMatchObject({ phase: 'ci', versionTarget: '2.201.0', mergeSha: 'a201a201a201a201a201a201a201a201a201a201', tag: 'v2.201.0', taskId: 't1' })
    expect(rec.history.map(x => x.to)).toEqual(['revisao_lider', 'ci'])
    expect(h.calls.status.filter(s => s.phase === 'ci').map(s => s.id)).toEqual(['s1', 's2'])
    // The release goes green and the tag appears: the minute tick publishes BOTH.
    h.advance(61_000)
    h.w.releaseRuns = [GREEN]
    h.w.tags = TAG
    expect((await h.svc.tick()).actions).toEqual(['publish s1:true', 'publish s2:true'])
    for (const id of ['s1', 's2']) {
      const done = (await h.svc.get(id))!
      expect(done.phase).toBe('publicado')
      expect(done.publishedAt).toBe('2026-11-07T00:10:00.000Z')
    }
  })

  test('the tag is already published and green → publicado at once, with the RELEASE time (not now)', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG })
    const r = await h.svc.release({ ...RELEASE, subtaskIds: ['s1', 's2'] }, 'leader')
    expect(r.ok && r.pieces.map(p => p.phase)).toEqual(['publicado', 'publicado'])
    expect(r.ok && r.publishedAt).toBe('2026-11-07T00:10:00.000Z')
    const rec = (await h.svc.get('s2'))!
    // Declared at 02:00, released at 00:10: the 24 h window starts at the release.
    expect(rec.publishedAt).toBe('2026-11-07T00:10:00.000Z')
    expect(rec.ci).toEqual({ mergedMain: true, releaseGreen: true, tagPublished: true, tag: 'v2.201.0', pr: null })
    expect(rec.history.map(x => x.to)).toEqual(['revisao_lider', 'ci', 'publicado'])
    // ONE gh read of the release for the whole batch.
    expect(h.calls.gh.filter(c => c.startsWith('run list'))).toHaveLength(1)
  })

  test('idempotent: a second run changes nothing (revision, history, board writes)', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG })
    await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    const before = JSON.stringify(await h.svc.get('s1'))
    const writes = h.calls.status.length + h.calls.comments.length
    const again = await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    expect(again.ok && again.pieces).toEqual([{ subtaskId: 's1', phase: 'publicado', changed: false }])
    expect(JSON.stringify(await h.svc.get('s1'))).toBe(before)
    expect(h.calls.status.length + h.calls.comments.length).toBe(writes)
  })

  test('a piece waiting in ci for the same release is left alone by a second run', async () => {
    const h = harness({ status: 'in_review' })
    await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    const rev = (await h.svc.get('s1'))!.revision
    const again = await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    expect(again.ok && again.pieces[0]).toEqual({ subtaskId: 's1', phase: 'ci', changed: false })
    expect((await h.svc.get('s1'))!.revision).toBe(rev)
  })

  test('refusals: done piece, unknown piece, another task, bad input, not the leader — and a refused batch writes NOTHING', async () => {
    const done = harness({ status: 'done' })
    const d = await done.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    expect(!d.ok && d.code).toBe('peca_encerrada')
    expect(await done.svc.get('s1')).toBeNull()
    const abandoned = harness({ status: 'abandoned' })
    expect((await abandoned.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader') as { code?: string }).code).toBe('peca_encerrada')

    const h = harness({ status: 'in_review' })
    const unknown = await h.svc.release({ ...RELEASE, subtaskIds: ['s1', 'nope'] }, 'leader')
    expect(!unknown.ok && unknown.status).toBe(404)
    const other = await h.svc.release({ ...RELEASE, subtaskIds: ['s1', 's3'] }, 'leader')
    expect(!other.ok && other.code).toBe('outra_tarefa')
    // s1 was valid in both refused batches and still has no record: validation comes before any write.
    expect(await h.svc.get('s1')).toBeNull()
    expect(h.calls.status).toEqual([])

    expect((await h.svc.release({ version: 'x', mergeSha: 'a201a201a201a201a201a201a201a201a201a201', subtaskIds: ['s1'] }, 'leader') as { code?: string }).code).toBe('bad_version')
    expect((await h.svc.release({ version: '2.201.0', mergeSha: 'nothex!', subtaskIds: ['s1'] }, 'leader') as { code?: string }).code).toBe('bad_merge_sha')
    expect((await h.svc.release({ ...RELEASE, subtaskIds: [] }, 'leader') as { code?: string }).code).toBe('no_subtasks')
    const stranger = await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'author')
    expect(!stranger.ok && stranger.status).toBe(403)
    expect(await h.svc.get('s1')).toBeNull()
  })

  test('a published piece cannot be declared in ANOTHER release; a blocked one must be unblocked first', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG })
    await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    const other = await h.svc.release({ version: '2.202.0', mergeSha: 'b202b202b202b202b202b202b202b202b202b202', subtaskIds: ['s1'] }, 'leader')
    expect(!other.ok && other.code).toBe('ja_publicada')
    await h.svc.block('s2', 'externo', 'waiting on a vendor', 'leader')
    const blocked = await h.svc.release({ ...RELEASE, subtaskIds: ['s2'] }, 'leader')
    expect(!blocked.ok && blocked.code).toBe('bloqueada')
  })

  test("the tag's own run FAILED: not published, the piece stays in ci with the reason and the tick NEVER sends it back (one wake only)", async () => {
    const h = harness({ status: 'in_review', releaseRuns: [{ ...GREEN, conclusion: 'failure' }], tags: TAG })
    const r = await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    expect(r.ok && r.pieces[0]!.phase).toBe('ci')
    expect(r.ok && r.warnings.join(' ')).toContain('release.yml failed for v2.201.0')
    expect((await h.svc.get('s1'))!.publishedAt).toBeUndefined()
    for (let i = 0; i < 4; i++) { h.advance(11 * 60_000); await h.svc.tick() }
    const rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('ci')
    expect(rec.releaseFailNotice?.reason).toContain('failed')
    expect(rec.gates.release?.ok).toBe(false)
    // The verb told the leader (the caller) already: the tick adds no wake for a failure that was already reported.
    expect(h.calls.session.filter(s => s.text.includes('release.yml'))).toHaveLength(0)
    // Fixed later: the next green run publishes it.
    h.w.releaseRuns = [{ ...GREEN, databaseId: 10, updatedAt: '2026-11-07T01:30:00Z' }]
    h.advance(11 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['publish s1:true'])
  })
})

// ---------------------------------------------------------------------------------------------------------------
// PUBLICADO.MANIFESTO r2 — the QA findings. Real data (gh, read-only, 2026-11-07): release.yml for v2.201.0 FAILED on
// the feat squash db7bf2f (run 42362240091) and went GREEN on the follow-up 7cede91 (run 42364227357, ended
// 10:43:20Z); the tag v2.201.0 sits on the bump commit 1bc12c5, ahead of both.
// ---------------------------------------------------------------------------------------------------------------
describe('PUBLICADO.MANIFESTO r2 — the tag is the evidence', () => {
  const SQUASH = 'db7bf2f38386bbc43e6ae9b7285896248e381ea8'
  const FIX = '7cede914231f98f6ae477fbdae082a89fc4ac5c7'
  const NEXT = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00'
  const REAL_RUNS = [
    { databaseId: 42364227357, status: 'completed', conclusion: 'success', headSha: FIX, updatedAt: '2026-11-07T10:43:20Z' },
    { databaseId: 42362240091, status: 'completed', conclusion: 'failure', headSha: SQUASH, updatedAt: '2026-11-07T10:14:51Z' },
  ]
  const REAL_TAG = [{ name: 'v2.201.0', commit: { sha: '1bc12c52efe373089747197429f6e67013ff819e' } }]
  const REPO = 'agentistics/agentistics'

  test('the v2.201.0 shape: declared with the squash whose run is RED → publicado on the tag run, publishedAt = the end of the green run', async () => {
    const h = harness({ status: 'in_review', releaseRuns: REAL_RUNS, tags: REAL_TAG })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: SQUASH, subtaskIds: ['s1', 's2'] }, 'leader')
    expect(r.ok && r.pieces.map(p => p.phase)).toEqual(['publicado', 'publicado'])
    expect(r.ok && r.publishedAt).toBe('2026-11-07T10:43:20.000Z')
    for (const id of ['s1', 's2']) {
      const rec = (await h.svc.get(id))!
      expect(rec.publishedAt).toBe('2026-11-07T10:43:20.000Z')
      expect(rec.mergeSha).toBe(SQUASH) // information only, stored as declared
    }
  })

  test('declared with the green sha works the same; the merge sha is not the criterion', async () => {
    const h = harness({ status: 'in_review', releaseRuns: REAL_RUNS, tags: REAL_TAG })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect(r.ok && r.pieces[0]!.phase).toBe('publicado')
  })

  test('even a sha unrelated to the run (a later commit) declares fine: only the tag decides', async () => {
    const h = harness({ status: 'in_review', releaseRuns: REAL_RUNS, tags: REAL_TAG })
    const o = await h.svc.release({ version: '2.201.0', mergeSha: NEXT, subtaskIds: ['s1'] }, 'leader')
    expect(o.ok && o.pieces[0]!.phase).toBe('publicado')
  })

  test('no tag yet: the piece waits in ci — a red run of ANOTHER commit never demotes a declared piece, tick after tick', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [REAL_RUNS[1]!], tags: [] })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: SQUASH, subtaskIds: ['s1', 's2'] }, 'leader')
    expect(r.ok && r.pieces.map(p => p.phase)).toEqual(['ci', 'ci'])
    expect(r.ok && r.warnings.join(' ')).toContain('tag v2.201.0 does not exist yet')
    for (let i = 0; i < 4; i++) { h.advance(11 * 60_000); expect((await h.svc.tick()).actions).toEqual([]) }
    expect((await h.svc.get('s1'))!.phase).toBe('ci')
    expect(h.calls.session.filter(s => s.text.includes('falhou'))).toHaveLength(0)
    // The tag appears with its green run: the tick publishes both, stamped with the run's end.
    h.w.releaseRuns = REAL_RUNS
    h.w.tags = REAL_TAG
    h.advance(11 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['publish s1:true', 'publish s2:true'])
    expect((await h.svc.get('s2'))!.publishedAt).toBe('2026-11-07T10:43:20.000Z')
  })

  test("the tag's run is the NEWEST run it contains: a later release's run (tag does not contain it) is ignored, a red newer one is not", async () => {
    // A later release's red run is not part of this tag: it must not decide v2.201.0.
    const later = { databaseId: 99, status: 'completed', conclusion: 'failure', headSha: NEXT, updatedAt: '2026-11-08T09:00:00Z' }
    const h = harness({ status: 'in_review', releaseRuns: [later, ...REAL_RUNS], tags: REAL_TAG, notContained: [NEXT] })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: SQUASH, subtaskIds: ['s1'] }, 'leader')
    expect(r.ok && r.pieces[0]!.phase).toBe('publicado')
  })

  test('a RED run newer than the green one that the tag DOES contain is the tag\'s own run: not published', async () => {
    const later = { databaseId: 99, status: 'completed', conclusion: 'failure', headSha: NEXT, updatedAt: '2026-11-08T09:00:00Z' }
    const red = harness({ status: 'in_review', releaseRuns: [later, ...REAL_RUNS], tags: REAL_TAG })
    const r2 = await red.svc.release({ version: '2.201.0', mergeSha: SQUASH, subtaskIds: ['s1'] }, 'leader')
    expect(r2.ok && r2.pieces[0]!.phase).toBe('ci')
  })

  test('the tag run still in progress → waits quietly (no failure, no wake)', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [{ ...REAL_RUNS[0]!, status: 'in_progress', conclusion: '' }], tags: REAL_TAG })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect(r.ok && r.pieces[0]!.phase).toBe('ci')
    expect(r.ok && r.warnings.join(' ')).toContain('not finished')
    h.advance(11 * 60_000)
    expect((await h.svc.tick()).actions).toEqual([])
    expect((await h.svc.get('s1'))!.releaseFailNotice).toBeUndefined()
  })

  test("a red tag run found by the TICK wakes the leader exactly once and keeps the piece in ci", async () => {
    const h = harness({ status: 'in_review', releaseRuns: [], tags: REAL_TAG })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect(r.ok && r.pieces[0]!.phase).toBe('ci') // tag exists, no run yet
    h.w.releaseRuns = [{ ...REAL_RUNS[0]!, conclusion: 'failure' }]
    h.advance(11 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['release-failed-notified s1:true'])
    expect(h.calls.session.filter(s => s.id === 'leader' && s.text.includes('release.yml'))).toHaveLength(1)
    for (let i = 0; i < 3; i++) { h.advance(11 * 60_000); expect((await h.svc.tick()).actions).toEqual(['release-failed-stays s1']) }
    expect(h.calls.session.filter(s => s.id === 'leader' && s.text.includes('release.yml'))).toHaveLength(1)
    expect((await h.svc.get('s1'))!.phase).toBe('ci')
  })

  test('the tick reads the tag by its exact name — not a page of the newest tags', async () => {
    const h = harness({ status: 'in_review', releaseRuns: REAL_RUNS, tags: REAL_TAG })
    await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect(h.calls.gh.some(c => c.includes('/git/ref/tags/v2.201.0'))).toBe(true)
    expect(h.calls.gh.some(c => c.includes('tags?per_page'))).toBe(false)
  })
})

describe('PUBLICADO.MANIFESTO r2 — one repository per release', () => {
  const FIX = '7cede914231f98f6ae477fbdae082a89fc4ac5c7'
  const RUN = [{ databaseId: 42364227357, status: 'completed', conclusion: 'success', headSha: FIX, updatedAt: '2026-11-07T10:43:20Z' }]
  const TAG = [{ name: 'v2.201.0', commit: { sha: '1bc12c52efe373089747197429f6e67013ff819e' } }]

  test("a piece whose newest author session worked in ANOTHER repo still publishes, and all the pieces of the call get the same verdict", async () => {
    const h = harness({ status: 'in_review', releaseRuns: RUN, tags: TAG, runsRepo: 'agentistics/agentistics' })
    // s2's newest filed session worked in the engine checkout (188 such rows on this machine).
    h.w.sessions.push({ id: 'author2', harness: 'claude', model: 'claude-opus-5-5', role: 'worker', alive: false, cwd: '/engine/.wt/b', worktree: true, rootPath: '/engine', taskId: 't1', subtaskId: 's2', label: 'impl2', createdAt: '2026-11-07T00:30:00Z' })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1', 's2'] }, 'leader')
    expect(r.ok && r.pieces.map(p => p.phase)).toEqual(['publicado', 'publicado'])
    expect(h.calls.gh.filter(c => c.startsWith('run list'))).toHaveLength(1) // computed ONCE
    expect(h.calls.ghCwd.every(c => c !== '/engine')).toBe(true)
    expect(h.calls.gh.filter(c => c.startsWith('run list')).every(c => c.includes('-R agentistics/agentistics'))).toBe(true)
  })

  test('the repository is recorded on every piece (default and --repo), validated, and the tick (later) reads it there too', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [], tags: [], runsRepo: 'acme/widgets' })
    const bad = await h.svc.release({ version: '2.201.0', mergeSha: FIX, repo: 'not a repo', subtaskIds: ['s1'] }, 'leader')
    expect(!bad.ok && bad.code).toBe('bad_repo')
    const r = await h.svc.release({ version: '2.201.0', mergeSha: FIX, repo: 'acme/widgets', subtaskIds: ['s1', 's2'] }, 'leader')
    expect(r.ok).toBe(true)
    for (const id of ['s1', 's2']) expect((await h.svc.get(id))!.releaseRepo).toBe('acme/widgets')
    h.w.releaseRuns = RUN; h.w.tags = TAG
    h.w.sessions.push({ id: 'author2', harness: 'claude', model: 'x', role: 'worker', alive: false, cwd: '/engine/.wt/b', worktree: true, rootPath: '/engine', taskId: 't1', subtaskId: 's2', label: 'impl2', createdAt: '2026-11-07T00:30:00Z' })
    h.advance(11 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['publish s1:true', 'publish s2:true'])
  })

  test('with no --repo the default agentistics/agentistics is recorded', async () => {
    const h = harness({ status: 'in_review' })
    await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect((await h.svc.get('s1'))!.releaseRepo).toBe('agentistics/agentistics')
  })

  test('re-declaring in another repository is a change; the same repository is idempotent', async () => {
    const h = harness({ status: 'in_review' })
    await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    const same = await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect(same.ok && same.pieces[0]!.changed).toBe(false)
    const moved = await h.svc.release({ version: '2.201.0', mergeSha: FIX, repo: 'acme/widgets', subtaskIds: ['s1'] }, 'leader')
    expect(moved.ok && moved.pieces[0]!.changed).toBe(true)
  })
})

describe('PUBLICADO.MANIFESTO r2 — the sha, the batch write, the blocked piece', () => {
  const FIX = '7cede914231f98f6ae477fbdae082a89fc4ac5c7'

  test('a SHORT sha is resolved to the full 40 characters by git and stored in full', async () => {
    const h = harness({ status: 'in_review', fullShas: { '7cede91': FIX } })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: '7CEDE91', subtaskIds: ['s1'] }, 'leader')
    expect(r.ok && r.mergeSha).toBe(FIX)
    expect((await h.svc.get('s1'))!.mergeSha).toBe(FIX)
  })

  test('a sha that does not resolve to 40 characters is refused with a sentence and writes nothing', async () => {
    const h = harness({ status: 'in_review' })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: 'deadbee', subtaskIds: ['s1'] }, 'leader')
    expect(!r.ok && r.code).toBe('sha_nao_resolve')
    expect(!r.ok && r.sentence).toContain('40-character')
    expect(await h.svc.get('s1')).toBeNull()
    expect(h.calls.status).toEqual([])
  })

  test('the batch is ONE store write: an I/O error mid-run changes NOTHING and returns a clean error (no throw), a re-run completes', async () => {
    const real = createDeliveryStore(join(dir, 'deliveries.json'))
    let writes = 0
    let failAt = 1
    const flaky = { path: real.path, read: () => real.read(), get: (id: string) => real.get(id), update: <T>(fn: (doc: Parameters<typeof real.update>[0] extends (d: infer D) => unknown ? D : never) => T | Promise<T>) => { writes += 1; if (writes === failAt) return Promise.reject(new Error('EIO: disk full')); return real.update(fn as never, { guard: unattributedContext() }) as Promise<T> } }
    const h = harness({ status: 'in_review' }, { store: flaky as never })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1', 's2'] }, 'leader')
    expect(!r.ok && r.code).toBe('store_erro')
    expect(!r.ok && r.sentence).toContain('EIO')
    expect(await h.svc.get('s1')).toBeNull()
    expect(await h.svc.get('s2')).toBeNull()
    expect(h.calls.status.length + h.calls.comments.length + h.calls.ci.length).toBe(0)
    failAt = -1
    const again = await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1', 's2'] }, 'leader')
    expect(again.ok && again.pieces.map(p => [p.subtaskId, p.phase, p.changed])).toEqual([['s1', 'ci', true], ['s2', 'ci', true]])
  })

  test('the whole batch lands in a single write (one store.update for the declaration)', async () => {
    const real = createDeliveryStore(join(dir, 'deliveries.json'))
    let writes = 0
    const counting = { path: real.path, read: () => real.read(), get: (id: string) => real.get(id), update: <T>(fn: (doc: Parameters<typeof real.update>[0] extends (d: infer D) => unknown ? D : never) => T | Promise<T>) => { writes += 1; return real.update(fn as never, { guard: unattributedContext() }) as Promise<T> } }
    const h = harness({ status: 'in_review' }, { store: counting as never })
    await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1', 's2'] }, 'leader')
    expect(writes).toBe(1)
  })

  test("a legacy piece BLOCKED on the board (no record yet) is refused as bloqueada — and a done one with a record too", async () => {
    const h = harness({ status: 'blocked' })
    const r = await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect(!r.ok && r.code).toBe('bloqueada')
    expect(await h.svc.get('s1')).toBeNull()
    const doneWithRecord = harness({ status: 'in_review' })
    await doneWithRecord.svc.ensure('s1')
    doneWithRecord.w.status = 'done'
    const d = await doneWithRecord.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect(!d.ok && d.code).toBe('peca_encerrada')
  })

  test('a piece that never left the queue, and one waiting for ANOTHER version, are declared WITH a warning', async () => {
    const todo = harness({ status: 'todo' })
    const t = await todo.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    expect(t.ok && t.warnings.join(' ')).toContain('never left the queue')
    const h = harness({ status: 'in_review' })
    await h.svc.release({ version: '2.201.0', mergeSha: FIX, subtaskIds: ['s1'] }, 'leader')
    const r = await h.svc.release({ version: '2.202.0', mergeSha: 'b202b202b202b202b202b202b202b202b202b202', subtaskIds: ['s1'] }, 'leader')
    expect(r.ok && r.warnings.join(' ')).toMatch(/waiting in ci for 2\.201\.0/)
  })
})

describe('PUBLICADO.MANIFESTO independent r2 QA regressions', () => {
  const SHA = '7cede914231f98f6ae477fbdae082a89fc4ac5c7'
  const RELEASE = { version: '2.201.0', mergeSha: SHA, subtaskIds: ['s1', 's2'] }
  const GREEN = { databaseId: 42364227357, status: 'completed', conclusion: 'success', headSha: SHA, updatedAt: '2026-11-07T10:43:20Z' }
  const TAG = [{ name: 'v2.201.0', commit: { sha: '1bc12c52efe373089747197429f6e67013ff819e' } }]

  for (const status of ['abandoned', 'blocked']) {
    test(`QA: already-published ${status} piece still refuses the entire declaration`, async () => {
      const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG })
      await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
      const subtask = h.facts.subtask
      h.facts.subtask = async id => {
        const sub = await subtask(id)
        return sub && id === 's1' ? { ...sub, status } : sub
      }
      const reply = await h.svc.release(RELEASE, 'leader')
      expect(reply.ok).toBe(false)
      expect(!reply.ok && reply.code).toBe(status === 'blocked' ? 'bloqueada' : 'peca_encerrada')
      expect(await h.svc.get('s2')).toBeNull()
    })
  }

  test('QA: immediate publication commits the whole batch in one write', async () => {
    const real = createDeliveryStore(join(dir, 'deliveries.json'))
    let writes = 0
    const flaky: typeof real = {
      ...real,
      update: async fn => {
        writes += 1
        if (writes === 3) throw new Error('EIO: injected third store write')
        return real.update(fn, { guard: unattributedContext() })
      },
    }
    const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG }, { store: flaky })
    const reply = await h.svc.release(RELEASE, 'leader')
    expect(reply.ok).toBe(true)
    expect(writes).toBe(1)
    expect(await Promise.all(RELEASE.subtaskIds.map(async id => (await real.get(id))?.phase))).toEqual(['publicado', 'publicado'])
  })

  test('QA: I/O failure during immediate publication must not leave a half-published release', async () => {
    const real = createDeliveryStore(join(dir, 'deliveries.json'))
    const flaky: typeof real = { ...real, update: async () => { throw new Error('EIO: injected atomic commit failure') } }
    const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG }, { store: flaky })
    const reply = await h.svc.release(RELEASE, 'leader')
    expect(!reply.ok && reply.code).toBe('store_erro')
    const phases = await Promise.all(RELEASE.subtaskIds.map(async id => (await real.get(id))?.phase ?? null))
    expect(phases).toEqual([null, null])
    expect(h.calls.status).toEqual([])
    expect(h.calls.comments).toEqual([])
    expect(h.calls.owner).toEqual([])
    expect(h.calls.session).toEqual([])
    expect(h.calls.emits).toEqual([])
  })

  test('QA: an exact existing tag must still find its green run behind 16 later releases', async () => {
    const later = Array.from({ length: 16 }, (_, i) => ({
      databaseId: 500 + i, status: 'completed', conclusion: 'success',
      headSha: (i + 1).toString(16).padStart(40, '0'),
      updatedAt: new Date(Date.parse('2026-11-08T10:00:00Z') + i * 60_000).toISOString(),
    }))
    const h = harness({ status: 'in_review', tags: TAG, releaseRuns: [...later, GREEN], notContained: later.map(r => r.headSha) })
    const reply = await h.svc.release(RELEASE, 'leader')
    expect(reply.ok && reply.pieces.map(p => p.phase)).toEqual(['publicado', 'publicado'])
    expect(reply.ok && reply.publishedAt).toBe('2026-11-07T10:43:20.000Z')
  })

  test('QA: changing repository after publication cannot silently reuse the old repository evidence', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG })
    await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    const reply = await h.svc.release({ ...RELEASE, repo: 'acme/widgets', subtaskIds: ['s1'] }, 'leader')
    expect(reply.ok).toBe(false)
    expect((await h.svc.get('s1'))!.releaseRepo).toBe('agentistics/agentistics')
  })

  test('QA: exact tag lookup paginates past 100 later runs', async () => {
    const later = Array.from({ length: 100 }, (_, i) => ({
      databaseId: 500 + i, status: 'completed', conclusion: 'success',
      headSha: (i + 1).toString(16).padStart(40, '0'), updatedAt: '2026-11-08T10:00:00Z',
    }))
    const h = harness({ status: 'in_review', tags: TAG, releaseRuns: later.slice(0, 50), notContained: later.map(r => r.headSha) })
    const gh = h.facts.gh
    const pages: string[] = []
    h.facts.gh = async (cwd, args) => {
      const path = args[1] ?? ''
      if (path.includes('/actions/workflows/')) {
        pages.push(path)
        const runs = path.endsWith('page=2') ? later.slice(50) : [GREEN]
        return JSON.stringify({ workflow_runs: runs.map(r => ({ id: r.databaseId, head_sha: r.headSha, status: r.status, conclusion: r.conclusion, updated_at: r.updatedAt })) })
      }
      return gh(cwd, args)
    }
    const reply = await h.svc.release(RELEASE, 'leader')
    expect(reply.ok && reply.pieces.map(p => p.phase)).toEqual(['publicado', 'publicado'])
    expect(reply.ok && reply.publishedAt).toBe('2026-11-07T10:43:20.000Z')
    expect(pages).toEqual([2, 3].map(page => `repos/agentistics/agentistics/actions/workflows/release.yml/runs?per_page=50&page=${page}`))
  })

  test('QA: a failed commit preserves existing ci records and all effects', async () => {
    const real = createDeliveryStore(join(dir, 'deliveries.json'))
    let fail = false
    const flaky: typeof real = { ...real, update: fn => fail ? Promise.reject(new Error('EIO: commit refused')) : real.update(fn, { guard: unattributedContext() }) }
    const h = harness({ status: 'in_review' }, { store: flaky })
    await h.svc.release(RELEASE, 'leader')
    const before = await real.read()
    const effects = structuredClone(h.calls)
    h.w.releaseRuns = [GREEN]; h.w.tags = TAG
    fail = true
    const reply = await h.svc.release(RELEASE, 'leader')
    expect(!reply.ok && reply.code).toBe('store_erro')
    expect(await real.read()).toEqual(before)
    for (const key of ['status', 'comments', 'owner', 'session', 'emits', 'ci'] as const) expect(h.calls[key]).toEqual(effects[key])
  })
})

describe('PUBLICADO.MANIFESTO r2 — the HTTP door passes --repo; auth unchanged', () => {
  const body = { version: '2.201.0', mergeSha: '7cede914231f98f6ae477fbdae082a89fc4ac5c7', repo: 'acme/widgets', subtaskIds: ['s1'] }
  test('POST /api/deliveries/release records the repo; a forged proof is 403; a verified non-leader is 403 with nothing written', async () => {
    const { deliveryRequest } = await import('./web')
    const h = harness({ status: 'in_review' })
    const verify = async (id: unknown, token: unknown) => (token === 'good' ? String(id) : null)
    const forged = await deliveryRequest('POST', '/api/deliveries/release', { ...body, session: { id: 'leader', token: 'bad' } }, { service: h.svc, verify })
    expect(forged.status).toBe(403)
    const worker = await deliveryRequest('POST', '/api/deliveries/release', { ...body, session: { id: 'author', token: 'good' } }, { service: h.svc, verify })
    expect(worker.status).toBe(403)
    expect(await h.svc.get('s1')).toBeNull()
    const ok = await deliveryRequest('POST', '/api/deliveries/release', { ...body, session: { id: 'leader', token: 'good' } }, { service: h.svc, verify })
    expect(ok.status).toBe(200)
    expect((await h.svc.get('s1'))!.releaseRepo).toBe('acme/widgets')
  })
})

describe('PUBLICADO.MANIFESTO independent r3 QA regressions', () => {
  const SHA = '7cede914231f98f6ae477fbdae082a89fc4ac5c7'
  const RELEASE = { version: '2.201.0', mergeSha: SHA, subtaskIds: ['s1', 's2'] }
  const GREEN = { databaseId: 42364227357, status: 'completed', conclusion: 'success', headSha: SHA, updatedAt: '2026-11-07T10:43:20Z' }
  const TAG = [{ name: 'v2.201.0', commit: { sha: '1bc12c52efe373089747197429f6e67013ff819e' } }]

  test('QA r3: re-running the same release after the flow itself set the board to done is idempotent', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG, projectPhaseStatus: true })
    const first = await h.svc.release(RELEASE, 'leader')
    expect(first.ok && first.pieces.map(p => p.phase)).toEqual(['publicado', 'publicado'])
    expect((await h.facts.subtask('s1'))!.status).toBe('done')
    expect((await h.facts.subtask('s2'))!.status).toBe('done')
    const effects = structuredClone(h.calls)
    const again = await h.svc.release(RELEASE, 'leader')
    expect(again.ok).toBe(true)
    expect(again.ok && again.pieces.map(p => p.changed)).toEqual([false, false])
    expect(h.calls).toEqual(effects)
  })

  test('QA r3: a human gate on publicado must not discard the declaration (non-autonomous owner present)', async () => {
    const h = harness({ status: 'in_review', releaseRuns: [GREEN], tags: TAG, autonomous: false })
    await h.svc.ensure('s1')
    await h.svc.configure('s1', { humanGates: ['publicado'] }, 'leader')
    const reply = await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    expect(reply.ok).toBe(true)
    expect((await h.svc.get('s1'))!.phase).toBe('ci')
    expect(reply.ok && reply.warnings.join(' ')).toContain('aguardando_dono')
    expect(h.calls.owner.filter(x => x.kind === 'decisao')).toHaveLength(1)
    await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    h.advance(11 * 60_000)
    await h.svc.tick()
    expect(h.calls.owner.filter(x => x.kind === 'decisao')).toHaveLength(1)
    await h.svc.approve('s1', 'publicado', 'approve', undefined, true)
    h.advance(11 * 60_000)
    await h.svc.tick()
    expect((await h.svc.get('s1'))!.phase).toBe('publicado')
  })
})

describe('PUBLICADO.MANIFESTO r4 — bounded polling and transition effects', () => {
  const SHA = '7cede914231f98f6ae477fbdae082a89fc4ac5c7'
  const RELEASE = { version: '2.201.0', mergeSha: SHA, subtaskIds: ['s1', 's2'] }
  const GREEN = { databaseId: 42, status: 'completed', conclusion: 'success', headSha: SHA, updatedAt: '2026-11-07T10:43:20Z' }
  const TAG = [{ name: 'v2.201.0', commit: { sha: '1bc12c52efe373089747197429f6e67013ff819e' } }]

  function history(h: ReturnType<typeof harness>, runs: World['releaseRuns']) {
    const gh = h.facts.gh
    const pages: number[] = []
    h.facts.gh = async (cwd, args) => {
      if ((args[1] ?? '').includes('/actions/workflows/')) {
        const page = Number(new URLSearchParams(args[1]!.split('?')[1]).get('page'))
        pages.push(page)
        return JSON.stringify({ workflow_runs: runs.slice((page - 1) * 50, page * 50).map(r => ({ id: r.databaseId, head_sha: r.headSha, status: r.status, conclusion: r.conclusion, updated_at: r.updatedAt })) })
      }
      return gh(cwd, args)
    }
    return pages
  }

  test('a bounded comparison budget resumes an old tag next tick and siblings share the poll', async () => {
    const later = Array.from({ length: 200 }, (_, i) => ({ ...GREEN, databaseId: 500 + i, headSha: (i + 1).toString(16).padStart(40, '0') }))
    const h = harness({ status: 'in_review', tags: TAG, releaseRuns: later.slice(0, 50), notContained: later.map(x => x.headSha) })
    history(h, [...later, GREEN])
    const declared = await h.svc.release(RELEASE, 'leader')
    expect(declared.ok && declared.pieces.map(x => x.phase)).toEqual(['ci', 'ci'])
    expect(declared.ok && declared.warnings.join(' ')).toContain('search paused')
    expect(h.calls.gh.filter(x => x.includes('/compare/'))).toHaveLength(150)
    h.calls.gh.length = 0
    h.advance(11 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['publish s1:true', 'publish s2:true'])
    expect(h.calls.gh.filter(x => x.startsWith('run list'))).toHaveLength(1)
    expect(h.calls.gh.filter(x => x.includes('/compare/'))).toHaveLength(51)
    expect((await h.svc.get('s2'))!.publishedAt).toBe('2026-11-07T10:43:20.000Z')
  })

  test('pagination itself is bounded, resumes past ten pages and notices new decisive red runs', async () => {
    const later = Array.from({ length: 550 }, (_, i) => ({ ...GREEN, databaseId: 500 + i, headSha: 'f'.repeat(40) }))
    const h = harness({ status: 'in_review', tags: TAG, releaseRuns: later.slice(0, 50), notContained: ['f'.repeat(40)] })
    const pages = history(h, [...later, GREEN])
    const declared = await h.svc.release(RELEASE, 'leader')
    expect(declared.ok && declared.pieces.map(x => x.phase)).toEqual(['ci', 'ci'])
    expect(pages).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10])
    h.advance(11 * 60_000)
    expect((await h.svc.tick()).actions).toEqual(['publish s1:true', 'publish s2:true'])
    expect(pages.slice(9)).toEqual([11, 12])

    // A changed first page invalidates the cursor. The new red run wins over the old green one.
    const fresh = harness({ status: 'in_review', tags: TAG, releaseRuns: later.slice(0, 50), notContained: ['f'.repeat(40)] }, { store: createDeliveryStore(join(dir, 'fresh.json')) })
    history(fresh, [...later, GREEN])
    await fresh.svc.release(RELEASE, 'leader')
    fresh.w.releaseRuns = [{ ...GREEN, databaseId: 9999, conclusion: 'failure' }]
    fresh.advance(11 * 60_000)
    await fresh.svc.tick()
    expect((await fresh.svc.get('s1'))!.phase).toBe('ci')
    expect((await fresh.svc.get('s1'))!.releaseFailNotice).toBeDefined()
  })

  test('one gated piece waits in ci while its sibling publishes; effects occur once per actual transition', async () => {
    const h = harness({ status: 'todo', tags: TAG, releaseRuns: [GREEN], autonomous: false })
    await h.svc.ensure('s1')
    await h.svc.configure('s1', { humanGates: ['publicado'] }, 'leader')
    h.calls.comments.length = 0
    const reply = await h.svc.release(RELEASE, 'leader')
    expect(reply.ok && reply.pieces.map(x => x.phase)).toEqual(['ci', 'publicado'])
    expect(h.calls.comments.map(x => x.match(/\] (.*?) \(rev/)?.[1])).toEqual(['fila → ci', 'fila → ci', 'ci → publicado'])
    expect(h.calls.status.map(x => x.phase)).toEqual(['ci', 'ci', 'publicado'])
    expect(h.calls.emits).toHaveLength(3)
    expect(h.calls.owner.map(x => x.kind)).toEqual(['decisao', 'aviso'])
    const effects = structuredClone(h.calls)
    await h.svc.release(RELEASE, 'leader')
    for (const key of ['comments', 'status', 'emits', 'owner', 'ci'] as const) expect(h.calls[key]).toEqual(effects[key])
  })

  test('done only allows an exact published identity and can add a new sibling to that release', async () => {
    const h = harness({ status: 'in_review', tags: TAG, releaseRuns: [GREEN], projectPhaseStatus: true })
    await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    const extended = await h.svc.release(RELEASE, 'leader')
    expect(extended.ok && extended.pieces.map(x => x.changed)).toEqual([false, true])
    for (const mismatch of [{ version: '2.202.0' }, { mergeSha: 'f'.repeat(40) }, { repo: 'acme/widgets' }]) {
      const reply = await h.svc.release({ ...RELEASE, ...mismatch }, 'leader')
      expect(!reply.ok && reply.code).toBe('peca_encerrada')
    }
  })

  test('concurrent retries at the same ci revision ring a human publication gate once', async () => {
    const h = harness({ status: 'in_review', autonomous: false })
    await h.svc.ensure('s1')
    await h.svc.configure('s1', { humanGates: ['publicado'] }, 'leader')
    const release = { ...RELEASE, subtaskIds: ['s1'] }
    await h.svc.release(release, 'leader')
    h.w.releaseRuns = [GREEN]; h.w.tags = TAG
    let arrivals = 0
    let ready!: () => void
    const bothReading = new Promise<void>(resolve => { ready = resolve })
    const gh = h.facts.gh
    h.facts.gh = async (cwd, args) => {
      if (args[0] === 'run') {
        if (++arrivals === 2) ready()
        await bothReading
      }
      return gh(cwd, args)
    }
    const replies = await Promise.all([h.svc.release(release, 'leader'), h.svc.release(release, 'leader')])
    expect(replies.every(x => x.ok)).toBe(true)
    expect((await h.svc.get('s1'))!.phase).toBe('ci')
    expect(h.calls.owner.filter(x => x.kind === 'decisao')).toHaveLength(1)
  })

  test('a failed gated declaration writes no asked stamp and rings no bell', async () => {
    const real = createDeliveryStore(join(dir, 'deliveries.json'))
    let fail = false
    const store: typeof real = { ...real, update: fn => fail ? Promise.reject(new Error('EIO')) : real.update(fn, { guard: unattributedContext() }) }
    const h = harness({ status: 'in_review', autonomous: false, tags: TAG, releaseRuns: [GREEN] }, { store })
    await h.svc.ensure('s1')
    await h.svc.configure('s1', { humanGates: ['publicado'] }, 'leader')
    const before = await real.read()
    const effects = structuredClone(h.calls)
    fail = true
    const reply = await h.svc.release(RELEASE, 'leader')
    expect(!reply.ok && reply.code).toBe('store_erro')
    expect(await real.read()).toEqual(before)
    for (const key of ['comments', 'status', 'emits', 'owner', 'ci'] as const) expect(h.calls[key]).toEqual(effects[key])
  })
})

describe('FLUXO.CICLO-COMPLETO — no stage after the review depends on someone remembering', () => {
  const MERGED_PR = { number: 7, state: 'MERGED', headRefOid: 'abc123', headRefName: 'feat/x', mergeCommit: { oid: 'merge1' }, mergedAt: '2026-11-07T03:00:00Z' }
  const toReview = async (h: ReturnType<typeof harness>) => {
    await walkToQa(h.svc)
    expect((await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'green' }, 'qa')).ok).toBe(true)
  }

  test('the leader merged the PR and never moved the piece: the tick moves revisao_lider → ci, then publishes from the tag that contains the merge', async () => {
    const h = harness({ prList: { 'feat/x': [MERGED_PR] } })
    await toReview(h)
    const t1 = await h.svc.tick()
    expect(t1.actions).toContain('merge-detected s1:#7')
    let rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('ci')
    expect(rec).toMatchObject({ pr: 7, mergeSha: 'merge1', mergeDetected: { pr: 7, via: 'branch feat/x' } })
    expect(rec.gates.mergeado?.ok).toBe(true)
    expect(rec.gates.delecoes?.ok).toBe(true)
    expect(rec.review).toMatchObject({ decision: 'ok', by: 'flow:entrega' })
    // ci → publicado: the first tag containing the merge (the planned 2.200.8 is a plan, not proof).
    h.w.tags = [{ name: 'v2.201.1', commit: { sha: 'tag2011' } }]
    h.w.releaseRuns = [{ databaseId: 3, status: 'completed', conclusion: 'success', headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }]
    h.advance(61_000)
    expect((await h.svc.tick()).actions).toContain('publish s1:true')
    rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('publicado')
    expect(rec.tag).toBe('v2.201.1')
    expect(rec.history.map(x => x.to)).toEqual(['executando', 'qa', 'revisao_lider', 'ci', 'publicado'])
  })

  test('a merge from another sha is REFUSED with the reason, recorded as the tick note, and never loops', async () => {
    const h = harness({ prList: { 'feat/x': [{ ...MERGED_PR, headRefOid: 'other99' }] }, pr: { number: 7, state: 'MERGED', headRefOid: 'other99', mergeCommit: { oid: 'merge1' } } })
    await toReview(h)
    const t1 = await h.svc.tick()
    expect(t1.actions.some(a => a.startsWith('merge-refused s1'))).toBe(true)
    const rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('revisao_lider')
    expect(rec.tickNote).toMatchObject({ phase: 'revisao_lider', failed: true })
    expect(rec.tickNote!.reason).toContain('not the sha QA approved')
    expect(rec.mergeDetected).toBeUndefined()
    // The next tick inside the back-off does not look again (no loop of gh calls / transitions).
    const before = h.calls.gh.length
    expect((await h.svc.tick()).actions.filter(a => a.startsWith('merge'))).toEqual([])
    expect(h.calls.gh.length).toBe(before)
  })

  test('no PR found: the piece stays with a readable reason; the PR found later moves it', async () => {
    const h = harness()
    await toReview(h)
    expect((await h.svc.tick()).actions).toContain('merge-none s1')
    expect((await h.svc.get('s1'))!.tickNote?.reason).toContain('no merged PR proven')
    h.w.prList = { 'feat/x': [MERGED_PR] }
    h.advance(61_000)
    expect((await h.svc.tick()).actions).toContain('merge-detected s1:#7')
  })

  test('a merged PR is found from the sha QA approved when the piece records no branch', async () => {
    const store = createDeliveryStore(join(dir, 'deliveries.json'))
    const h = harness({ commitPulls: { abc123: [{ number: 9, state: 'closed', merged_at: '2026-11-07T03:00:00Z', merge_commit_sha: 'merge1', head: { sha: 'abc123', ref: 'feat/y' } }] }, pr: { number: 9, state: 'MERGED', headRefOid: 'abc123', mergeCommit: { oid: 'merge1' } } }, { store })
    await toReview(h)
    await store.update(doc => { delete doc.deliveries.s1!.branch }, { guard: unattributedContext() })
    const t = await h.svc.tick()
    expect(t.actions).toContain('merge-detected s1:#9')
  })

  test('the review reminder goes to the LIVE leader (the successor after a hand-off) at 30 min, then every 2 h, at most 3 — never the owner', async () => {
    const h = harness()
    await toReview(h)
    const reminders = () => h.calls.session.filter(s => s.text.includes('[entrega revisão]'))
    h.advance(29 * 60_000)
    await h.svc.tick()
    expect(reminders()).toHaveLength(0)
    // The recorded leader handed off: the successor (newest live leader of the task) is the one reminded.
    h.w.sessions = h.w.sessions.map(s => (s.id === 'leader' ? { ...s, alive: false } : s))
    h.w.sessions.push({ id: 'leader2', harness: 'claude', model: 'claude-opus-5-5', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1', createdAt: '2026-11-07T05:00:00Z' })
    h.advance(2 * 60_000)
    await h.svc.tick()
    expect(reminders().map(r => r.id)).toEqual(['leader2'])
    expect(reminders()[0]!.text).toContain('s1')
    expect(reminders()[0]!.text).toContain('no merged PR proven')
    for (let i = 0; i < 2; i++) { h.advance(60 * 60_000); await h.svc.tick() }
    expect(reminders()).toHaveLength(2) // the second one, 2 h after the first
    for (let i = 0; i < 10; i++) { h.advance(60 * 60_000); await h.svc.tick() }
    expect(reminders()).toHaveLength(3) // capped
    expect(h.calls.owner).toEqual([])
    expect((await h.svc.get('s1'))!.reviewNudge).toMatchObject({ phase: 'revisao_lider', sent: 3 })
  })

  test('a leader action restarts the reminder clock', async () => {
    const h = harness()
    await toReview(h)
    h.advance(25 * 60_000)
    await h.svc.configure('s1', { versionTarget: '2.203.0' }, 'leader')
    h.advance(10 * 60_000)
    await h.svc.tick()
    expect(h.calls.session.filter(s => s.text.includes('[entrega revisão]'))).toHaveLength(0)
    h.advance(21 * 60_000)
    await h.svc.tick()
    expect(h.calls.session.filter(s => s.text.includes('[entrega revisão]'))).toHaveLength(1)
  })

  test('reconcile --release: dry run reports what would move and what cannot be proven; --apply writes it and announces nothing per piece', async () => {
    const h = harness({ status: 'in_review', sessions: [{ id: 'leader', harness: 'claude', model: 'claude-opus-5-5', role: 'leader', alive: true, cwd: '/r', worktree: false, taskId: 't1' }], batchPrs: { 'agentistics/agentistics': [{ number: 7, title: 'release', body: 'lists s1', headRefOid: 'head7'.padEnd(12, '0'), mergeCommit: { oid: 'abcdef1234567'.padEnd(40, '0') } }] }, tags: [{ name: 'v2.201.1', commit: { sha: 'tag2011' } }], releaseRuns: [{ databaseId: 3, status: 'completed', conclusion: 'success', headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }] }, {
      pieceHints: async id => (id === 's1' ? DECLARED(7)() : { branches: [], shas: [] }), reviewPieces: async () => [{ id: 's1', taskId: 't1', title: 's1', status: 'in_review' }, { id: 's2', taskId: 't1', title: 's2', status: 'in_review' }],
    })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok).toBe(true)
    if (!dry.ok) return
    expect(dry.apply).toBe(false)
    expect(dry.entries.find(e => e.subtaskId === 's1')).toMatchObject({ from: 'revisao_lider', to: 'publicado', pr: 7, tag: 'v2.201.1' })
    expect(dry.entries.find(e => e.subtaskId === 's2')?.reason).toContain('no merged release PR proves')
    expect(await h.svc.get('s1')).toBeNull() // nothing written
    // A worker cannot apply it.
    const denied = await h.svc.reconcile({ apply: true }, 'author')
    expect(!denied.ok && denied.code).toBe('so_o_lider')
    const applied = await h.svc.reconcile({ apply: true }, 'leader')
    expect(applied.ok && applied.entries.find(e => e.subtaskId === 's1')).toMatchObject({ to: 'publicado', applied: true })
    const rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('publicado')
    // Adopted from the board's In review, then declared released as one atomic write (the batch route, the same as a leader's `flow release`).
    expect(rec.history.at(-1)).toMatchObject({ to: 'publicado', actor: 'flow:reconcile' })
    expect(await h.svc.get('s2')).toBeNull()
    expect(h.calls.owner).toEqual([])
    expect(h.calls.session).toEqual([])
    // Idempotent: a second run finds nothing left to move for s1.
    const again = await h.svc.reconcile({ apply: true }, 'leader')
    expect(again.ok && again.entries.map(e => e.subtaskId)).toEqual(['s2'])
  })

  test('e2e: an owner WORK request walks pedido → fila → executando → qa → revisao_lider → ci → publicado, the post-review stages through the tick only', async () => {
    const { emitOwnerMessage } = await import('../flows/owner-message')
    const ask = 'Implementa o botão de exportar CSV na tela de custos'
    // The owner's composer message is recorded as an owner request (the engine turns it into the pedido below).
    const events: Array<{ id: string; payload: Record<string, unknown> }> = []
    const outcome = await emitOwnerMessage({ id: 'leader', action: 'prompt', text: ask, asTask: { priority: 'medium' } }, {
      flowsOn: () => true, row: async () => ({ id: 'leader', conversationId: 'conv-l', taskId: 't1' }), roleOf: async () => 'leader',
      mode: async () => undefined, emit: async e => { events.push(e); return true }, now: () => Date.parse('2026-11-07T02:00:00Z'),
    })
    expect(outcome).toBe('emitted')
    expect(events.map(e => e.payload.text)).toEqual([ask])
    // Ten minutes without a staged piece, the live leader is chased (never the owner) — the intake stage has its timer too.
    const pedido = { id: 'p-e2e000000001', taskId: 't1', sessionId: 'leader', text: ask, at: '2026-11-07T02:00:00.000Z', state: 'open', linkedSubtaskIds: [] as string[] }
    let spawned = 0
    const h = harness({ prList: { 'feat/x': [MERGED_PR] } }, {
      requests: async () => [pedido],
      spawn: async () => { spawned++; return { ok: true as const, sessionId: 'author' } },
    })
    h.advance(11 * 60_000)
    expect((await h.svc.tick()).actions).toContain(`request-wake leader:${pedido.id}`)
    expect(h.calls.session.find(s => s.text.includes(pedido.id))?.id).toBe('leader')
    // The leader stages the piece for the pedido (the existing intake path).
    expect((await h.svc.stage('s1', { prompt: 'do it', harness: 'claude', model: 'claude-opus-5-5', effort: 'high', account: 'acc_1' }, 'leader', { leaderSessionId: 'leader', pedidoId: pedido.id })).ok).toBe(true)
    // fila → executando: the queue asks the leader; with autonomous mode the 10-min timeout carries on as "sim".
    await h.svc.tick()
    h.advance(11 * 60_000)
    await h.svc.tick()
    expect(spawned).toBe(1)
    expect((await h.svc.get('s1'))!.phase).toBe('executando')
    // The author and the QA report (agent acts, as in production).
    expect((await h.svc.transition('s1', 'qa', {}, 'author')).ok).toBe(true)
    expect((await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'green' }, 'qa')).ok).toBe(true)
    // From here on NOTHING but the tick: merged PR → ci, green tag → publicado.
    h.advance(61_000)
    expect((await h.svc.tick()).actions).toContain('merge-detected s1:#7')
    h.w.tags = [{ name: 'v2.203.0', commit: { sha: 'tag2030' } }]
    h.w.releaseRuns = [{ databaseId: 5, status: 'completed', conclusion: 'success', headSha: 'tag2030', updatedAt: '2026-11-07T05:00:00Z' }]
    h.advance(61_000)
    expect((await h.svc.tick()).actions).toContain('publish s1:true')
    const rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('publicado')
    expect(rec.pedidoIds).toEqual([pedido.id])
    expect(rec.history.map(x => x.to)).toEqual(['executando', 'qa', 'revisao_lider', 'ci', 'publicado'])
    expect(h.calls.owner.every(o => o.kind === 'aviso')).toBe(true)
  })
})

// CICLO.RECONCILE-2 — batch release PRs as proof, the review column that cleans itself, and the "antigas" group.
describe('reconcile: batch release PR proof, scope, antigas and the automatic run', () => {
  const ENGINE = 'agentistics/agentistics-engine'
  const PUBLIC = 'agentistics/agentistics'
  const batchPr = (number: number, body: string, oid: string) => ({ number, title: `release ${number}`, body, mergedAt: '2026-11-06T00:00:00Z', headRefName: `release-${number}`, headRefOid: `head${number}`.padEnd(12, '0'), mergeCommit: { oid } })
  const GREEN = { tags: [{ name: 'v2.201.1', commit: { sha: 'tag2011' } }], releaseRuns: [{ databaseId: 3, status: 'completed', conclusion: 'success', headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }] }
  const ageH = (h: number) => new Date(Date.parse('2026-11-07T02:00:00Z') - h * 3600_000).toISOString()
  const pieces = [
    { id: 's1', taskId: 't1', title: 's1', status: 'in_review', updatedAt: ageH(2) },
    { id: 's2', taskId: 't1', title: 's2', status: 'in_review', updatedAt: ageH(48) }, // old, unproven → antiga
    { id: 's3', taskId: 't2', title: 's3', status: 'in_review', updatedAt: ageH(24 * 90) }, // out of scope → antiga with no lookup
  ]
  // The piece's own worker has ended: a LIVE session is never moved (H3), which every other test here is not about.
  const LEADER_ONLY = { sessions: [{ id: 'leader', harness: 'claude', model: 'claude-opus-5-5', role: 'leader', alive: true, cwd: '/r', worktree: false, rootPath: '/r', taskId: 't1' }] }

  test('a merged batch PR that lists the piece proves it: mergeSha is the PR\'s own, the first green tag publishes it, a comment names the proof', async () => {
    const h = harness({ status: 'in_review', ...LEADER_ONLY, batchPrs: { [PUBLIC]: [batchPr(1329, 'METRICAS fixes s1 (fix/x)', 'abcdef1329000000000000000000000000000000')] }, ...GREEN }, { pieceHints: async id => (id === 's1' ? DECLARED(1329)() : { branches: [], shas: [] }), reviewPieces: async () => pieces })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok).toBe(true)
    if (!dry.ok) return
    expect(dry.entries.find(e => e.subtaskId === 's1')).toMatchObject({ to: 'publicado', pr: 1329, mergeSha: 'abcdef1329000000000000000000000000000000', tag: 'v2.201.1' })
    expect(dry.summary).toMatchObject({ published: 1, toCi: 0, ciRed: 0, antigas: 2 })
    expect(await h.svc.get('s1')).toBeNull() // a dry run writes nothing
    const applied = await h.svc.reconcile({ apply: true }, 'leader')
    expect(applied.ok && applied.entries.find(e => e.subtaskId === 's1')).toMatchObject({ applied: true })
    const rec = (await h.svc.get('s1'))!
    expect(rec).toMatchObject({ phase: 'publicado', mergeSha: 'abcdef1329000000000000000000000000000000', tag: 'v2.201.1' })
    expect(h.calls.comments.some(c => c.includes('publicado na v2.201.1') && c.includes('PR #1329'))).toBe(true)
    expect(h.calls.owner).toEqual([])
    expect(h.calls.session).toEqual([]) // nobody is woken per piece
  })

  test('two release PRs listing the same piece that shipped in the SAME release prove it together', async () => {
    const h = harness({ status: 'in_review', ...LEADER_ONLY, batchPrs: { [PUBLIC]: [batchPr(1, 'lists s1', 'a1'.padEnd(40, '0')), batchPr(2, 'also lists s1', 'a2'.padEnd(40, '0'))] }, ...GREEN }, { pieceHints: DECLARED(1,2), reviewPieces: async () => [pieces[0]!] })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok && dry.entries[0]).toMatchObject({ to: 'publicado', tag: 'v2.201.1' })
    expect(dry.ok && dry.entries[0]!.via).toContain('agree on v2.201.1')
  })

  test('two release PRs listing the same piece in DIFFERENT releases are ambiguous: nothing is proven, nothing moves', async () => {
    const h = harness({ status: 'in_review', ...LEADER_ONLY, notContained: ['m2'], batchPrs: { [PUBLIC]: [batchPr(1, 'lists s1', 'm1'), batchPr(2, 'also lists s1', 'm2')] }, ...GREEN }, { pieceHints: DECLARED(1,2), reviewPieces: async () => [pieces[0]!] })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok && dry.entries[0]).toMatchObject({ subtaskId: 's1' })
    expect(dry.ok && dry.entries[0]!.to).toBeUndefined()
    expect(dry.ok && dry.entries[0]!.reason).toContain('ambiguous')
    expect(dry.ok && dry.summary.published).toBe(0)
  })

  test('a merged PR whose release run is RED is counted apart: → ci (release vermelha), never "published"', async () => {
    const h = harness({ status: 'in_review', ...LEADER_ONLY, batchPrs: { [PUBLIC]: [batchPr(1329, 'lists s1', 'abcdef1329000000000000000000000000000000')] }, tags: GREEN.tags, releaseRuns: [{ databaseId: 3, status: 'completed', conclusion: 'failure', headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }] }, { pieceHints: DECLARED(1329), reviewPieces: async () => [pieces[0]!] })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok).toBe(true)
    if (!dry.ok) return
    expect(dry.entries[0]).toMatchObject({ to: 'ci', releaseGate: 'red' })
    expect(dry.summary).toMatchObject({ published: 0, toCi: 0, ciRed: 1 })
  })

  test('an ENGINE PR ships in the first public tag whose engine.pin contains its commit', async () => {
    const h = harness({
      status: 'in_review', ...LEADER_ONLY, batchPrs: { [ENGINE]: [batchPr(62, 'voice beta s1', 'e0e0e062e0000000000000000000000000000000')] }, ...GREEN,
      pins: { 'v2.201.1': 'aaaa1111' }, pinContains: ['aaaa1111'],
    }, { pieceHints: DECLARED(62), reviewPieces: async () => [pieces[0]!] })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok && dry.entries[0]).toMatchObject({ to: 'publicado', repo: ENGINE, mergeSha: 'e0e0e062e0000000000000000000000000000000', tag: 'v2.201.1' })
    const applied = await h.svc.reconcile({ apply: true }, 'leader')
    expect(applied.ok && applied.entries[0]).toMatchObject({ applied: true })
    expect((await h.svc.get('s1'))).toMatchObject({ phase: 'publicado', tag: 'v2.201.1', releaseRepo: PUBLIC })
  })

  test('an ENGINE PR no public release pins yet stays, with the reason', async () => {
    const h = harness({ status: 'in_review', ...LEADER_ONLY, batchPrs: { [ENGINE]: [batchPr(62, 'voice s1', 'e0e0e062e0000000000000000000000000000000')] }, ...GREEN, pins: { 'v2.201.1': 'aaaa1111' }, pinContains: [] }, { pieceHints: DECLARED(62), reviewPieces: async () => [pieces[0]!] })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok && dry.entries[0]!.to).toBeUndefined()
    expect(dry.ok && dry.entries[0]!.reason).toContain('no public release pins it yet')
  })

  test('a piece with no proof, nobody alive and no touch for 24 h goes to antigas; a recent one stays in review; a live one stays', async () => {
    const h = harness({ status: 'in_review' }, { reviewPieces: async () => [pieces[0]!, pieces[1]!, pieces[2]!, { id: 's4', taskId: 't1', title: 's4', status: 'in_review', updatedAt: ageH(100) }] })
    const base = h.facts.subtask
    h.facts.subtask = async id => id === 's4' ? { ...(await base('s1'))!, id: 's4' } : base(id)
    h.w.sessions.push({ id: 'alive4', harness: 'claude', role: 'worker', alive: true, cwd: '/r', worktree: false, taskId: 't1', subtaskId: 's4' })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok).toBe(true)
    if (!dry.ok) return
    const by = (id: string) => dry.entries.find(e => e.subtaskId === id)!
    expect(by('s1').bucket).toBeUndefined() // 2 h old: stays in review
    expect(by('s2').bucket).toBe('antiga')
    expect(by('s3').bucket).toBe('antiga') // out of the 30-day scope: straight to antigas
    expect(by('s4').bucket).toBeUndefined() // a live session keeps it
    expect(dry.summary.antigas).toBe(2)
    // out of scope = no gh lookup spent on it
    expect(h.calls.gh.some(g => g.includes('s3 in:title'))).toBe(false)
  })

  test('the automatic run: first tick applies what is proven, runs at 30 min cadence, and a second run changes nothing', async () => {
    const h = harness({ status: 'in_review', ...LEADER_ONLY, batchPrs: { [PUBLIC]: [batchPr(1329, 'lists s1', 'abcdef1329000000000000000000000000000000')] }, ...GREEN }, { pieceHints: DECLARED(1329), reviewPieces: async () => pieces, autoReconcile: true, autoReconcileAwait: true })
    expect((await h.svc.tick()).actions.some(a => a.startsWith('auto-reconcile '))).toBe(true)
    expect((await h.svc.get('s1'))?.phase).toBe('publicado')
    const history = (await h.svc.get('s1'))!.history.length
    const comments = h.calls.comments.length
    h.advance(5 * 60_000)
    expect((await h.svc.tick()).actions.some(a => a.startsWith('auto-reconcile'))).toBe(false) // not due yet
    h.advance(26 * 60_000)
    expect((await h.svc.tick()).actions.some(a => a.startsWith('auto-reconcile '))).toBe(true)
    expect((await h.svc.get('s1'))!.history.length).toBe(history)
    expect(h.calls.comments.length).toBe(comments) // idempotent: nothing written the second time
    expect(h.calls.owner).toEqual([])
  })

  test('the automatic run is off unless the host asks for it', async () => {
    const h = harness({ status: 'in_review', batchPrs: { [PUBLIC]: [batchPr(1329, 'lists s1', 'abcdef1329000000000000000000000000000000')] }, ...GREEN }, { reviewPieces: async () => pieces })
    expect((await h.svc.tick()).actions.some(a => a.startsWith('auto-reconcile'))).toBe(false)
    expect(await h.svc.get('s1')).toBeNull()
  })

  test('with no gh token nothing is proven and nothing breaks — the old cards are "could not check", not antigas (QA r2 M-2)', async () => {
    const h = harness({ status: 'in_review' }, { reviewPieces: async () => pieces, autoReconcile: true, autoReconcileAwait: true })
    h.facts.gh = async () => { throw new Error('gh: To get started with GitHub CLI, please run: gh auth login') }
    const t = await h.svc.tick()
    expect(t.actions.some(a => a.startsWith('auto-reconcile'))).toBe(true)
    expect(await h.svc.get('s1')).toBeNull()
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok && dry.summary).toMatchObject({ published: 0, antigas: 0, unchecked: 2 })
  })

  test('antigas actions: archive abandons with a comment, publish marks done, recent / recorded / worker requests are refused; never deletes', async () => {
    const closed: Array<{ id: string; to: string }> = []
    const h = harness({ status: 'in_review' }, { reviewPieces: async () => pieces, closeLegacy: async (id, to) => { closed.push({ id, to }); return { ok: true } } })
    const archived = await h.svc.antigas({ action: 'archive', ids: ['s2'], reason: 'obsolete' }, 'leader')
    expect(archived.ok && archived.done).toEqual([{ subtaskId: 's2', ok: true }])
    expect(closed).toEqual([{ id: 's2', to: 'abandoned' }])
    expect(h.calls.comments.some(c => c.includes('arquivada') && c.includes('obsolete'))).toBe(true)
    const recent = await h.svc.antigas({ action: 'publish', ids: ['s1'] }, 'owner')
    expect(recent.ok && recent.done[0]).toMatchObject({ ok: false })
    await h.svc.configure('s3', { leaderSessionId: 'leader' }, 'leader') // gives s3 a delivery record
    const recorded = await h.svc.antigas({ action: 'publish', ids: ['s3'], version: '2.203.0' }, 'owner')
    expect(recorded.ok && recorded.done[0]!.reason).toContain('delivery record')
    const denied = await h.svc.antigas({ action: 'archive', ids: ['s2'] }, 'author')
    expect(!denied.ok && denied.code).toBe('so_o_lider')
    const bad = await h.svc.antigas({ action: 'delete', ids: ['s2'] }, 'owner')
    expect(!bad.ok && bad.code).toBe('bad_action')
  })

  test('antigas --all acts on what the reconcile classifies as antiga, and publish records the version in the comment', async () => {
    const closed: string[] = []
    const h = harness({ status: 'in_review' }, { reviewPieces: async () => pieces, closeLegacy: async id => { closed.push(id); return { ok: true } } })
    const out = await h.svc.antigas({ action: 'publish', all: true, version: 'v2.203.0' }, 'owner')
    expect(out.ok && out.done.map(x => x.subtaskId).sort()).toEqual(['s2', 's3'])
    expect(closed.sort()).toEqual(['s2', 's3'])
    expect(h.calls.comments.filter(c => c.includes('v2.203.0')).length).toBe(2)
  })

  test('r11: a simulation request NEVER writes: preview on publish/archive (or a junk value) is refused, nothing closes', async () => {
    const closed: string[] = []
    const h = harness({ status: 'in_review' }, { reviewPieces: async () => pieces, closeLegacy: async id => { closed.push(id); return { ok: true } } })
    for (const action of ['publish', 'archive']) {
      for (const preview of [true, 'true']) {
        const out = await h.svc.antigas({ action, preview, all: true }, 'owner')
        expect(out.ok).toBe(false)
        expect(!out.ok && out.status).toBe(400)
        expect(!out.ok && out.code).toBe('preview_only_conclude')
        expect(!out.ok && out.sentence).toMatch(/preview/)
      }
    }
    const junk = await h.svc.antigas({ action: 'conclude', preview: 1, all: true }, 'owner')
    expect(!junk.ok && junk.status).toBe(400)
    expect(closed).toEqual([])
    expect(h.calls.comments).toEqual([])
    // the honest forms still work
    const ok = await h.svc.antigas({ action: 'conclude', preview: true, all: true }, 'owner')
    expect(ok.ok && ok.preview).toBeDefined()
    const no = await h.svc.antigas({ action: 'archive', preview: false, ids: ['s2'] }, 'owner')
    expect(no.ok).toBe(true)
    expect(closed).toEqual(['s2'])
  })

  test('r10: a slow PREVIEW takes no lock, so a click made while it loads is not refused for a run that does not exist', async () => {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const closed: string[] = []
    const h = harness({ status: 'in_review' }, {
      reviewPieces: async () => pieces,
      hasSessions: async ids => { await gate; return new Set(ids) },
      closeLegacy: async id => { closed.push(id); return { ok: true } },
    })
    const preview = h.svc.antigas({ action: 'conclude', preview: true, all: true }, 'owner')
    await new Promise(r => setTimeout(r, 20))
    const click = await h.svc.antigas({ action: 'conclude', ids: ['s2'] }, 'owner')
    expect(click.ok).toBe(true)
    expect(closed).toEqual(['s2'])
    release()
    const p = await preview
    expect(p.ok && p.preview).toEqual({ conclude: 2, archive: 0 })
  })

  test('r10: ONE predicate — the set the Live lists is the set preview, "all" and the action use, by id', async () => {
    const closed: string[] = []
    // s3 is listed by the screen although the service\'s own facts would also call it old; s2 is NOT listed (the Live knows it shipped by sha).
    const live = [{ id: 's3', taskId: 't1' }, { id: 'task-only', taskId: 'task-only' }]
    const h = harness({ status: 'in_review' }, { reviewPieces: async () => pieces, oldPieces: async () => live, hasSessions: async ids => new Set(ids), closeLegacy: async id => { closed.push(id); return { ok: true } } })
    const prev = await h.svc.antigas({ action: 'conclude', preview: true, all: true }, 'owner')
    expect(prev.ok && prev.preview).toEqual({ conclude: 2, archive: 0 })
    const out = await h.svc.antigas({ action: 'conclude', all: true, expect: 2 }, 'owner')
    expect(out.ok && out.done.map(x => x.subtaskId).sort()).toEqual(['s3', 'task-only'])
    expect(closed.sort()).toEqual(['s3', 'task-only'])
    const refused = await h.svc.antigas({ action: 'conclude', ids: ['s2'] }, 'owner')
    expect(refused.ok && refused.done[0]).toMatchObject({ ok: false })
  })

  test('r10: the preview reads the board ONCE for all pieces, not once per piece', async () => {
    let single = 0
    let batch = 0
    const h = harness({ status: 'in_review' }, { reviewPieces: async () => pieces, hasSession: async () => { single++; return true }, hasSessions: async ids => { batch++; return new Set(ids.slice(0, 1)) }, closeLegacy: async () => ({ ok: true }) })
    const prev = await h.svc.antigas({ action: 'conclude', preview: true, all: true }, 'owner')
    expect(single).toBe(0)
    expect(batch).toBe(1)
    expect(prev.ok && prev.preview).toEqual({ conclude: 1, archive: 1 })
  })
})

// r2 — the rest of the QA's list that the pins below do not state.
describe('reconcile r2: the card\'s repository, the quota, and the buttons', () => {
  const PUBLIC = 'agentistics/agentistics'
  const SHA = 'abcdef1329000000000000000000000000000000'
  const GREEN = { tags: [{ name: 'v2.201.1', commit: { sha: 'tag2011' } }], releaseRuns: [{ databaseId: 3, status: 'completed', conclusion: 'success', headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }] }
  const old = { id: 's2', taskId: 't1', title: 's2', status: 'in_review', updatedAt: '2026-11-01T00:00:00Z' }
  const fresh = { id: 's1', taskId: 't1', title: 's1', status: 'in_review', updatedAt: new Date(Date.parse('2026-11-07T02:00:00Z') - 2 * 3600_000).toISOString() }
  const listing = (body: string, over: Record<string, unknown> = {}) => ({ number: 7, title: 'release', body, headRefOid: 'head7'.padEnd(12, '0'), mergedAt: '2026-11-06T00:00:00Z', mergeCommit: { oid: SHA }, ...over })

  test('H4: a card of another repository is read against THAT repository, and our PRs prove nothing for it', async () => {
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [listing('lists s1')] }, ...GREEN }, { pieceHints: DECLARED(7), reviewPieces: async () => [{ ...fresh, repos: ['acme/shop'] }] })
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
    expect(h.calls.gh.some(g => g.includes(`-R ${PUBLIC}`))).toBe(false)
    expect(h.calls.gh.some(g => g.includes('-R acme/shop'))).toBe(true)
  })

  test('H4: a card with no known repository is not compared with anything', async () => {
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [listing('lists s1')] }, ...GREEN }, { pieceHints: DECLARED(7), reviewPieces: async () => [{ ...fresh, repos: [] }] })
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
    expect(h.calls.gh.filter(g => g.startsWith('pr list'))).toEqual([])
  })

  test('H4: a merged PR in a repository with no release of ours says merged and moves nothing', async () => {
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { 'acme/shop': [listing('lists s1')] }, tags: [], releaseRuns: [] }, { pieceHints: DECLARED(7), reviewPieces: async () => [{ ...fresh, repos: ['acme/shop'] }] })
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]).toMatchObject({ pr: 7, repo: 'acme/shop' })
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
  })

  test('H5: a rate limit stops the run at once: nothing unread is judged, and the automatic run waits longer each time', async () => {
    const logged: string[] = []
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [fresh, old], autoReconcile: true, autoReconcileAwait: true, log: l => logged.push(l) })
    let calls = 0
    h.facts.gh = async (_c, args) => { if (args.includes('rate_limit')) return '{}'; calls++; throw new Error('gh: API rate limit exceeded') }
    await h.svc.tick()
    expect(calls).toBe(1)
    expect(logged.some(l => l.includes('auto-reconcile') && l.includes('rate-limit'))).toBe(true) // L2: the run's result is logged
    await h.svc.tick()
    expect(calls).toBe(1) // not due yet
    h.advance(31 * 60_000)
    await h.svc.tick()
    expect(calls).toBe(1) // backing off: 2x the cadence
    h.advance(31 * 60_000)
    await h.svc.tick()
    expect(calls).toBe(2)
  })

  test('H5: with the quota below a third the automatic run does not start', async () => {
    const logged: string[] = []
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [fresh], autoReconcile: true, autoReconcileAwait: true, log: l => logged.push(l) })
    const asked: string[] = []
    h.facts.gh = async (_c, args) => { asked.push(args.join(' ')); return JSON.stringify({ remaining: 900, limit: 5000 }) }
    await h.svc.tick()
    expect(asked.filter(a => !a.includes('rate_limit'))).toEqual([])
    expect(logged.some(l => l.includes('adiada'))).toBe(true)
  })

  test('H5: what gh answered survives a restart: a new service over the same store asks nothing again', async () => {
    let saved: unknown = null
    const proofStore = { load: async () => saved, save: async (doc: unknown) => { saved = JSON.parse(JSON.stringify(doc)) } }
    const a = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [listing('lists s1')] }, ...GREEN }, { pieceHints: DECLARED(7), reviewPieces: async () => [fresh], proofStore })
    await a.svc.reconcile({}, 'owner')
    expect(a.calls.gh.length).toBeGreaterThan(0)
    const b = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [listing('lists s1')] }, ...GREEN }, { pieceHints: DECLARED(7), reviewPieces: async () => [fresh], proofStore })
    const out = await b.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]).toMatchObject({ to: 'publicado', tag: 'v2.201.1' })
    expect(b.calls.gh).toEqual([])
  })

  test('LIMPEZA.ANTIGAS: the Live reads the outcomes ANOTHER process wrote (the CLI run), not a copy loaded once', async () => {
    // One file, two services: the server (which answers the Live) and a `flow reconcile` CLI process.
    let saved: unknown = null
    let stamp = 0
    const proofStore = { load: async () => saved, save: async (doc: unknown) => { saved = JSON.parse(JSON.stringify(doc)); stamp++ }, stamp: async () => String(stamp) }
    const server = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old], proofStore })
    // The server answered once while the file said "could not check" (an earlier, budget-limited automatic run).
    saved = { version: 1, prs: [], commits: [], pins: [], tags: [], contains: [], localTags: [], verdicts: [], outcomes: [['s2', { unchecked: 'budget' }]], auto: { nextAt: 0, failures: 0 } }
    stamp++
    expect((await server.svc.proofOutcomes()).outcomes.get('s2')).toEqual({ unchecked: 'budget' })
    // The CLI process then judges the same piece and saves: nothing proves it, so its outcome is EMPTY (and the piece is "antiga").
    const cli = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old], proofStore })
    const out = await cli.svc.reconcile({ apply: true }, 'owner')
    expect(out.ok && out.entries[0]).toMatchObject({ bucket: 'antiga' })
    // The Live asks the server's service again: it must see what the CLI concluded, the way the screen and the reconcile report agree.
    expect((await server.svc.proofOutcomes()).outcomes.get('s2')?.unchecked).toBeUndefined()
  })

  test('LIMPEZA.ANTIGAS: a run in progress keeps its own cache: a stamp change underneath does not swap it', async () => {
    let saved: unknown = null
    let stamp = 0
    const proofStore = { load: async () => saved, save: async (doc: unknown) => { saved = JSON.parse(JSON.stringify(doc)); stamp++ }, stamp: async () => String(stamp) }
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [listing('lists s2')] }, ...GREEN }, { pieceHints: DECLARED(7), reviewPieces: async () => [old], proofStore })
    const real = h.facts.gh
    let during: Awaited<ReturnType<typeof h.svc.proofOutcomes>> | null = null
    h.facts.gh = async (c, args) => { if (!during) { saved = { version: 1, prs: [], commits: [], pins: [], tags: [], contains: [], localTags: [], verdicts: [], outcomes: [['x', { unchecked: 'budget' }]], auto: { nextAt: 0, failures: 0 } }; stamp++; during = await h.svc.proofOutcomes() } return real(c, args) }
    const out = await h.svc.reconcile({ apply: true }, 'owner')
    expect(out.ok).toBe(true)
    expect(during).not.toBeNull()
    expect((await h.svc.proofOutcomes()).outcomes.get('s2')?.proven).toBe(true)
    // The run's own outcomes are what the file holds afterwards: nothing swapped the cache and nothing was lost.
    expect(JSON.stringify(saved)).toContain('"s2"')
    expect((await h.svc.proofOutcomes()).outcomes.has('x')).toBe(false)
  })

  test('LIMPEZA.ANTIGAS: a reload that cannot read the file keeps every outcome, does not advance the stamp, and a later good file is loaded', async () => {
    const good = { version: 1, prs: [], commits: [], pins: [], tags: [], contains: [], localTags: [], verdicts: [], outcomes: [['s1', { unchecked: 'budget' }], ['s2', { unchecked: 'budget' }]], auto: { nextAt: 0, failures: 0 } }
    let saved: unknown = good
    let broken = false
    let stamp = 1
    const lines: string[] = []
    const proofStore = {
      load: async () => { if (broken) throw new SyntaxError('Unexpected end of JSON input'); return saved },
      save: async (doc: unknown) => { saved = JSON.parse(JSON.stringify(doc)); stamp++ },
      stamp: async () => String(stamp),
    }
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old], proofStore, log: l => { lines.push(l) } })
    expect((await h.svc.proofOutcomes()).outcomes.size).toBe(2)
    // Another process is half way through writing: the stamp moved and the file does not parse.
    broken = true
    stamp++
    expect((await h.svc.proofOutcomes()).outcomes.size).toBe(2)
    expect((await h.svc.proofOutcomes()).outcomes.size).toBe(2)
    expect(lines.filter(l => l.includes('proof cache')).length).toBeLessThanOrEqual(1)
    // The next save must not write an empty cache over the file.
    saved = { sentinel: true }
    await h.svc.reconcile({ apply: true }, 'owner').catch(() => undefined)
    expect(JSON.stringify(saved)).toContain('"s1"')
    // A good file later is still picked up (the stamp was not consumed by the failed read).
    broken = false
    saved = { ...good, outcomes: [['s1', { unchecked: 'budget' }], ['s2', { unchecked: 'budget' }], ['s3', { unchecked: 'budget' }]] }
    stamp++
    expect((await h.svc.proofOutcomes()).outcomes.size).toBe(3)
  })

  test('L1: a release that could not be READ is "unknown": the piece does not move and is not called red', async () => {
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [listing('lists s1')] }, ...GREEN }, { pieceHints: DECLARED(7), reviewPieces: async () => [fresh] })
    const real = h.facts.gh
    h.facts.gh = async (c, args) => { if (args[0] === 'run') throw new Error('gh: HTTP 502'); return real(c, args) }
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]).toMatchObject({ releaseGate: 'unknown' })
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
    expect(out.ok && out.summary).toMatchObject({ unknown: 1, ciRed: 0, toCi: 0, published: 0 })
  })

  test('a piece the run PROVED (release unreadable) is not counted antiga: the dry run counts what the screen and "All" count', async () => {
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [listing('lists s2')] }, ...GREEN }, { pieceHints: DECLARED(7), reviewPieces: async () => [old] })
    const real = h.facts.gh
    h.facts.gh = async (c, args) => { if (args[0] === 'run') throw new Error('gh: HTTP 502'); return real(c, args) }
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]).toMatchObject({ releaseGate: 'unknown' })
    expect(out.ok && out.entries[0]!.bucket).toBeUndefined()
    expect(out.ok && out.summary.antigas).toBe(0)
    expect((await h.svc.proofOutcomes()).outcomes.get('s2')?.proven).toBe(true)
  })

  test('H6: `expect` is the number the person saw: a different one changes nothing', async () => {
    const closed: string[] = []
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old], closeLegacy: async id => { closed.push(id); return { ok: true } } })
    const out = await h.svc.antigas({ action: 'archive', all: true, expect: 5 }, 'owner')
    expect(!out.ok && out.code).toBe('count_changed')
    expect(closed).toEqual([])
    expect((await h.svc.antigas({ action: 'archive', all: true, expect: 1 }, 'owner')).ok).toBe(true)
    expect(closed).toEqual(['s2'])
  })

  test('run lock: a second call while one runs answers 409 antigas_running and changes nothing; the lock frees on finish', async () => {
    const closed: string[] = []
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const two = [old, { ...old, id: 's3' }]
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => two, closeLegacy: async id => { closed.push(id); await gate; return { ok: true } } })
    const first = h.svc.antigas({ action: 'archive', ids: ['s2'] }, 'owner')
    await new Promise(r => setTimeout(r, 20))
    const second = await h.svc.antigas({ action: 'archive', ids: ['s3'] }, 'owner')
    expect(!second.ok && second.status).toBe(409)
    expect(!second.ok && second.code).toBe('antigas_running')
    expect(closed).toEqual(['s2'])
    release()
    expect((await first).ok).toBe(true)
    expect((await h.svc.antigas({ action: 'archive', ids: ['s3'] }, 'owner')).ok).toBe(true)
    expect(closed).toEqual(['s2', 's3'])
  })

  test('run lock: a throw inside a run (and a client abort) does not leave the lock held', async () => {
    let boom = true
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old], closeLegacy: ((id: string) => { if (boom) throw new Error('boom'); return Promise.resolve({ ok: true as const }) }) as never })
    await expect(h.svc.antigas({ action: 'archive', ids: ['s2'] }, 'owner')).rejects.toThrow('boom')
    boom = false
    expect((await h.svc.antigas({ action: 'archive', ids: ['s2'] }, 'owner')).ok).toBe(true)
    const ac = new AbortController(); ac.abort()
    const stopped = await h.svc.antigas({ action: 'archive', ids: ['s2'] }, 'owner', ac.signal)
    expect(stopped.ok && stopped.stopped).toBe(true)
    expect((await h.svc.antigas({ action: 'archive', ids: ['s2'] }, 'owner')).ok).toBe(true)
  })

  test('H6: the client gave up: the pieces not reached are left alone, and the reply says so', async () => {
    const closed: string[] = []
    const ac = new AbortController()
    const two = [old, { ...old, id: 's3' }]
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => two, closeLegacy: async id => { closed.push(id); ac.abort(); return { ok: true } } })
    const out = await h.svc.antigas({ action: 'archive', ids: ['s2', 's3'] }, 'owner', ac.signal)
    expect(closed).toEqual(['s2'])
    expect(out.ok && out.stopped).toBe(true)
  })

  test('M1: `All` leaves out what the last run proved and a delivery still waiting on its leader', async () => {
    const closed: string[] = []
    const waiting = { ...old, id: 's3', handbackAt: '2026-11-06T00:00:00Z' }
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old, waiting], closeLegacy: async id => { closed.push(id); return { ok: true } } })
    const out = await h.svc.antigas({ action: 'archive', all: true }, 'owner')
    expect(out.ok && out.done.map(x => x.subtaskId)).toEqual(['s2'])
    expect(closed).toEqual(['s2'])
  })

  test('H6: a piece the last run proved shipped is never archived, whichever way it is asked', async () => {
    const closed: string[] = []
    const h = harness({ status: 'in_review', ...{ sessions: [] }, batchPrs: { [PUBLIC]: [listing('x')] }, ...GREEN }, { pieceHints: DECLARED(7), reviewPieces: async () => [old], closeLegacy: async id => { closed.push(id); return { ok: true } } })
    await h.svc.reconcile({}, 'owner')
    const all = await h.svc.antigas({ action: 'archive', all: true }, 'owner')
    expect(all.ok && all.done).toEqual([])
    const named = await h.svc.antigas({ action: 'archive', ids: ['s2'] }, 'owner')
    expect(named.ok && named.done[0]).toMatchObject({ ok: false })
    expect(closed).toEqual([])
  })

  test('M2: the board\'s code never reaches the person: a human sentence with a machine-readable way out', async () => {
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old], closeLegacy: async () => ({ ok: false, message: 'done_needs_session' }) })
    const out = await h.svc.antigas({ action: 'publish', ids: ['s2'] }, 'owner')
    expect(out.ok && out.done[0]).toMatchObject({ ok: false, code: 'no_session' })
    expect(out.ok && out.done[0]!.reason).not.toContain('done_needs_session')
  })

  test('weak evidence is shown, never acted on', async () => {
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [listing('LIVE.ATALHO shipped')] }, ...GREEN }, { reviewPieces: async () => [{ ...fresh, title: 'LIVE.ATALHO · atalho' }] })
    const out = await h.svc.reconcile({ apply: true }, 'owner')
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
    expect(out.ok && out.entries[0]!.suggestion).toMatchObject({ pr: 7, repo: PUBLIC })
    expect(await h.svc.get('s1')).toBeNull()
  })
})

// QA pins (qa-reconcile-2.md): the bugs are fixed, the pins stay as plain tests.
describe('QA pins: reconcile never moves real work, and does not spend the quota twice', () => {
  const PUBLIC = 'agentistics/agentistics'
  const SHA = 'abcdef1329000000000000000000000000000000'
  const batchPr = (number: number, body: string, oid = SHA, over: Record<string, unknown> = {}) => ({ number, title: `release ${number}`, body, mergedAt: '2026-11-06T00:00:00Z', headRefName: `release-${number}`, headRefOid: `h${number}`, mergeCommit: { oid }, ...over })
  const GREEN = { tags: [{ name: 'v2.201.1', commit: { sha: 'tag2011' } }], releaseRuns: [{ databaseId: 3, status: 'completed', conclusion: 'success', headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }] }
  const recent = new Date(Date.parse('2026-11-07T02:00:00Z') - 2 * 3600_000).toISOString()
  const piece = { id: 's1', taskId: 't1', title: 's1', status: 'in_review', updatedAt: recent }
  const toReview = async (h: ReturnType<typeof harness>) => {
    await walkToQa(h.svc)
    expect((await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'green' }, 'qa')).ok).toBe(true)
  }

  test('HIGH a piece with a LIVE session is never moved, whatever a PR says', async () => {
    const h = harness({ status: 'in_review', batchPrs: { [PUBLIC]: [batchPr(1329, 'lists s1')] }, ...GREEN }, { reviewPieces: async () => [piece] })
    expect(h.w.sessions.some(s => s.subtaskId === 's1' && s.alive)).toBe(true)
    const out = await h.svc.reconcile({ apply: true }, 'owner')
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
  })

  test('HIGH a piece QA approved and waiting for its leader is not published by an OLDER PR from the same branch', async () => {
    const h = harness({ batchPrs: { [PUBLIC]: [batchPr(5, 'first round', SHA, { headRefName: 'feat/x', headRefOid: 'older-head' })] }, ...GREEN })
    await toReview(h)
    const out = await h.svc.reconcile({ apply: true }, 'owner')
    expect(out.ok && out.entries.find(e => e.subtaskId === 's1')!.to).toBeUndefined()
    expect((await h.svc.get('s1'))!.phase).toBe('revisao_lider')
  })

  test('HIGH a PR merged before the card existed cannot have shipped it', async () => {
    const created = { ...piece, createdAt: '2026-11-07T00:00:00Z' }
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [batchPr(12, 'names fix/mine', SHA, { mergedAt: '2026-10-29T00:00:00Z' })] }, ...GREEN }, { reviewPieces: async () => [created], pieceHints: async () => ({ branches: ['fix/mine'], shas: [] }) })
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
  })

  test('HIGH ties: two PRs naming only what the card was built ON do not prove the card, even in one release', async () => {
    const h = harness({ status: 'in_review', sessions: [], batchPrs: { [PUBLIC]: [batchPr(1, 'fix/base-a done', 'a1'.padEnd(40, '0')), batchPr(2, 'fix/base-a again', 'a2'.padEnd(40, '0'))] }, ...GREEN }, { reviewPieces: async () => [piece], pieceHints: async () => ({ branches: ['fix/mine', 'fix/base-a'], shas: [] }) })
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
  })

  test('MED a PR into dev is not a release PR: its merge commit never reaches a tag, the piece goes to ci and stays there', async () => {
    const h = harness({ status: 'in_review', sessions: [], tags: [], releaseRuns: [], batchPrs: { [PUBLIC]: [batchPr(1248, 'lists s1', SHA, { baseRefName: 'dev' })] } }, { reviewPieces: async () => [piece] })
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]!.to).toBeUndefined()
    expect(h.calls.gh.find(g => g.includes('--limit 300'))).toContain('baseRefName')
  })

  test('HIGH with nothing new, the second run spends no gh call on what the first one already read', async () => {
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [piece], pieceHints: async () => ({ branches: [], shas: [] }) })
    await h.svc.reconcile({}, 'owner')
    const first = h.calls.gh.length
    expect(first).toBeGreaterThan(0)
    await h.svc.reconcile({}, 'owner')
    expect(h.calls.gh.length).toBe(first)
  })

  test('r8: no repository is a normal antiga case, without implying release proof', async () => {
    const old = { ...piece, updatedAt: '2026-11-01T00:00:00Z', repos: [] as string[] }
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old], pieceHints: async () => ({ branches: [], shas: [] }), closeLegacy: async () => ({ ok: true }) })
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.entries[0]).toMatchObject({ unchecked: 'no-repos' })
    expect(out.entries[0]!.bucket).toBe('antiga')
    expect(out.entries[0]!.reason).toMatch(/could not be checked/i)
    expect(out.summary).toMatchObject({ antigas: 1, unchecked: 1 })
    const all = await h.svc.antigas({ action: 'archive', all: true }, 'owner')
    expect(all.ok && all.done).toEqual([{ subtaskId: old.id, ok: true }])
    const again = await h.svc.reconcile({}, 'owner')
    expect(again.ok && again.entries[0]).toMatchObject({ unchecked: 'no-repos' })
  })

  test('QA r2 M-2: with gh unable to list PRs the piece is "could not check", not "no proof"; once gh answers, the same piece is judged', async () => {
    const old = { ...piece, updatedAt: '2026-11-01T00:00:00Z' }
    const h = harness({ status: 'in_review', sessions: [], batchFail: true }, { reviewPieces: async () => [old], pieceHints: async () => ({ branches: [], shas: [] }) })
    const out = await h.svc.reconcile({}, 'owner')
    expect(out.ok && out.entries[0]).toMatchObject({ unchecked: 'gh' })
    expect(out.ok && out.entries[0]!.bucket).toBeUndefined()
    expect(out.ok && out.summary).toMatchObject({ antigas: 0, unchecked: 1 })
    h.w.batchFail = false
    const next = await h.svc.reconcile({}, 'owner')
    expect(next.ok && next.entries[0]!.unchecked).toBeUndefined()
    expect(next.ok && next.entries[0]!.bucket).toBe('antiga')
  })

  test('MED "All" in the old-cards group answers without a whole gh walk: the person is waiting on a button', async () => {
    const old = { ...piece, updatedAt: '2026-11-01T00:00:00Z' }
    const h = harness({ status: 'in_review', sessions: [] }, { reviewPieces: async () => [old], closeLegacy: async () => ({ ok: true }) })
    const out = await h.svc.antigas({ action: 'archive', all: true }, 'owner')
    expect(out.ok && out.done.length).toBe(1)
    expect(h.calls.gh).toEqual([])
  })

  test('r8 task-level cards follow the same predicate and open children prevent every old-card action', async () => {
    const closed: string[] = []
    const pieces = [
      { id: 't-d9e9fff3f6', taskId: 't-d9e9fff3f6', title: 'Cold start', status: 'in_review', updatedAt: '2026-11-01T00:00:00Z', repos: [] as string[] },
      { id: 't-e1dea7cd6f', taskId: 't-e1dea7cd6f', title: 'Engine', status: 'in_review', updatedAt: '2026-11-01T00:00:00Z', repos: [] as string[], hasOpenChildren: true },
    ]
    const h = harness({ sessions: [] }, { reviewPieces: async () => pieces, closeLegacy: async id => { closed.push(id); return { ok: true } } })
    const dry = await h.svc.reconcile({}, 'owner')
    expect(dry.ok && dry.entries.filter(e => e.bucket === 'antiga').map(e => e.subtaskId)).toEqual(['t-d9e9fff3f6'])
    const out = await h.svc.antigas({ action: 'archive', all: true, expect: 1 }, 'owner')
    expect(out.ok && out.done).toEqual([{ subtaskId: 't-d9e9fff3f6', ok: true }])
    const refused = await h.svc.antigas({ action: 'publish', ids: ['t-e1dea7cd6f'] }, 'owner')
    expect(refused.ok && refused.done[0]?.ok).toBe(false)
    expect(closed).toEqual(['t-d9e9fff3f6'])
  })

  test('r9 one click: conclude completes the pieces with a session and archives the ones without, previewing both counts', async () => {
    const withSession = { ...piece, id: 's-a7e7d9df9f', updatedAt: '2026-11-01T00:00:00Z', repos: [] as string[] }
    const noSession = { ...piece, id: 's-b7e7d9df9f', updatedAt: '2026-11-01T00:00:00Z', repos: [] as string[] }
    const calls: string[] = []
    const h = harness({ status: 'in_review', sessions: [] }, {
      reviewPieces: async () => [withSession, noSession],
      hasSession: async id => id === withSession.id,
      closeLegacy: async (id, to) => { calls.push(`${id}:${to}`); return to === 'done' && id === noSession.id ? { ok: false, message: 'done_needs_session' } : { ok: true } },
    })
    const preview = await h.svc.antigas({ action: 'conclude', all: true, preview: true }, 'owner')
    expect(preview.ok && preview.preview).toEqual({ conclude: 1, archive: 1 })
    expect(calls).toEqual([])
    const out = await h.svc.antigas({ action: 'conclude', all: true, expect: 2 }, 'owner')
    expect(out.ok && out.done).toEqual([
      { subtaskId: withSession.id, ok: true, how: 'concluded' },
      { subtaskId: noSession.id, ok: true, how: 'archived' },
    ])
    expect(calls).toEqual([`${withSession.id}:done`, `${noSession.id}:done`, `${noSession.id}:abandoned`])
  })
})

describe('FILIACAO.TOAST — an automatic publish the board refuses goes to the LEADER, with the action', () => {
  // Measured 2026-11-15: 4 pieces sat at "CI · publicando" on the board while the flow said publicado —
  // a leader-declared release of pieces with no session filed (duplicate owner requests, a piece covered
  // by another). The refusal was a warning nobody read; the piece never closed.
  const RELEASE = { version: '2.201.0', mergeSha: 'a201a201a201a201a201a201a201a201a201a201' }
  const GREEN = { databaseId: 9, status: 'completed', conclusion: 'success', headSha: 'a201a201a201a201a201a201a201a201a201a201', updatedAt: '2026-11-07T00:10:00Z' }
  test('publicado refused with done_needs_session wakes the leader once, naming how to close it; never the owner', async () => {
    const h = harness({ status: 'in_review', boardRefuses: { phase: 'publicado', message: 'done_needs_session' } })
    await h.svc.configure('s1', { leaderSessionId: 'leader' }, 'leader')
    await h.svc.release({ ...RELEASE, subtaskIds: ['s1'] }, 'leader')
    h.advance(61_000)
    h.w.releaseRuns = [GREEN]
    h.w.tags = [{ name: 'v2.201.0', commit: { sha: 'tag201' } }]
    await h.svc.tick()
    expect((await h.svc.get('s1'))!.phase).toBe('publicado')
    const wakes = h.calls.session.filter(s => s.id === 'leader' && s.text.includes('nenhuma sessão'))
    expect(wakes).toHaveLength(1)
    expect(wakes[0]!.text).toContain('agentistics_task_session')
    // A second tick does not repeat it (effects run on the transition only).
    h.advance(61_000)
    await h.svc.tick()
    expect(h.calls.session.filter(s => s.id === 'leader' && s.text.includes('nenhuma sessão'))).toHaveLength(1)
    expect(h.calls.owner.some(o => o.text.includes('nenhuma sessão'))).toBe(false)
  })
})

describe('S2a r7 notes — a refused piece never aborts the rest of a reconcile (R7-1, R7-4/M7)', () => {
  const PUBLIC = 'agentistics/agentistics'
  const batchPr = (number: number, body: string, oid: string) => ({ number, title: `release ${number}`, body, mergedAt: '2026-11-06T00:00:00Z', headRefName: `release-${number}`, headRefOid: `head${number}`.padEnd(12, '0'), mergeCommit: { oid } })
  const GREEN = { tags: [{ name: 'v2.201.1', commit: { sha: 'tag2011' } }], releaseRuns: [{ databaseId: 3, status: 'completed', conclusion: 'success', headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }] }
  const ageH = (h: number) => new Date(Date.parse('2026-11-07T02:00:00Z') - h * 3600_000).toISOString()
  const two = [{ id: 's1', taskId: 't1', title: 's1', status: 'in_review', updatedAt: ageH(2) }, { id: 's2', taskId: 't1', title: 's2', status: 'in_review', updatedAt: ageH(2) }]
  const LEADER = { sessions: [{ id: 'leader', harness: 'claude', model: 'claude-opus-5-5', role: 'leader', alive: true, cwd: '/r', worktree: false, rootPath: '/r', taskId: 't1' }] }
  const hints = async (id: string) => (id === 's1' ? { branches: [], shas: [], heads: [{ branch: 'fix/p1', sha: 'head1'.padEnd(12, '0') }] } : { branches: [], shas: [], heads: [{ branch: 'fix/p2', sha: 'head2'.padEnd(12, '0') }] })
  /** A store whose writes REFUSE every change that touches the piece `bad`, as the store guard does for a tampered piece. */
  const refusing = (bad: string) => {
    const store = createDeliveryStore(join(dir, 'deliveries.json'))
    const original = store.update.bind(store)
    store.update = ((fn: Parameters<typeof original>[0], options: Parameters<typeof original>[1]) => original(async doc => {
      const value = await fn(doc)
      if (doc.deliveries[bad]) throw new GuardRefused({ code: 'evidence_binding_protected', piece: bad, message: 'write refused', messagePt: 'escrita recusada', missing: [] })
      return value
    }, options)) as typeof store.update
    return store
  }
  const world = (store: ReturnType<typeof createDeliveryStore>, extra: Partial<DeliveryDeps> = {}) => harness({ status: 'in_review', ...LEADER, batchPrs: { [PUBLIC]: [batchPr(1, 'lists s1', 'a1'.padEnd(40, '0')), batchPr(2, 'lists s2', 'a2'.padEnd(40, '0'))] }, ...GREEN }, { store, pieceHints: hints, reviewPieces: async () => two, ...extra })

  test('R7-1 a MANUAL reconcile apply isolates the refused piece and still moves its sibling', async () => {
    const h = world(refusing('s1'))
    const out = await h.svc.reconcile({ apply: true }, 'leader')
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.entries.find(e => e.subtaskId === 's1')).toMatchObject({ applied: false })
    expect(out.entries.find(e => e.subtaskId === 's1')!.reason).toContain('evidence_binding_protected')
    expect(out.entries.find(e => e.subtaskId === 's2')).toMatchObject({ to: 'publicado', applied: true })
    expect((await h.svc.get('s2'))!.phase).toBe('publicado')
  })

  test('R7-4/M7 the AUTO reconcile (no tickActions from the caller) isolates per piece too: the second proven piece moves in the same tick', async () => {
    const h = world(refusing('s1'), { autoReconcile: () => true, autoReconcileAwait: true } as never)
    const tick = await h.svc.tick()
    expect(tick.actions.join(' ')).toContain('guard-refused s1: evidence_binding_protected')
    expect((await h.svc.get('s2'))!.phase).toBe('publicado')
  })

  test('R7-1 the reconcile route answers code + sentence (EN/PT) for a refusal and safeError for anything else, never a throw', async () => {
    const refusal = new GuardRefused({ code: 'evidence_binding_protected', piece: 'p1', message: 'write refused', messagePt: 'recusada', missing: [] })
    const viaService = async (error: unknown) => deliveryRequest('POST', '/api/deliveries/reconcile', { apply: true }, { verify: async () => null, service: { reconcile: async () => { throw error } } as never })
    const guard = await viaService(refusal)
    expect(guard.status).toBe(422)
    expect(guard.body).toMatchObject({ ok: false, error: 'evidence_binding_protected', sentence: 'write refused', sentencePt: 'recusada' })
    const other = await viaService(new Error('boom /secret/path'))
    expect(other.status).toBe(500)
    expect(JSON.stringify(other.body)).not.toContain('/secret/path')
  })
})

describe('B.2 S1 — AC-24: the piece criteria are gated at the ENTRY to pr_merge (D-19)', () => {
  test('an open criterion refuses revisao_lider → pr_merge: the phase stays, a notice comment names the keys; met/waived advances', async () => {
    let open: Array<{ key: string }> = [{ key: 'AC-2' }, { key: 'AC-5' }]
    const h = harness({}, { criteria: { pending: async () => open } })
    await walkToQa(h.svc)
    expect((await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')).ok).toBe(true)
    const refused = await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    expect(refused.ok).toBe(false)
    expect(!refused.ok && refused.code).toBe('criteria_open')
    expect(!refused.ok && refused.missing).toEqual(['AC-2', 'AC-5'])
    expect((await h.svc.get('s1'))!.phase).toBe('revisao_lider')
    expect(h.calls.comments.some(c => c.includes('criteria_open') && c.includes('AC-2') && c.includes('AC-5'))).toBe(true)
    open = []
    expect((await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')).ok).toBe(true)
    expect((await h.svc.get('s1'))!.phase).toBe('pr_merge')
  })
  test('AC-22: done is agentic — criteria met, QA by another model, leader review, publicado → board done with no owner act; a failing QA goes to ajuste', async () => {
    const h = harness({}, { criteria: { pending: async () => [] } })
    await walkToQa(h.svc)
    expect((await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')).ok).toBe(true)
    expect((await h.svc.get('s1'))!.gates['qa-modelo']!.evidence).toMatchObject({ authorModel: 'claude-opus-5-5', qaModel: 'claude-sonnet-5-5' })
    expect((await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')).ok).toBe(true)
    expect((await h.svc.merge('s1', 'leader')).ok).toBe(true)
    h.advance(61_000)
    h.w.releaseRuns = [{ databaseId: 1, status: 'completed', conclusion: 'success', headSha: 'merge1' }]
    h.w.tags = [{ name: 'v2.200.8', commit: { sha: 'tagsha' } }]
    await h.svc.tick()
    expect((await h.svc.get('s1'))!.phase).toBe('publicado')
    expect(h.calls.status.at(-1)!.phase).toBe('publicado') // the host projects publicado onto the board's `done`
    expect(h.calls.owner.filter(o => o.kind === 'decisao')).toEqual([])
  })
  test('AC-22: a failing QA returns the piece to ajuste, never to done', async () => {
    const back = harness({}, { criteria: { pending: async () => [] } })
    await walkToQa(back.svc)
    expect((await back.svc.transition('s1', 'ajuste', { verdict: 'REPROVADO', findings: 'AC-2 print missing' }, 'qa')).ok).toBe(true)
    expect((await back.svc.get('s1'))!.phase).toBe('ajuste')
  })
  test('QA S4: a criteria read that FAILS keeps the piece out of pr_merge (fail closed), and a later good read lets it in', async () => {
    let broken = true
    const h = harness({}, { criteria: { pending: async () => { if (broken) throw new Error('book unreadable'); return [] } } })
    await walkToQa(h.svc)
    expect((await h.svc.transition('s1', 'revisao_lider', { verdict: 'APROVADO', findings: 'ok' }, 'qa')).ok).toBe(true)
    const refused = await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')
    expect(!refused.ok && [refused.status, refused.code]).toEqual([503, 'criteria_unreadable'])
    expect((await h.svc.get('s1'))!.phase).toBe('revisao_lider')
    broken = false
    expect((await h.svc.transition('s1', 'pr_merge', { reviewedSha: 'abc123' }, 'leader')).ok).toBe(true)
  })
  test('without the criteria dependency (or with none open) the flow is exactly as before', async () => {
    const h = harness()
    await toPrMerge(h)
    expect((await h.svc.get('s1'))!.phase).toBe('pr_merge')
  })
})

describe('BENCH.FIX C7 — a record stuck in executando follows the board', () => {
  /** A record the flow only ADOPTED (board In progress when it first saw it). */
  const stuck = async (over: Partial<World> = {}) => {
    const h = harness({ status: 'in_progress', ...over })
    const made = await h.svc.ensure('s1')
    expect((made as DeliveryRecord).phase).toBe('executando')
    return h
  }
  const synced = (r: { actions: string[] }) => r.actions.filter(a => a.startsWith('board-sync'))

  test('board in_review → revisao_lider, once; the board is not written', async () => {
    const h = await stuck()
    h.w.status = 'in_review'
    expect(synced(await h.svc.tick())).toEqual(['board-sync s1'])
    const rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('revisao_lider')
    expect(rec.history.at(-1)).toMatchObject({ from: 'executando', to: 'revisao_lider', actor: 'flow:reconcile' })
    expect(synced(await h.svc.tick())).toEqual([])
    expect((await h.svc.get('s1'))!.revision).toBe(rec.revision)
    expect(h.calls.status).toEqual([])
  })

  test('board done → revisao_lider without a nudge, then publicado only through the release proof', async () => {
    const sha = 'abcdef1234567'.padEnd(40, '0')
    const h = await stuck({
      prList: { '*': [{ number: 7, state: 'MERGED', headRefOid: 'abc123', headRefName: 'feat/x', baseRefName: 'main', mergeCommit: { oid: sha } }] },
      tags: [{ name: 'v2.201.1', commit: { sha: 'tag2011' } }],
      releaseRuns: [{ databaseId: 3, status: 'completed', conclusion: 'success', headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }],
    })
    h.w.status = 'done'
    // The sync lands on the review; the same tick's ordinary merge detection then finds the PR (the allowed path onwards).
    expect((await h.svc.tick()).actions).toContain('board-sync s1')
    h.advance(3 * 3600_000)
    expect((await h.svc.tick()).actions.filter(a => a.startsWith('review-nudge'))).toEqual([])
    const rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('publicado')
    expect(rec.history.map(m => m.to)).toEqual(['executando', 'revisao_lider', 'ci', 'publicado'])
    expect(h.calls.session.filter(c => c.text.includes('[entrega revisão]'))).toEqual([])
  })

  test.each(['todo', 'in_progress', 'blocked', 'abandoned'])('board %s → untouched', async status => {
    const h = await stuck()
    h.w.status = status
    expect(synced(await h.svc.tick())).toEqual([])
    expect((await h.svc.get('s1'))!.phase).toBe('executando')
  })

  test('a board that cannot be read → untouched', async () => {
    const h = await stuck()
    h.facts.subtask = async () => { throw new Error('board down') }
    expect(synced(await h.svc.tick())).toEqual([])
    expect((await h.svc.get('s1'))!.phase).toBe('executando')
  })

  test('a piece the flow really carries keeps its QA edge, whatever the board says', async () => {
    const h = harness({ status: 'in_progress' })
    await h.svc.configure('s1', { leaderSessionId: 'leader' }, 'leader')
    await h.svc.gate('s1', 'salvo', 'author')
    h.w.status = 'in_review'
    await h.svc.tick()
    expect((await h.svc.get('s1'))!.phase).toBe('executando')
  })

  test('the dry run reports what would move and writes nothing', async () => {
    const h = await stuck()
    h.w.status = 'in_review'
    const before = JSON.stringify(await h.svc.list())
    const plan = await h.svc.boardSyncPlan()
    expect(plan).toMatchObject({ total: 1, executando: 1, move: { in_review: 1, done: 0 }, guardRule: 'off' })
    expect(JSON.stringify(await h.svc.list())).toBe(before)
  })

  test('with rule A on a refused move stays refused and is not retried every tick', async () => {
    const h = await stuck()
    const guarantees = createGuaranteesStore(join(dir, 'guarantees.json'))
    const check = async () => ({ ok: true as const, via: 'legacy-browser' as const })
    const facts = (now: number): ActivationFacts => ({ now: new Date(now).toISOString(), build: 'test', capabilities: ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'], migrated: ['a'], unexplainedWouldRefuse: 0 })
    expect(await guarantees.setState('a', 'shadow', { check, facts: facts(Date.now() - 25 * 3600_000) })).toEqual({ ok: true })
    expect(await guarantees.setState('a', 'on', { check, facts: facts(Date.now()) })).toEqual({ ok: true })
    h.w.status = 'in_review'
    const first = await h.svc.tick()
    expect(synced(first)).toEqual([])
    expect(first.actions.some(a => a.startsWith('guard-refused s1'))).toBe(true)
    const rec = (await h.svc.get('s1'))!
    expect(rec.phase).toBe('executando')
    expect(rec.tickNote?.failed).toBe(true)
    expect((await h.svc.tick()).actions.filter(a => a.includes('s1') && a.startsWith('guard-refused'))).toEqual([])
    expect((await h.svc.boardSyncPlan()).skipped.refused_recently).toBe(1)
  })

  test('P2a: the dry run and the tick plan read a board file without writing a byte of it', async () => {
    const h = await stuck()
    const boardDir = mkdtempSync(join(tmpdir(), 'c7-board-'))
    try {
      const file = join(boardDir, 'tasks.json')
      // Never seeded: no statuses, no types. A seeding read would rewrite it.
      writeFileSync(file, JSON.stringify({ tasks: [{ id: 't1', title: 't', status: 'in_progress', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }], subtasks: [{ id: 's1', taskId: 't1', title: 's1', status: 'in_review', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }] }))
      h.facts.boardStatuses = async () => { const b = await readBookReadOnly(file); return new Map([...b.tasks, ...b.subtasks].map(p => [p.id, p.status] as const)) }
      const bytes = () => readdirSync(boardDir).sort().map(n => [n, readFileSync(join(boardDir, n), 'base64')])
      const before = bytes()
      expect((await h.svc.boardSyncPlan()).move).toEqual({ in_review: 1, done: 0 })
      expect(synced(await h.svc.tick())).toEqual(['board-sync s1'])
      expect(bytes()).toEqual(before)
    } finally { rmSync(boardDir, { recursive: true, force: true }) }
  })

  const merged = (conclusion: 'success' | 'failure'): Partial<World> => ({
    prList: { '*': [{ number: 7, state: 'MERGED', headRefOid: 'abc123', headRefName: 'feat/x', baseRefName: 'main', mergeCommit: { oid: 'abcdef1234567'.padEnd(40, '0') } }] },
    tags: [{ name: 'v2.201.1', commit: { sha: 'tag2011' } }],
    releaseRuns: [{ databaseId: 3, status: 'completed', conclusion, headSha: 'tag2011', updatedAt: '2026-11-07T04:00:00Z' }],
  })

  test('P2b: catching up after the sync never reopens a done card (projected board)', async () => {
    const h = await stuck({ ...merged('success'), projectPhaseStatus: true })
    h.w.status = 'done'
    await h.svc.tick()
    h.advance(3 * 3600_000)
    await h.svc.tick()
    expect((await h.svc.get('s1'))!.history.map(m => m.to)).toEqual(['executando', 'revisao_lider', 'ci', 'publicado'])
    // the only board write of the whole chain is the one that says done again
    expect(h.calls.status.map(c => c.phase)).toEqual(['publicado'])
  })

  test('P2c: in_review → done after the sync stops the leader reminder', async () => {
    const h = await stuck()
    h.w.status = 'in_review'
    await h.svc.tick()
    h.w.status = 'done'
    h.advance(3 * 3600_000)
    expect((await h.svc.tick()).actions.filter(a => a.startsWith('review-nudge'))).toEqual([])
    expect(h.calls.session.filter(c => c.text.includes('[entrega revisão]'))).toEqual([])
  })

  test('P2c: the reminder still reaches a piece the board holds in review', async () => {
    const h = await stuck()
    h.w.status = 'in_review'
    await h.svc.tick()
    h.advance(3 * 3600_000)
    expect((await h.svc.tick()).actions.some(a => a.startsWith('review-nudge'))).toBe(true)
  })

  /** The host's read-only board reader, which the test can break. */
  const breakable = (h: ReturnType<typeof harness>) => {
    const board = { readable: true }
    h.facts.boardStatuses = async () => {
      if (!board.readable) throw new Error('board unreadable')
      return new Map([['s1', h.w.status!]])
    }
    return board
  }
  const reminded = (h: ReturnType<typeof harness>) => h.calls.session.filter(c => c.text.includes('[entrega revisão]'))

  test.each(['done', 'in_review'])('P2c: synced from %s, then the board cannot be read → no reminder', async status => {
    const h = await stuck()
    const board = breakable(h)
    h.w.status = status
    expect(synced(await h.svc.tick())).toEqual(['board-sync s1'])
    board.readable = false
    h.advance(3 * 3600_000)
    expect((await h.svc.tick()).actions.filter(a => a.startsWith('review-nudge'))).toEqual([])
    expect(reminded(h)).toEqual([])
  })

  test('P2c: the board turns unreadable between two ticks → no reminder until it can be read again', async () => {
    const h = await stuck()
    const board = breakable(h)
    h.w.status = 'in_review'
    await h.svc.tick()
    h.advance(3 * 3600_000)
    await h.svc.tick()
    expect(reminded(h)).toHaveLength(1)
    board.readable = false
    h.advance(3 * 3600_000)
    await h.svc.tick()
    expect(reminded(h)).toHaveLength(1)
    board.readable = true
    await h.svc.tick()
    expect(reminded(h)).toHaveLength(2)
  })

  test('P2b/P2c: a done piece whose release is refused is neither reopened nor nudged', async () => {
    const h = await stuck({ ...merged('failure'), projectPhaseStatus: true })
    h.w.status = 'done'
    for (let i = 0; i < 3; i++) { await h.svc.tick(); h.advance(3 * 3600_000) }
    const rec = (await h.svc.get('s1'))!
    expect(rec.history.map(m => m.to)).toContain('ci')
    expect(rec.phase).not.toBe('publicado')
    expect(h.calls.status).toEqual([])
    expect(h.calls.session.filter(c => c.text.includes('[entrega revisão]'))).toEqual([])
  })

  test('more records than the cap: 50 move per tick, the rest on the next one', async () => {
    const h = harness({ status: 'in_progress' })
    const ids = Array.from({ length: 55 }, (_, i) => `m${String(i).padStart(2, '0')}`)
    let status = 'in_progress'
    h.facts.subtask = async id => (ids.includes(id) ? { id, taskId: 't1', title: id, status, groupMember: false, blockedBy: [] } : null)
    for (const id of ids) expect(((await h.svc.ensure(id)) as DeliveryRecord).phase).toBe('executando')
    status = 'in_review'
    expect((await h.svc.boardSyncPlan()).move.in_review).toBe(55)
    expect(synced(await h.svc.tick())).toHaveLength(50)
    expect(synced(await h.svc.tick())).toHaveLength(5)
    expect(synced(await h.svc.tick())).toEqual([])
  })
})
