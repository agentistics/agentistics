/** U8 phase 3b · M7/M8: which book is active (05 §6.2), the file half of the adoption, remote sessions in the rollups, flow off = no change. */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { readdir, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { unattributedContext } from '../delivery/guard'
import { newSidecar } from '../board-sync/local'
import { remoteRows } from './task-remote'
import type { Task } from './task-model'

const AT = '2026-12-09T09:00:00.000Z'
const task = (id: string): Task => ({ id, title: id, status: 'todo', createdAt: AT, updatedAt: AT })

let dir = ''
let src: typeof import('./task-source')
let store: typeof import('./task-store')

beforeAll(async () => {
  // config.ts resolves TASKS_FILE at first import (possibly before this file runs): follow whatever it chose,
  // which under `agentop run` is the throwaway's own data dir, never the real one.
  const { TASKS_FILE } = await import('../config')
  dir = dirname(TASKS_FILE)
  src = await import('./task-source')
  store = await import('./task-store')
})
afterAll(async () => {
  await Promise.all((await readdir(dir)).filter(f => f.startsWith('tasks.')).map(f => rm(join(dir, f), { force: true })))
})

describe('flow off / nothing adopted: no behaviour change', () => {
  it('the active book is the machine\'s own tasks.json, and a write lands there only', async () => {
    expect(await src.refreshActiveBook()).toBe(join(dir, 'tasks.json'))
    expect(src.bookFile()).toBe(join(dir, 'tasks.json'))
    await src.openTaskStore().upsertTask(task('t-personal01'), unattributedContext())
    expect((await readdir(dir)).filter(f => f.startsWith('tasks.') && f !== 'tasks.json' && f.endsWith('.json') && !f.includes('last-good'))).toEqual([])
  })
})

describe('adoption, file half (§6.2)', () => {
  it('merge: the workspace book starts as a copy of tasks.json, which stays byte for byte; a resumed one is kept', async () => {
    const before = await readFile(join(dir, 'tasks.json'), 'utf8')
    const ports = src.workspacePorts('ws_team01')
    await ports.adoption.prepareBook('merge')
    const copy = await store.createTaskStore(join(dir, 'tasks.ws_team01.json')).read()
    expect(copy.tasks.map(t => t.id).sort()).toEqual((await store.createTaskStore(join(dir, 'tasks.json')).read()).tasks.map(t => t.id).sort())
    expect(copy.tasks.some(t => t.id === 't-personal01')).toBe(true)
    expect(await readFile(join(dir, 'tasks.json'), 'utf8')).toBe(before)
    // a person edits the workspace book; resuming the adoption must not overwrite it with the personal one again
    await store.createTaskStore(join(dir, 'tasks.ws_team01.json')).upsertTask(task('t-team0002'), unattributedContext())
    await ports.adoption.prepareBook('merge')
    expect((await store.createTaskStore(join(dir, 'tasks.ws_team01.json')).read()).tasks.map(t => t.id).sort()).toContain('t-team0002')
  })

  it('fresh over an existing workspace book (a re-pair) sets it aside and starts empty', async () => {
    const ports = src.workspacePorts('ws_team01')
    await ports.adoption.prepareBook('fresh')
    expect((await store.createTaskStore(join(dir, 'tasks.ws_team01.json')).read()).tasks).toEqual([])
    const aside = (await readdir(dir)).filter(f => f.startsWith('tasks.ws_team01.local-') && f.endsWith('.json'))
    expect(aside.length).toBeGreaterThan(0)
    expect((await store.createTaskStore(join(dir, aside.sort().at(-1)!)).read()).tasks.map(t => t.id).sort()).toContain('t-team0002')
    // idempotent: a repeat finds an empty book and sets nothing else aside
    await ports.adoption.prepareBook('fresh')
    expect((await readdir(dir)).filter(f => f.startsWith('tasks.ws_team01.local-') && f.endsWith('.json'))).toHaveLength(aside.length)
  })
})

describe('which book is active', () => {
  it('adopted → the workspace book, for every surface (also after a restart); denied → back to tasks.json; re-attached → the workspace again', async () => {
    const ports = src.workspacePorts('ws_team01')
    const side = newSidecar('mch_ana01')
    side.adoption = { mode: 'merge', workspaceId: 'ws_team01', machineId: 'mch_ana01', phase: 'done', at: AT }
    await ports.side.update(() => side, () => undefined)

    await src.activateBoard('ws_team01', 'adopted')
    expect(src.bookFile()).toBe(join(dir, 'tasks.ws_team01.json'))
    await src.openTaskStore().upsertTask(task('t-written03'), unattributedContext())
    expect((await store.createTaskStore(join(dir, 'tasks.ws_team01.json')).read()).tasks.some(t => t.id === 't-written03')).toBe(true)
    expect((await store.createTaskStore(join(dir, 'tasks.json')).read()).tasks.some(t => t.id === 't-written03')).toBe(false)

    // a restart: the answer is rebuilt from the preference and the sidecar alone
    expect(await src.refreshActiveBook()).toBe(join(dir, 'tasks.ws_team01.json'))

    // board_denied: the sidecar says detached → the machine's own book again
    await ports.side.update(() => side, s => { s.detached = true })
    expect(await src.refreshActiveBook()).toBe(join(dir, 'tasks.json'))
    await ports.side.update(() => side, s => { s.detached = false })
    await src.activateBoard(null, 'denied')
    expect(src.bookFile()).toBe(join(dir, 'tasks.json'))
    await src.activateBoard('ws_team01', 'reattached')
    expect(src.bookFile()).toBe(join(dir, 'tasks.ws_team01.json'))

    // unpaired: the pointer is dropped, tasks.json again — also after a restart
    await src.activateBoard(null, 'unpaired')
    expect(await src.refreshActiveBook()).toBe(join(dir, 'tasks.json'))
  })

  it('a workspace that was never adopted (no sidecar adoption) is never the active book', async () => {
    await src.activateBoard('ws_other02', 'adopted')
    expect(await src.refreshActiveBook()).toBe(join(dir, 'tasks.json'))
    await src.activateBoard(null, 'unpaired')
  })
})

describe('remote sessions count (S12, §11.4)', () => {
  it('a reg: link from another machine becomes a read row in the rollups; one that files nothing does not', async () => {
    const rows = remoteRows({
      'mch_bru01:abc': { machineId: 'mch_bru01', ref: 'abc', conversationId: 'conv-9', harness: 'claude', taskId: 't-aaaaaaaa', subtaskId: 's-bbbbbbbb' },
      'mch_bru01:def': { machineId: 'mch_bru01', ref: 'def' },
    }, AT)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ taskId: 't-aaaaaaaa', subtaskId: 's-bbbbbbbb', conversationId: 'conv-9', historical: true, remote: true })

    const ports = src.workspacePorts('ws_team01')
    const side = newSidecar('mch_ana01')
    side.adoption = { mode: 'merge', workspaceId: 'ws_team01', machineId: 'mch_ana01', phase: 'done', at: AT }
    side.remote.sessionRefs['mch_bru01:abc'] = { machineId: 'mch_bru01', ref: 'abc', conversationId: 'conv-9', harness: 'claude', taskId: 't-personal01' }
    await ports.side.update(() => side, s => { Object.assign(s, side) })
    await src.activateBoard('ws_team01', 'adopted')
    const world = await src.loadTaskBoard()
    expect(world.rollupRows.some(r => r.id === 'remote:mch_bru01:abc' && r.taskId === 't-personal01')).toBe(true)
    expect(world.registryRows.some(r => r.id === 'remote:mch_bru01:abc')).toBe(false)
    await src.activateBoard(null, 'unpaired')
  })
})

describe('review-clean follows the active book', () => {
  it('the plan reads the workspace book once adopted, and tasks.json otherwise', async () => {
    const { buildReviewCleanPlan } = await import('./review-clean')
    expect((await buildReviewCleanPlan()).source).toBe(join(dir, 'tasks.json'))
    const ports = src.workspacePorts('ws_team01')
    const side = newSidecar('mch_ana01')
    side.adoption = { mode: 'merge', workspaceId: 'ws_team01', machineId: 'mch_ana01', phase: 'done', at: AT }
    await ports.side.update(() => side, s => { Object.assign(s, side) })
    await src.activateBoard('ws_team01', 'adopted')
    expect((await buildReviewCleanPlan()).source).toBe(join(dir, 'tasks.ws_team01.json'))
    await src.activateBoard(null, 'unpaired')
    expect((await buildReviewCleanPlan()).source).toBe(join(dir, 'tasks.json'))
  })
})
