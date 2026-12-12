/** U8 M1: the workspace book + its sidecar go through the task-store writer path (atomic, locked, last-good), never a raw writer. */
import { describe, expect, it } from 'bun:test'
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_EVENTS, createSyncSidecarStore, createTaskStore, sanitizeSidecar } from './task-store'
import type { Subtask, Task } from './task-model'
import { unattributedContext } from '../delivery/guard'
import { newSidecar } from '../board-sync/local'
import { LIMITS } from '../board-sync/wire'
import { workspaceBookAside, workspaceBookFile, workspaceSidecarFile } from '../board-sync/paths'

const AT = '2026-12-09T09:00:00.000Z'
const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, status: 'todo', createdAt: AT, updatedAt: AT, ...over })
const subtask = (id: string, taskId: string, over: Partial<Subtask> = {}): Subtask => ({ id, taskId, title: id, done: false, status: 'todo', createdAt: AT, updatedAt: AT, ...over })
const dir = () => mkdtemp(join(tmpdir(), 'agentop-boardsync-'))

describe('workspace paths (§11.1)', () => {
  it('names tasks.<wsId>.json and tasks.<wsId>.sync.json, and refuses an id that could leave the directory', () => {
    expect(workspaceBookFile('/d', 'ws_team01')).toBe('/d/tasks.ws_team01.json')
    expect(workspaceSidecarFile('/d', 'ws_team01')).toBe('/d/tasks.ws_team01.sync.json')
    expect(workspaceBookAside('/d', 'ws_team01', '2026-12-12')).toBe('/d/tasks.ws_team01.local-2026-12-12.json')
    for (const bad of ['', '../x', 'a/b', 'a b', 'x'.repeat(65)]) expect(() => workspaceBookFile('/d', bad)).toThrow()
  })
  it('the local event cap equals the book\'s own MAX_EVENTS', () => {
    expect(LIMITS.maxLocalEvents).toBe(MAX_EVENTS)
  })
})

describe('the §11.2 additions survive a write and the next read', () => {
  it('textFrom/textHeld on a task and a subtask, remoteAttachments on a comment, remote on a file', async () => {
    const d = await dir()
    const s = createTaskStore(workspaceBookFile(d, 'ws_a'))
    await s.upsertTask(task('t-aaaaaaaa', { textFrom: 'ownerRequest', textHeld: ['title', 'detail'] }), unattributedContext())
    await s.upsertSubtask(subtask('s-aaaaaaaa', 't-aaaaaaaa', { textFrom: 'ownerRequest', textHeld: ['title', 'notes'] }), unattributedContext())
    await s.addComment({ id: 'c-aaaaaaaa', taskId: 't-aaaaaaaa', author: 'Ana', body: '', createdAt: AT, remoteAttachments: [{ name: 'print.png', size: 10 }, { name: 'sem-tamanho.txt' }] })
    await s.addFile({ id: 'f-aaaaaaaa', taskId: 't-aaaaaaaa', name: 'spec.pdf', size: 3, createdAt: AT, remote: { machineId: 'mch_ana01' } })
    const book = await createTaskStore(workspaceBookFile(d, 'ws_a')).read()
    expect(book.tasks[0]).toMatchObject({ textFrom: 'ownerRequest', textHeld: ['title', 'detail'] })
    expect(book.subtasks[0]).toMatchObject({ textFrom: 'ownerRequest', textHeld: ['title', 'notes'] })
    // a comment with ONLY remote attachments is not "empty": the sanitizer keeps it
    expect(book.comments[0]!.remoteAttachments).toEqual([{ name: 'print.png', size: 10 }, { name: 'sem-tamanho.txt' }])
    expect(book.files[0]!.remote).toEqual({ machineId: 'mch_ana01' })
  })

  it('a stray textHeld without textFrom is dropped; an unknown held field is filtered', async () => {
    const d = await dir()
    const file = workspaceBookFile(d, 'ws_a')
    await writeFile(file, JSON.stringify({ tasks: [
      { id: 't-bbbbbbbb', title: 'x', status: 'todo', textHeld: ['title'] },
      { id: 't-cccccccc', title: 'y', status: 'todo', textFrom: 'ownerRequest', textHeld: ['title', 'bogus'] },
    ] }))
    const book = await createTaskStore(file).read()
    expect(book.tasks[0]!.textHeld).toBeUndefined()
    expect(book.tasks[1]!.textHeld).toEqual(['title'])
  })

  it('a mark with no held list (or a non-list) errs wide: every field stays held', async () => {
    const d = await dir()
    const file = workspaceBookFile(d, 'ws_a')
    await writeFile(file, JSON.stringify({ tasks: [
      { id: 't-dddddddd', title: 'x', status: 'todo', textFrom: 'ownerRequest' },
      { id: 't-eeeeeeee', title: 'y', status: 'todo', textFrom: 'ownerRequest', textHeld: 'title' },
      { id: 't-ffffffff', title: 'z', status: 'todo', textFrom: 'ownerRequest', textHeld: [] },
    ] }))
    const book = await createTaskStore(file).read()
    expect(book.tasks[0]!.textHeld).toEqual(['title', 'detail', 'notes'])
    expect(book.tasks[1]!.textHeld).toEqual(['title', 'detail', 'notes'])
    expect(book.tasks[2]!.textHeld).toEqual([]) // an explicit empty list = a person released everything
  })
})

describe('deriveProvenance (§2.2 N1): derive once, persist, never re-mark', () => {
  it('marks ownerRequest / pedido id / engine-linked / "Pedido do dono" cards and writes only when something changed', async () => {
    const d = await dir()
    const file = workspaceBookFile(d, 'ws_a')
    const s = createTaskStore(file)
    const g = unattributedContext()
    await s.upsertTask(task('t-aaaaaaaa'), g)
    await s.upsertTask(task('t-bbbbbbbb', { title: 'Pedido do dono: algo' }), g)
    await s.upsertSubtask(subtask('s-1', 't-aaaaaaaa', { title: 'fix p-0123456789ab now' }), g)
    await s.upsertSubtask(subtask('s-2', 't-aaaaaaaa', { title: 'linked by the engine' }), g)
    await s.upsertSubtask(subtask('s-3', 't-aaaaaaaa', { title: 'ordinary piece' }), g)
    expect((await s.deriveProvenance(new Set(['s-2']))).sort()).toEqual(['s-1', 's-2', 't-bbbbbbbb'])
    const book = await createTaskStore(file).read()
    expect(book.tasks.find(t => t.id === 't-bbbbbbbb')).toMatchObject({ textFrom: 'ownerRequest', textHeld: ['title', 'detail'] })
    expect(book.subtasks.find(x => x.id === 's-1')).toMatchObject({ textFrom: 'ownerRequest', textHeld: ['title', 'notes'] })
    expect(book.subtasks.find(x => x.id === 's-3')!.textFrom).toBeUndefined()
    expect(await s.deriveProvenance(new Set(['s-2']))).toEqual([])
  })
})

describe('createSyncSidecarStore (§11.1)', () => {
  it('is absent until first written, then survives a restart byte for byte (outbox, idMap, notSent, trash, remote refs)', async () => {
    const d = await dir()
    const file = workspaceSidecarFile(d, 'ws_a')
    const store = createSyncSidecarStore(file)
    expect(await store.read()).toBeNull()
    await store.update(() => newSidecar('mch_ana01'), side => {
      side.cursor = 42
      side.idMap['legacy-aaaaaaaaaa'] = 'legacy-bbbbbbbbbb'
      side.fields['task:t-1'] = { title: 3 }
      side.outbox.push({ seq: side.nextSeq++, op: { op: 'create', kind: 'task', id: 't-1', at: AT, actor: { kind: 'person' }, fields: { title: 'x' } } })
      side.notSent.push({ kind: 'comment', id: 'c-1', op: 'create', reason: 'too_large', field: 'fields.body', at: AT })
      side.remote.sessionRefs['subtask:s-1'] = { machineId: 'mch_bru01', ref: 'abc' }
    })
    const again = await createSyncSidecarStore(file).read()
    expect(again).toMatchObject({ cursor: 42, originMachineId: 'mch_ana01', machineIds: ['mch_ana01'], nextSeq: 2 })
    expect(again!.outbox).toHaveLength(1)
    expect(again!.idMap).toEqual({ 'legacy-aaaaaaaaaa': 'legacy-bbbbbbbbbb' })
    expect(again!.notSent[0]).toMatchObject({ reason: 'too_large', field: 'fields.body' })
    expect(again!.remote.sessionRefs['subtask:s-1']).toEqual({ machineId: 'mch_bru01', ref: 'abc' })
  })

  it('writes nothing when the mutation changes nothing, and serializes concurrent updates', async () => {
    const d = await dir()
    const file = workspaceSidecarFile(d, 'ws_a')
    const store = createSyncSidecarStore(file)
    await store.update(() => newSidecar('mch_ana01'), () => {})
    const first = await readFile(file, 'utf8')
    await store.update(() => newSidecar('mch_ana01'), () => {})
    expect(await readFile(file, 'utf8')).toBe(first)
    await Promise.all(Array.from({ length: 20 }, () => store.update(() => newSidecar('mch_ana01'), side => { side.nextSeq += 1 })))
    expect((await store.read())!.nextSeq).toBe(21)
  })

  it('goes through the atomic writer: no temp file is left beside the sidecar', async () => {
    const d = await dir()
    const store = createSyncSidecarStore(workspaceSidecarFile(d, 'ws_a'))
    await store.update(() => newSidecar('m'), s => { s.cursor = 1 })
    const left = (await readdir(d)).filter(n => n.includes('.tmp'))
    expect(left).toEqual([])
  })

  it('corrupt bytes are never overwritten: the last good copy is read, the bad file is set aside on the next write', async () => {
    const d = await dir()
    const file = workspaceSidecarFile(d, 'ws_a')
    const store = createSyncSidecarStore(file)
    await store.update(() => newSidecar('mch_ana01'), s => { s.cursor = 7 })
    await store.update(() => newSidecar('mch_ana01'), s => { s.cursor = 8 }) // refreshes the last-good copy
    await writeFile(file, '\u0000\u0000\u0000{{{')
    const fresh = createSyncSidecarStore(file)
    const seen = await fresh.read()
    expect(seen === null || seen.cursor >= 7).toBe(true)
    await fresh.update(() => newSidecar('mch_ana01'), s => { s.cursor = 9 })
    expect((await readdir(d)).some(n => n.includes('.corrupt-'))).toBe(true)
    expect((await fresh.read())!.cursor).toBe(9)
  })

  it('sanitizeSidecar never throws and falls back to empty defaults', () => {
    expect(sanitizeSidecar(null)).toBeNull()
    expect(sanitizeSidecar({ cursor: 'x' })).toBeNull()
    const s = sanitizeSidecar({ originMachineId: 'm', cursor: 'x', outbox: 'no', idMap: [], remote: 5, machineIds: [1, 2] })!
    expect(s).toMatchObject({ cursor: 0, outbox: [], idMap: {}, machineIds: ['m'], nextSeq: 1 })
    expect(s.remote).toEqual({ sessionRefs: {}, files: {}, attachments: {} })
  })
})
