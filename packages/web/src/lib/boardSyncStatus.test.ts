/** U8 3c: the tasks page's "not sent" line reads `GET /api/tasks/sync`; an answer it cannot trust draws nothing. */
import { afterEach, describe, expect, test } from 'bun:test'
import { fetchBoardSyncStatus } from './tasks'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })
const answer = (status: number, body: unknown): void => {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as never
}

describe('fetchBoardSyncStatus', () => {
  test('a paired, syncing machine reports its count', async () => {
    answer(200, { state: 'idle', why: null, workspaceId: 'ws_1', notSent: 3 })
    expect(await fetchBoardSyncStatus()).toEqual({ state: 'idle', why: null, workspaceId: 'ws_1', notSent: 3 })
  })
  test('an unpaired machine reports zero (nothing is drawn)', async () => {
    answer(200, { state: 'off', why: 'not_paired', workspaceId: null, notSent: 0 })
    expect((await fetchBoardSyncStatus())?.notSent).toBe(0)
  })
  test('a refusal, a failure or a body without a count is null, never a zero or a guess', async () => {
    answer(403, { error: 'refused' })
    expect(await fetchBoardSyncStatus()).toBeNull()
    answer(200, { state: 'idle' })
    expect(await fetchBoardSyncStatus()).toBeNull()
    globalThis.fetch = (async () => { throw new Error('down') }) as never
    expect(await fetchBoardSyncStatus()).toBeNull()
  })
})
