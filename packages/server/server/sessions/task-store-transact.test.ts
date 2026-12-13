/** U8 phase 3 step 0 (QA phase 2, M1 + M3): `TaskStore.transactBook` — the one door the board-sync loop writes the workspace book through. */
import { describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGuaranteesStore, type ActivationFacts } from '../delivery/activation'
import { execGit, forgetClassifyCache } from '../delivery/classify-host'
import { unattributedContext } from '../delivery/guard'
import { T } from '../delivery/evidence-world.testing'
import { createTaskStore } from './task-store'

const ISO = '2026-12-12T09:00:00.000Z'
const def = (id: string, label: string, stage: string, order: number, prot = false) => ({ id, label, color: '#112233', protected: prot, order, stage }) as never
const DEFS = [
  def('todo', 'To do', 'queue', 0, true), def('in_progress', 'In progress', 'running', 1, true), def('blocked', 'Blocked', 'blocked', 2, true),
  def('done', 'Done', 'published', 3, true), def('in_review', 'In review', 'leader', 4),
]

async function ruleOn(root: string): Promise<void> {
  const g = createGuaranteesStore(join(root, 'guarantees.json'))
  const check = async () => ({ ok: true as const, via: 'legacy-browser' as const })
  const facts = (now: string): ActivationFacts => ({ now, build: 'test', capabilities: ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8'], migrated: ['a'], unexplainedWouldRefuse: 0 })
  expect(await g.setState('a', 'shadow', { check, facts: facts(new Date(T - 25 * 3600_000).toISOString()) })).toEqual({ ok: true })
  expect(await g.setState('a', 'on', { check, facts: facts(new Date(T).toISOString()) })).toEqual({ ok: true })
}

async function boot(rule: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'agentop-transact-'))
  forgetClassifyCache()
  const file = join(root, 'tasks.ws_a.json')
  const store = createTaskStore(file, { guard: { deps: { sessions: async () => [], git: execGit }, now: () => T } })
  await store.seedStatuses(DEFS)
  await store.upsertTask({ id: 't1', title: 't1', status: 'in_progress', createdAt: ISO, updatedAt: ISO } as never, unattributedContext())
  if (rule) await ruleOn(root)
  return { root, file, store }
}

describe('transactBook (M1: the sync writer has its own principal)', () => {
  it('adoptBook bypasses local promotion guards just like the pull transaction', async () => {
    const { store } = await boot(true)
    const next = structuredClone(await store.read())
    next.tasks[0]!.status = 'done'
    await store.adoptBook(next)
    expect((await store.read()).tasks[0]!.status).toBe('done')
  })
  it('with rule A ON a local door that raises the ladder is refused, the sync writer applies what the Cloud accepted', async () => {
    const { store, file } = await boot(true)
    // control: the same promotion through a door with no proof is refused
    await expect(store.patchTask('t1', { status: 'done' } as never, { guard: unattributedContext() })).rejects.toThrow()
    expect((await store.read()).tasks[0]!.status).toBe('in_progress')
    // the pull lands the Cloud's status without the local guard
    await store.transactBook(book => { book.tasks[0]!.status = 'done' })
    expect((await store.read()).tasks[0]!.status).toBe('done')
    expect(JSON.parse(await readFile(file, 'utf8')).tasks[0].status).toBe('done')
  })

  it('rule A off: the same change is written (nothing about the default changes)', async () => {
    const { store } = await boot(false)
    await store.transactBook(book => { book.tasks[0]!.status = 'done' })
    expect((await store.read()).tasks[0]!.status).toBe('done')
  })

  it('persists the mutated COPY (not the original), and returns what fn returned', async () => {
    const { store } = await boot(false)
    const out = await store.transactBook(book => { book.tasks[0]!.title = 'novo título'; return 42 })
    expect(out).toBe(42)
    expect((await store.read()).tasks[0]!.title).toBe('novo título')
  })

  it('an fn that throws writes nothing', async () => {
    const { store } = await boot(false)
    await expect(store.transactBook(book => { book.tasks[0]!.title = 'meio'; throw new Error('boom') })).rejects.toThrow('boom')
    expect((await store.read()).tasks[0]!.title).toBe('t1')
  })

  it('an fn that changes nothing does not touch the file', async () => {
    const { store, file } = await boot(false)
    const before = await stat(file)
    await Bun.sleep(15)
    await store.transactBook(() => 1)
    const after = await stat(file)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  })

  it('the book handed to fn is a copy: mutating it and throwing leaves the stored book intact', async () => {
    const { store } = await boot(false)
    let seen: unknown
    await store.transactBook(book => { seen = book })
    await expect(store.transactBook(book => { book.tasks.length = 0; throw new Error('x') })).rejects.toThrow()
    expect((await store.read()).tasks).toHaveLength(1)
    expect(seen).toBeDefined()
  })
})
