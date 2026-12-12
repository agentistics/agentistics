/**
 * A minimal Cloud board for the wiring tests and the throwaway e2e (05-board-sync §3): it keeps entities with revisions, applies
 * `create` / `patch` / `delete`, answers the three machine calls and lets a test change the board "from the Cloud" (`remote`).
 * It is a FAKE, not the reference server: no merge rules, no permissions, no idempotency beyond the batch id.
 */
import { PATHS } from '@agentistics/contract'
import type { Author, BoardChanges, BoardOp, BoardOpsRequest, BoardOpsResult, BoardState, Entity, FieldValue } from './wire'

export interface FakeReply { status: number; body?: unknown }

export class FakeBoard {
  rev = 0
  readonly entities = new Map<string, Entity>()
  readonly batches: BoardOpsRequest[] = []
  readonly calls: string[] = []
  private readonly seenBatches = new Map<string, BoardOpsResult>()
  adoption: 'merge' | 'fresh' | null = 'merge'
  permissions = ['board.read', 'board.write']
  /** Set to make the next board call answer this status/body instead (a denied board, an outage). */
  failBoard: FakeReply | null = null

  constructor(readonly workspaceId = 'ws_1', private readonly author: Author = { userId: 'usr_ana', machineId: 'mch_ana01', actor: { kind: 'person' } }) {}

  private key(kind: string, id: string): string { return `${kind}:${id}` }

  private fieldsOf(op: BoardOp, rev: number, prior?: Entity): Record<string, FieldValue> {
    const out: Record<string, FieldValue> = { ...(prior?.fields ?? {}) }
    for (const [k, v] of Object.entries(op.fields ?? {})) out[k] = { v, rev, at: op.at, by: { ...this.author, actor: op.actor } }
    return out
  }

  /** A change made on the Cloud side (another machine, the web app): `fields` are plain values. */
  remote(kind: Entity['kind'], id: string, fields: Record<string, unknown>, opts: { deleted?: boolean } = {}): Entity {
    const rev = ++this.rev
    const prior = this.entities.get(this.key(kind, id))
    const by: Author = { userId: 'usr_bru', machineId: 'mch_bru01', actor: { kind: 'person' } }
    const merged: Record<string, FieldValue> = { ...(prior?.fields ?? {}) }
    for (const [k, v] of Object.entries(fields)) merged[k] = { v, rev, at: new Date().toISOString(), by }
    const e: Entity = { kind, id, rev, createdRev: prior?.createdRev ?? rev, createdBy: prior?.createdBy ?? by, fields: merged, ...(opts.deleted ? { deleted: true } : {}) }
    this.entities.set(this.key(kind, id), e)
    return e
  }

  private apply(op: BoardOp): Entity | undefined {
    const k = this.key(op.kind, op.id)
    const prior = this.entities.get(k)
    if (op.op === 'create') {
      const rev = ++this.rev
      const e: Entity = { kind: op.kind, id: op.id, rev, createdRev: rev, createdBy: { ...this.author, actor: op.actor }, fields: this.fieldsOf(op, rev) }
      this.entities.set(k, e)
      return e
    }
    if (op.op === 'patch' && prior) {
      const rev = ++this.rev
      const e: Entity = { ...prior, rev, fields: this.fieldsOf(op, rev, prior) }
      this.entities.set(k, e)
      return e
    }
    if (op.op === 'delete' && prior) {
      const rev = ++this.rev
      const e: Entity = { ...prior, rev, deleted: true, deletedBy: { ...this.author, actor: op.actor } }
      this.entities.set(k, e)
      return e
    }
    return undefined
  }

  postOps(req: BoardOpsRequest): FakeReply {
    this.batches.push(structuredClone(req))
    const seen = this.seenBatches.get(req.batchId)
    if (seen) return { status: 200, body: { ...seen, results: seen.results.map(r => ({ ...r, status: 'duplicate' })) } }
    const results = req.ops.map((op, index) => {
      const entity = this.apply(op)
      return { index, id: op.id, status: (entity ? 'applied' : 'gone') as 'applied' | 'gone', ...(entity ? { entity } : {}) }
    })
    const body: BoardOpsResult = { rev: this.rev, clockSkewMs: 0, results }
    this.seenBatches.set(req.batchId, body)
    return { status: 200, body }
  }

  changes(cursor: number, full: boolean, limit: number): FakeReply {
    const all = [...this.entities.values()].filter(e => full || e.rev > cursor).sort((a, b) => a.rev - b.rev)
    const page = all.slice(0, limit)
    const body: BoardChanges = { cursor: page.at(-1)?.rev ?? Math.max(cursor, this.rev), more: all.length > page.length, entities: page }
    return { status: 200, body }
  }

  board(): FakeReply {
    const body: BoardState = {
      workspaceId: this.workspaceId, personal: false, rev: this.rev, adoption: this.adoption, permissions: this.permissions,
      people: [{ userId: 'usr_ana', name: 'Ana' }, { userId: 'usr_bru', name: 'Bruno' }],
    }
    return { status: 200, body }
  }

  /** The machine routes by method + path (with the query), the way both the transport and the HTTP fake call it. */
  handle(method: string, pathAndQuery: string, rawBody?: string): FakeReply | null {
    const url = new URL(pathAndQuery, 'http://fake.invalid')
    this.calls.push(`${method} ${url.pathname}`)
    if (url.pathname === PATHS.board || url.pathname === PATHS.boardChanges || url.pathname === PATHS.boardOps) {
      if (this.failBoard) return this.failBoard
    }
    if (url.pathname === PATHS.board && method === 'GET') return this.board()
    if (url.pathname === PATHS.boardChanges && method === 'GET') {
      return this.changes(Number(url.searchParams.get('cursor') ?? 0), url.searchParams.get('full') === '1', Number(url.searchParams.get('limit') ?? 200))
    }
    if (url.pathname === PATHS.boardOps && method === 'POST') return this.postOps(JSON.parse(rawBody ?? '{}') as BoardOpsRequest)
    return null
  }
}
